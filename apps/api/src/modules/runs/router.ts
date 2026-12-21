import crypto from 'node:crypto';
import { Router } from 'express';
import { createRunSchema, type CreateRunInput } from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { sha256Hex } from '../../lib/crypto.js';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { getQueues, QUEUE_NAMES } from '../../jobs/queues.js';
import { expensiveRateLimiter } from '../../middleware/rate-limit.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { budgetManager, normalizeProviderName } from '../providers/budget.js';
import { resolveProviderCredential } from '../providers/credentials.js';
import { BENCHMARK_SYSTEM_PROMPT, BENCHMARK_SYSTEM_PROMPT_VERSION } from '../providers/types.js';

export const runsRouter = Router({ mergeParams: true });

const NON_RETRYABLE_ERROR_KINDS = new Set([
  'AUTH_FAILED',
  'INVALID_REQUEST',
  'MODEL_UNAVAILABLE',
  'CONTENT_FILTERED',
]);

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

function resolveSearchConfig(body: CreateRunInput) {
  const defaultSearchProvider = getEnv().DEFAULT_SEARCH_PROVIDER;
  const searchProviders = body.includeSearch
    ? Array.from(
        new Set(body.searchProviders?.length ? body.searchProviders : [defaultSearchProvider]),
      ).sort()
    : [];
  const webSearchAdapters = searchProviders.filter((p) => p !== 'google_search_grounding');
  const useGrounding =
    Boolean(body.useGrounding) || searchProviders.includes('google_search_grounding');
  const searchRepetitions = body.includeSearch ? body.searchRepetitions : 0;
  return { searchProviders, webSearchAdapters, useGrounding, searchRepetitions };
}

runsRouter.post(
  '/estimate',
  requireRole('ANALYST'),
  validateBody(createRunSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const body = req.body as CreateRunInput;
      const { webSearchAdapters, useGrounding, searchRepetitions } = resolveSearchConfig(body);

      const models =
        body.modelIds.length > 0
          ? await prisma.llmModel.findMany({
              where: { id: { in: body.modelIds }, enabled: true, deprecatedAt: null },
              select: { id: true, provider: true, modelIdentifier: true },
            })
          : [];

      const llmByProvider: Record<string, number> = {};
      for (const m of models) {
        const prov = normalizeProviderName(m.provider);
        llmByProvider[prov] =
          (llmByProvider[prov] ?? 0) + body.promptIds.length * body.repetitions;
      }

      const llmRequests = body.promptIds.length * models.length * body.repetitions;
      const searchRequests =
        body.includeSearch && webSearchAdapters.length > 0
          ? body.promptIds.length * webSearchAdapters.length * searchRepetitions
          : 0;
      const groundingRequests =
        useGrounding ? (llmByProvider.GEMINI ?? 0) : 0;

      const [budgetStatus, gemCred, orCred, tvCred] = await Promise.all([
        budgetManager.getStatus(orgId),
        resolveProviderCredential(orgId, 'GEMINI'),
        resolveProviderCredential(orgId, 'OPENROUTER'),
        resolveProviderCredential(orgId, 'TAVILY'),
      ]);

      const credSourceByProv: Record<'GEMINI' | 'OPENROUTER' | 'TAVILY' | 'SEARXNG', 'byok' | 'platform' | 'none'> = {
        GEMINI: gemCred.source,
        OPENROUTER: orCred.source,
        TAVILY: tvCred.source,
        SEARXNG: 'platform',
      };

      const providerFits = await Promise.all(
        Object.entries(llmByProvider).map(async ([prov, count]) => {
          const p = normalizeProviderName(prov);
          return budgetManager.canSpendProvider({
            orgId,
            provider: p,
            operation: 'benchmark',
            units: count,
            credentialSource: credSourceByProv[p],
          });
        }),
      );

      const fitsLlm = providerFits.every(Boolean);
      const searchProviderFits = await Promise.all(
        webSearchAdapters.map(async (adapter) => {
          const p = normalizeProviderName(adapter);
          const units = body.promptIds.length * searchRepetitions;
          return budgetManager.canSpendProvider({
            orgId,
            provider: p,
            operation: 'search',
            units,
            credentialSource: credSourceByProv[p],
          });
        }),
      );
      const fitsSearch = searchRequests > 0 ? searchProviderFits.every(Boolean) : true;
      const fitsGrounding =
        groundingRequests > 0
          ? await budgetManager.canSpendProvider({
              orgId,
              provider: 'GEMINI',
              operation: 'grounding',
              units: groundingRequests,
              credentialSource: credSourceByProv.GEMINI,
            })
          : true;

      res.json({
        llmRequests,
        llmByProvider,
        searchRequests,
        groundingRequests,
        fits: fitsLlm && fitsSearch && fitsGrounding,
        fitsLlm,
        fitsSearch,
        fitsGrounding,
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
      const body = req.body as CreateRunInput;
      const { searchProviders, webSearchAdapters, useGrounding, searchRepetitions } =
        resolveSearchConfig(body);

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
        body.modelIds.length > 0
          ? prisma.llmModel.findMany({
              where: { id: { in: body.modelIds }, enabled: true, deprecatedAt: null },
            })
          : Promise.resolve([]),
      ]);

      if (prompts.length === 0) {
        return next(Errors.badRequest('No valid active prompts selected'));
      }
      if (models.length === 0 && webSearchAdapters.length === 0) {
        return next(Errors.badRequest('At least 1 enabled LLM model or web search is required'));
      }

      const llmRequests = prompts.length * models.length * body.repetitions;
      const searchRequests = prompts.length * webSearchAdapters.length * searchRepetitions;

      const llmByProvider: Record<'GEMINI' | 'OPENROUTER' | 'TAVILY' | 'SEARXNG', number> = {
        GEMINI: 0,
        OPENROUTER: 0,
        TAVILY: 0,
        SEARXNG: 0,
      };
      for (const m of models) {
        const prov = normalizeProviderName(m.provider);
        llmByProvider[prov] += prompts.length * body.repetitions;
      }

      const [gemCred, orCred, tvCred, budgets] = await Promise.all([
        resolveProviderCredential(orgId, 'GEMINI'),
        resolveProviderCredential(orgId, 'OPENROUTER'),
        resolveProviderCredential(orgId, 'TAVILY'),
        budgetManager.getStatus(orgId),
      ]);

      const searchByProvider = {
        SEARXNG: webSearchAdapters.includes('searxng') ? prompts.length * searchRepetitions : 0,
        TAVILY: webSearchAdapters.includes('tavily') ? prompts.length * searchRepetitions : 0,
      };

      const [fitsGemini, fitsOpenRouter, fitsSearxng, fitsTavily, fitsGrounding] = await Promise.all([
        llmByProvider.GEMINI > 0
          ? budgetManager.canSpendProvider({
              orgId,
              provider: 'GEMINI',
              operation: 'benchmark',
              units: llmByProvider.GEMINI,
              credentialSource: gemCred.source,
            })
          : Promise.resolve(true),
        llmByProvider.OPENROUTER > 0
          ? budgetManager.canSpendProvider({
              orgId,
              provider: 'OPENROUTER',
              operation: 'benchmark',
              units: llmByProvider.OPENROUTER,
              credentialSource: orCred.source,
            })
          : Promise.resolve(true),
        searchByProvider.SEARXNG > 0
          ? budgetManager.canSpendProvider({
              orgId,
              provider: 'SEARXNG',
              operation: 'search',
              units: searchByProvider.SEARXNG,
              credentialSource: 'platform',
            })
          : Promise.resolve(true),
        searchByProvider.TAVILY > 0
          ? budgetManager.canSpendProvider({
              orgId,
              provider: 'TAVILY',
              operation: 'search',
              units: searchByProvider.TAVILY,
              credentialSource: tvCred.source,
            })
          : Promise.resolve(true),
        useGrounding && llmByProvider.GEMINI > 0
          ? budgetManager.canSpendProvider({
              orgId,
              provider: 'GEMINI',
              operation: 'grounding',
              units: llmByProvider.GEMINI,
              credentialSource: gemCred.source,
            })
          : Promise.resolve(true),
      ]);

      if (!fitsGemini) {
        return next(
          Errors.budgetExceeded(
            `Run requires ${llmByProvider.GEMINI} Gemini requests, exceeding remaining benchmark budget.`,
            { llmRequests: llmByProvider.GEMINI, gemini: budgets.gemini },
          ),
        );
      }
      if (!fitsOpenRouter) {
        return next(
          Errors.budgetExceeded(
            `Run requires ${llmByProvider.OPENROUTER} OpenRouter requests, exceeding remaining benchmark reserve.`,
            { llmRequests: llmByProvider.OPENROUTER, openrouter: budgets.openrouter },
          ),
        );
      }
      if (!fitsGrounding) {
        return next(
          Errors.budgetExceeded(
            `Run requires ${llmByProvider.GEMINI} grounded Gemini requests, exceeding remaining grounding budget.`,
            { groundingRequests: llmByProvider.GEMINI, gemini: budgets.gemini },
          ),
        );
      }
      if (!fitsSearxng) {
        return next(
          Errors.budgetExceeded(
            `Run requires ${searchByProvider.SEARXNG} SearXNG search requests, exceeding remaining daily pacing budget.`,
            { searchRequests: searchByProvider.SEARXNG, searxng: budgets.searxng },
          ),
        );
      }
      if (!fitsTavily) {
        return next(
          Errors.budgetExceeded(
            `Run requires ${searchByProvider.TAVILY} Tavily credits, exceeding remaining budget.`,
            { searchRequests: searchByProvider.TAVILY, tavily: budgets.tavily },
          ),
        );
      }

      // Compute complete, canonical BenchmarkConfig hash
      const sortedModels = [...models]
        .sort((a, b) =>
          `${a.provider}:${a.modelIdentifier}`.localeCompare(`${b.provider}:${b.modelIdentifier}`),
        )
        .map((m) => ({
          provider: m.provider,
          modelIdentifier: m.modelIdentifier,
        }));

      const sortedPrompts = [...prompts]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((p) => ({
          id: p.id,
          textHash: p.textHash,
          country: p.country,
          language: p.language,
          personaInjection: p.personaInjection,
        }));

      const benchmarkConfigPayload = {
        systemPromptVersion: BENCHMARK_SYSTEM_PROMPT_VERSION,
        systemPromptText: BENCHMARK_SYSTEM_PROMPT,
        temperature: body.temperature,
        maxTokens: body.maxTokens,
        thinkingLevel: body.thinkingLevel,
        seed: body.seed ?? null,
        repetitions: body.repetitions,
        includeSearch: body.includeSearch,
        searchProviders,
        searchRepetitions,
        useGrounding,
        models: sortedModels,
        prompts: sortedPrompts,
      };
      const benchmarkConfigHash = sha256Hex(JSON.stringify(benchmarkConfigPayload));

      const batchConfig = {
        temperature: body.temperature,
        maxTokens: body.maxTokens,
        thinkingLevel: body.thinkingLevel,
        seed: body.seed ?? null,
        repetitions: body.repetitions,
        includeSearch: body.includeSearch,
        searchProviders,
        searchRepetitions,
        useGrounding,
        systemPromptVersion: BENCHMARK_SYSTEM_PROMPT_VERSION,
      };

      // DB-first state machine: bulk create BenchmarkConfig, RunBatch, ProviderRuns, and SearchRuns
      const created = await prisma.$transaction(async (tx) => {
        const benchmarkConfig = await tx.benchmarkConfig.upsert({
          where: {
            organizationId_configHash: {
              organizationId: orgId,
              configHash: benchmarkConfigHash,
            },
          },
          update: {},
          create: {
            organizationId: orgId,
            configHash: benchmarkConfigHash,
            config: benchmarkConfigPayload as never,
          },
        });

        const batch = await tx.runBatch.create({
          data: {
            organizationId: orgId,
            trigger: 'MANUAL',
            triggeredBy: req.auth!.userId,
            status: 'QUEUED',
            config: batchConfig as never,
            benchmarkConfigHash,
            benchmarkConfigId: benchmarkConfig.id,
            idempotencyKey,
            counts: {
              llmTotal: llmRequests,
              llmSucceeded: 0,
              llmFailed: 0,
              llmSkippedBudget: 0,
              llmSkippedUnavailable: 0,
              searchTotal: searchRequests,
              searchSucceeded: 0,
              searchFailed: 0,
              searchSkippedBudget: 0,
              searchCacheHits: 0,
            },
          },
        });

        const providerRunRows: Array<{
          id: string;
          organizationId: string;
          runBatchId: string;
          promptId: string;
          promptTextHash: string;
          finalPromptText: string;
          llmModelId: string;
          repetitionIndex: number;
          providerKey: string;
          surface: 'GENERATED_ANSWER';
          requestParams: Record<string, unknown>;
          country: string;
          language: string;
          status: 'PENDING';
        }> = [];

        for (const prompt of prompts) {
          const finalPromptText = buildFinalPromptText(prompt);
          for (const model of models) {
            for (let rep = 0; rep < body.repetitions; rep += 1) {
              providerRunRows.push({
                id: crypto.randomUUID(),
                organizationId: orgId,
                runBatchId: batch.id,
                promptId: prompt.id,
                promptTextHash: prompt.textHash,
                finalPromptText,
                llmModelId: model.id,
                repetitionIndex: rep,
                providerKey: model.provider,
                surface: 'GENERATED_ANSWER',
                requestParams: {
                  temperature: body.temperature,
                  maxTokens: body.maxTokens,
                  thinkingLevel: body.thinkingLevel,
                  seed: body.seed ?? null,
                  useGrounding: useGrounding && model.provider === 'gemini',
                },
                country: prompt.country,
                language: prompt.language,
                status: 'PENDING',
              });
            }
          }
        }

        if (providerRunRows.length > 0) {
          await tx.providerRun.createMany({
            data: providerRunRows as never,
          });
        }

        const searchRunRows: Array<{
          id: string;
          organizationId: string;
          runBatchId: string;
          promptId: string;
          queryText: string;
          providerKey: string;
          repetitionIndex: number;
          params: Record<string, unknown>;
          status: 'PENDING';
        }> = [];

        if (body.includeSearch && webSearchAdapters.length > 0) {
          for (const prompt of prompts) {
            for (const providerKey of webSearchAdapters) {
              for (let rep = 0; rep < searchRepetitions; rep += 1) {
                searchRunRows.push({
                  id: crypto.randomUUID(),
                  organizationId: orgId,
                  runBatchId: batch.id,
                  promptId: prompt.id,
                  queryText: prompt.text,
                  providerKey,
                  repetitionIndex: rep,
                  params: {
                    depth: 'basic',
                    maxResults: 10,
                    country: prompt.country,
                    bypassCache: rep > 0,
                  },
                  status: 'PENDING',
                });
              }
            }
          }
        }

        if (searchRunRows.length > 0) {
          await tx.searchRun.createMany({
            data: searchRunRows as never,
          });
        }

        return {
          batch,
          providerRunIds: providerRunRows.map((r) => r.id),
          searchRunIds: searchRunRows.map((r) => r.id),
        };
      });

      const queues = getQueues();
      const children = [
        ...created.providerRunIds.map((prId) => ({
          name: 'llm.execute',
          queueName: QUEUE_NAMES.LLM_EXECUTE,
          data: { orgId, batchId: created.batch.id, providerRunId: prId },
          opts: {
            jobId: `llm-${prId}`,
            attempts: 3,
            backoff: { type: 'provider-retry', delay: 2000 },
            failParentOnFailure: false,
            ignoreDependencyOnFailure: true,
          },
        })),
        ...created.searchRunIds.map((srId) => ({
          name: 'search.execute',
          queueName: QUEUE_NAMES.WEB_SEARCH,
          data: { orgId, batchId: created.batch.id, searchRunId: srId },
          opts: {
            jobId: `search-${srId}`,
            attempts: 3,
            backoff: { type: 'provider-retry', delay: 2000 },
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
        metadata: {
          llmRequests,
          searchRequests,
          repetitions: body.repetitions,
          benchmarkConfigHash,
          models: sortedModels,
        },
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

runsRouter.post(
  '/:batchId/resume',
  requireRole('ANALYST'),
  expensiveRateLimiter,
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const batchId = req.params.batchId!;

      const batch = await prisma.runBatch.findFirst({
        where: { id: batchId, organizationId: orgId },
        include: {
          providerRuns: {
            where: {
              status: { in: ['FAILED', 'SKIPPED_PROVIDER_UNAVAILABLE'] },
            },
            select: { id: true, status: true, errorKind: true },
          },
          searchRuns: {
            where: {
              status: { in: ['FAILED', 'SKIPPED_PROVIDER_UNAVAILABLE'] },
            },
            select: { id: true, status: true, errorKind: true },
          },
        },
      });

      if (!batch) {
        return next(Errors.notFound('Run batch not found'));
      }

      const resumableProviderRunIds = batch.providerRuns
        .filter(
          (r) =>
            r.status === 'SKIPPED_PROVIDER_UNAVAILABLE' ||
            !r.errorKind ||
            !NON_RETRYABLE_ERROR_KINDS.has(r.errorKind),
        )
        .map((r) => r.id);

      const resumableSearchRunIds = batch.searchRuns
        .filter(
          (r) =>
            r.status === 'SKIPPED_PROVIDER_UNAVAILABLE' ||
            !r.errorKind ||
            !NON_RETRYABLE_ERROR_KINDS.has(r.errorKind),
        )
        .map((r) => r.id);

      if (resumableProviderRunIds.length === 0 && resumableSearchRunIds.length === 0) {
        res.status(200).json({
          batchId: batch.id,
          resumedLlmRuns: 0,
          resumedSearchRuns: 0,
          message: 'No retryable failed or provider-unavailable runs to resume',
        });
        return;
      }

      await prisma.$transaction(async (tx) => {
        if (resumableProviderRunIds.length > 0) {
          await tx.providerRun.updateMany({
            where: {
              id: { in: resumableProviderRunIds },
              organizationId: orgId,
              status: { in: ['FAILED', 'SKIPPED_PROVIDER_UNAVAILABLE'] },
            },
            data: {
              status: 'PENDING',
              errorKind: null,
              errorMessage: null,
              finishedAt: null,
            },
          });
        }

        if (resumableSearchRunIds.length > 0) {
          await tx.searchRun.updateMany({
            where: {
              id: { in: resumableSearchRunIds },
              organizationId: orgId,
              status: { in: ['FAILED', 'SKIPPED_PROVIDER_UNAVAILABLE'] },
            },
            data: {
              status: 'PENDING',
              errorKind: null,
              errorMessage: null,
            },
          });
        }

        await tx.runBatch.update({
          where: { id: batch.id },
          data: {
            status: 'RUNNING',
            finishedAt: null,
          },
        });
      });

      const resumeNonce = Date.now();
      const queues = getQueues();
      const children = [
        ...resumableProviderRunIds.map((prId) => ({
          name: 'llm.execute',
          queueName: QUEUE_NAMES.LLM_EXECUTE,
          data: { orgId, batchId: batch.id, providerRunId: prId },
          opts: {
            jobId: `llm-${prId}-r${resumeNonce}`,
            attempts: 3,
            backoff: { type: 'provider-retry', delay: 2000 },
            failParentOnFailure: false,
            ignoreDependencyOnFailure: true,
          },
        })),
        ...resumableSearchRunIds.map((srId) => ({
          name: 'search.execute',
          queueName: QUEUE_NAMES.WEB_SEARCH,
          data: { orgId, batchId: batch.id, searchRunId: srId },
          opts: {
            jobId: `search-${srId}-r${resumeNonce}`,
            attempts: 3,
            backoff: { type: 'provider-retry', delay: 2000 },
            failParentOnFailure: false,
            ignoreDependencyOnFailure: true,
          },
        })),
      ];

      await queues.flowProducer.add({
        name: 'batch.finalize',
        queueName: QUEUE_NAMES.BATCH_FINALIZE,
        data: { orgId, batchId: batch.id },
        opts: { jobId: `finalize-${batch.id}-r${resumeNonce}`, attempts: 3 },
        children,
      });

      await recordAuditEvent({
        organizationId: orgId,
        actorUserId: req.auth!.userId,
        action: 'run.resumed',
        targetType: 'run_batch',
        targetId: batch.id,
        metadata: {
          resumedLlmRuns: resumableProviderRunIds.length,
          resumedSearchRuns: resumableSearchRunIds.length,
        },
        req,
      });

      res.status(202).json({
        batchId: batch.id,
        resumedLlmRuns: resumableProviderRunIds.length,
        resumedSearchRuns: resumableSearchRunIds.length,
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
        benchmarkConfig: true,
        providerRuns: {
          include: {
            prompt: { select: { id: true, text: true } },
            llmModel: {
              select: { id: true, provider: true, modelIdentifier: true, displayName: true },
            },
            aiResponse: {
              select: {
                id: true,
                provider: true,
                requestedModel: true,
                servedModel: true,
                modelRouting: true,
                analysisStatus: true,
                latencyMs: true,
              },
            },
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
