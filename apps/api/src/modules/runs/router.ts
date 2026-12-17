import { Router } from 'express';
import { createRunSchema } from '@geolytics/shared';
import { sha256Hex } from '../../lib/crypto.js';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { getQueues, QUEUE_NAMES } from '../../jobs/queues.js';
import { expensiveRateLimiter } from '../../middleware/rate-limit.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { budgetManager } from '../providers/budget.js';
import { BENCHMARK_SYSTEM_PROMPT_VERSION } from '../providers/types.js';

export const runsRouter = Router({ mergeParams: true });

function buildFinalPromptText(prompt: {
  text: string;
  country: string;
  language: string;
  personaInjection: boolean;
  persona?: { name: string; description: string } | null;
}): string {
  const parts: string[] = [];
  if (prompt.personaInjection && prompt.persona) {
    parts.push(`Context: I am a ${prompt.persona.name}. ${prompt.persona.description}`.trim());
  }
  parts.push(prompt.text.trim());
  if (prompt.country !== 'US' || prompt.language !== 'en') {
    parts.push(`Answer for a user in ${prompt.country}, in language "${prompt.language}".`);
  }
  return parts.join('\n\n');
}

runsRouter.post(
  '/estimate',
  requireRole('ANALYST'),
  validateBody(createRunSchema),
  async (req, res, next) => {
    try {
      const body = req.body as {
        promptIds: string[];
        modelIds: string[];
        repetitions: number;
        includeSearch: boolean;
      };
      const llmRequests = body.promptIds.length * body.modelIds.length * body.repetitions;
      const searchRequests = body.includeSearch ? body.promptIds.length : 0;

      const [budgetStatus, fitsLlm, fitsSearch] = await Promise.all([
        budgetManager.getStatus(),
        budgetManager.canSpendOpenRouter('benchmark', llmRequests),
        searchRequests > 0 ? budgetManager.canSpendTavily(searchRequests) : Promise.resolve(true),
      ]);

      res.json({
        llmRequests,
        searchRequests,
        fits: fitsLlm && fitsSearch,
        fitsLlm,
        fitsSearch,
        budgets: budgetStatus,
      });
    } catch (err) {
      next(err);
    }
  },
);

runsRouter.post(
  '/',
  requireRole('ANALYST'),
  expensiveRateLimiter,
  validateBody(createRunSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const body = req.body as {
        promptIds: string[];
        modelIds: string[];
        repetitions: number;
        includeSearch: boolean;
        temperature: number;
        maxTokens: number;
      };

      const idempotencyKey = req.header('idempotency-key')?.trim() || null;
      if (idempotencyKey) {
        const existingBatch = await prisma.runBatch.findUnique({
          where: { organizationId_idempotencyKey: { organizationId: orgId, idempotencyKey } },
        });
        if (existingBatch) {
          res.status(200).json({ batch: existingBatch, replayed: true });
          return;
        }
      }

      const [prompts, models] = await Promise.all([
        prisma.prompt.findMany({
          where: { id: { in: body.promptIds }, organizationId: orgId, deletedAt: null },
          include: { persona: true },
        }),
        prisma.llmModel.findMany({
          where: { id: { in: body.modelIds }, enabled: true, deprecatedAt: null },
        }),
      ]);

      if (prompts.length === 0) {
        return next(Errors.badRequest('No valid active prompts selected'));
      }
      if (models.length === 0 && !body.includeSearch) {
        return next(Errors.badRequest('At least 1 enabled LLM model or web search is required'));
      }

      const llmRequests = prompts.length * models.length * body.repetitions;
      const searchRequests = body.includeSearch ? prompts.length : 0;

      const [fitsLlm, fitsSearch, budgets] = await Promise.all([
        llmRequests > 0 ? budgetManager.canSpendOpenRouter('benchmark', llmRequests) : Promise.resolve(true),
        searchRequests > 0 ? budgetManager.canSpendTavily(searchRequests) : Promise.resolve(true),
        budgetManager.getStatus(),
      ]);

      if (!fitsLlm) {
        return next(
          Errors.budgetExceeded(
            `Run requires ${llmRequests} OpenRouter requests, exceeding remaining benchmark reserve.`,
            { llmRequests, openrouter: budgets.openrouter },
          ),
        );
      }
      if (!fitsSearch) {
        return next(
          Errors.budgetExceeded(
            `Run requires ${searchRequests} Tavily credits, exceeding remaining budget.`,
            { searchRequests, tavily: budgets.tavily },
          ),
        );
      }

      const config = {
        temperature: body.temperature,
        maxTokens: body.maxTokens,
        repetitions: body.repetitions,
        includeSearch: body.includeSearch,
        systemPromptVersion: BENCHMARK_SYSTEM_PROMPT_VERSION,
      };
      const benchmarkConfigHash = sha256Hex(JSON.stringify(config));

      // DB-first state machine: create batch + provider_runs + search_runs before enqueueing
      const created = await prisma.$transaction(async (tx) => {
        const batch = await tx.runBatch.create({
          data: {
            organizationId: orgId,
            trigger: 'MANUAL',
            triggeredBy: req.auth!.userId,
            status: 'QUEUED',
            config,
            benchmarkConfigHash,
            idempotencyKey,
            counts: {
              llmTotal: llmRequests,
              llmSucceeded: 0,
              llmFailed: 0,
              searchTotal: searchRequests,
              searchSucceeded: 0,
              searchFailed: 0,
            },
          },
        });

        const providerRuns: Array<{ id: string }> = [];
        for (const prompt of prompts) {
          const finalPromptText = buildFinalPromptText(prompt);
          for (const model of models) {
            for (let rep = 0; rep < body.repetitions; rep += 1) {
              const pr = await tx.providerRun.create({
                data: {
                  organizationId: orgId,
                  runBatchId: batch.id,
                  promptId: prompt.id,
                  promptTextHash: prompt.textHash,
                  finalPromptText,
                  llmModelId: model.id,
                  repetitionIndex: rep,
                  status: 'PENDING',
                },
                select: { id: true },
              });
              providerRuns.push(pr);
            }
          }
        }

        const searchRuns: Array<{ id: string }> = [];
        if (body.includeSearch) {
          for (const prompt of prompts) {
            const sr = await tx.searchRun.create({
              data: {
                organizationId: orgId,
                runBatchId: batch.id,
                promptId: prompt.id,
                queryText: prompt.text,
                params: {
                  depth: 'basic',
                  maxResults: 10,
                  country: prompt.country,
                },
                status: 'PENDING',
              },
              select: { id: true },
            });
            searchRuns.push(sr);
          }
        }

        return { batch, providerRuns, searchRuns };
      });

      const queues = getQueues();
      const children = [
        ...created.providerRuns.map((pr) => ({
          name: 'llm.execute',
          queueName: QUEUE_NAMES.LLM_EXECUTE,
          data: { orgId, batchId: created.batch.id, providerRunId: pr.id },
          opts: {
            jobId: `llm-${pr.id}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 5000 },
            failParentOnFailure: false,
            ignoreDependencyOnFailure: true,
          },
        })),
        ...created.searchRuns.map((sr) => ({
          name: 'search.execute',
          queueName: QUEUE_NAMES.WEB_SEARCH,
          data: { orgId, batchId: created.batch.id, searchRunId: sr.id },
          opts: {
            jobId: `search-${sr.id}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 3000 },
            failParentOnFailure: false,
            ignoreDependencyOnFailure: true,
          },
        })),
      ];

      await queues.flowProducer.add({
        name: 'batch.finalize',
        queueName: QUEUE_NAMES.BATCH_FINALIZE,
        data: { orgId, batchId: created.batch.id },
        opts: { jobId: `finalize-${created.batch.id}`, attempts: 3 },
        children,
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'run.triggered',
        targetType: 'run_batch',
        targetId: created.batch.id,
        metadata: { llmRequests, searchRequests, models: models.map((m) => m.modelIdentifier) },
        req,
      });

      res.status(202).json({
        batch: created.batch,
        estimate: { llmRequests, searchRequests },
      });
    } catch (err) {
      next(err);
    }
  },
);

runsRouter.get('/', async (req, res, next) => {
  try {
    const batches = await prisma.runBatch.findMany({
      where: { organizationId: req.org!.orgId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    res.json({ batches });
  } catch (err) {
    next(err);
  }
});

runsRouter.get('/:batchId', async (req, res, next) => {
  try {
    const batch = await prisma.runBatch.findFirst({
      where: { id: req.params.batchId, organizationId: req.org!.orgId },
      include: {
        providerRuns: {
          include: {
            prompt: { select: { id: true, text: true } },
            llmModel: { select: { id: true, modelIdentifier: true, displayName: true } },
            aiResponse: { select: { id: true, analysisStatus: true, latencyMs: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        searchRuns: {
          include: {
            prompt: { select: { id: true, text: true } },
            _count: { select: { results: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!batch) return next(Errors.notFound('Run batch not found'));
    res.json({ batch });
  } catch (err) {
    next(err);
  }
});
