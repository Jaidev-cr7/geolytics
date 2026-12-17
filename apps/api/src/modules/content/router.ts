import { Router } from 'express';
import { createBriefSchema, updateBriefSchema } from '@geolytics/shared';
import { getGenerationModel } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { expensiveRateLimiter } from '../../middleware/rate-limit.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { budgetManager, getLlmProvider } from '../providers/budget.js';
import { sanitizeBriefContent, type EvidencePack } from './validator.js';

export const contentRouter = Router({ mergeParams: true });

async function buildEvidencePack(orgId: string, opportunityId?: string): Promise<EvidencePack> {
  const primary = await prisma.brand.findFirst({
    where: { organizationId: orgId, kind: 'PRIMARY', deletedAt: null },
  });
  const brandName = primary?.name ?? 'Target Brand';

  if (!opportunityId) {
    return {
      promptText: '',
      brandName,
      competitorsMentioned: [],
      benchmarkExcerpts: [],
      sources: [],
    };
  }

  const opp = await prisma.opportunity.findFirst({
    where: { id: opportunityId, organizationId: orgId },
    include: {
      prompt: true,
      evidence: true,
    },
  });

  if (!opp) {
    throw Errors.notFound('Opportunity not found');
  }

  const benchmarkExcerpts = opp.evidence
    .filter((e) => e.evidenceType === 'LLM_BENCHMARK')
    .map((e) => ({
      responseId: e.aiResponseId ?? e.id,
      model: String((e.metadata as Record<string, unknown>)?.servedModel ?? 'unknown'),
      excerpt: e.excerpt,
    }));

  // Pull real Tavily web search results for this prompt
  const sources: EvidencePack['sources'] = [];
  if (opp.promptId) {
    const searchRuns = await prisma.searchRun.findMany({
      where: { organizationId: orgId, promptId: opp.promptId, status: 'SUCCEEDED' },
      include: { results: { include: { webSource: true }, orderBy: { rank: 'asc' }, take: 5 } },
      orderBy: { createdAt: 'desc' },
      take: 1,
    });
    const seenUrls = new Set<string>();
    for (const sr of searchRuns) {
      for (const r of sr.results) {
        if (seenUrls.has(r.webSource.urlNormalized)) continue;
        seenUrls.add(r.webSource.urlNormalized);
        sources.push({
          sourceId: `S${sources.length + 1}`,
          url: r.webSource.urlNormalized,
          title: r.webSource.title,
          domain: r.webSource.domain,
          evidenceType: 'WEB_SEARCH',
        });
      }
    }
  }

  return {
    promptText: opp.prompt?.text ?? opp.title,
    brandName,
    competitorsMentioned: [],
    benchmarkExcerpts,
    sources,
  };
}

async function generateBriefContent(
  orgId: string,
  evidencePack: EvidencePack,
  title: string,
): Promise<{
  content: Record<string, unknown>;
  warnings: string[];
  model: string;
}> {
  const fits = await budgetManager.canSpendOpenRouter('generation', 1);
  if (!fits) {
    throw Errors.budgetExceeded('Daily OpenRouter generation reserve exhausted');
  }

  const model = getGenerationModel();
  const provider = getLlmProvider();

  const systemPrompt = [
    'You are a GEO content strategist. Produce a JSON content brief strictly grounded in the provided EVIDENCE_PACK.',
    'RULES:',
    '1. Never invent URLs, statistics, or citations. Reference sources ONLY by their sourceId (e.g. "S1") in referencedSourceIds.',
    '2. Respond with valid JSON containing: goal, targetAudience, recommendedFormat, keyQuestions (string[]), outline ({heading, bullets[]}[]), entitiesToCover (string[]), faqSuggestions ({question, answer}[]), referencedSourceIds (string[]).',
  ].join('\n');

  const userPrompt = `Create a content brief titled "${title}".\n\nEVIDENCE_PACK:\n${JSON.stringify(evidencePack, null, 2)}`;

  const llmRes = await provider.generate({
    model,
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    temperature: 0.4,
    maxTokens: 900,
  });

  await budgetManager.recordOpenRouterUsage('generation', 1);
  await prisma.usageRecord.create({
    data: {
      organizationId: orgId,
      provider: 'OPENROUTER',
      operation: 'generation',
      model: llmRes.servedModel,
      units: 1,
      promptTokens: llmRes.usage.promptTokens,
      completionTokens: llmRes.usage.completionTokens,
      costUsd: llmRes.usage.costUsd,
      status: 'SUCCEEDED',
    },
  });

  let parsed: Record<string, unknown>;
  try {
    const jsonMatch = llmRes.text.match(/\{[\s\S]*\}/);
    parsed = JSON.parse(jsonMatch ? jsonMatch[0] : llmRes.text) as Record<string, unknown>;
  } catch {
    parsed = {
      goal: title,
      rawDraft: llmRes.text,
      referencedSourceIds: [],
    };
  }

  const sanitized = sanitizeBriefContent(parsed, evidencePack);
  return {
    content: sanitized.content,
    warnings: sanitized.validationWarnings,
    model: llmRes.servedModel,
  };
}

contentRouter.get('/', async (req, res, next) => {
  try {
    const briefs = await prisma.contentBrief.findMany({
      where: { organizationId: req.org!.orgId },
      include: {
        opportunity: { select: { id: true, title: true, score: true } },
        versions: { orderBy: { versionNo: 'desc' }, take: 1 },
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
    res.json({ briefs });
  } catch (err) {
    next(err);
  }
});

contentRouter.post(
  '/',
  requireRole('ANALYST'),
  expensiveRateLimiter,
  validateBody(createBriefSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const { opportunityId, personaId, title, generateImmediately } = req.body as {
        opportunityId?: string;
        personaId?: string | null;
        title: string;
        generateImmediately: boolean;
      };

      const evidencePack = await buildEvidencePack(orgId, opportunityId);

      let initialContent: Record<string, unknown> = { goal: title, outline: [], referencedSourceIds: [] };
      let warnings: string[] = [];
      let generationModel: string | null = null;

      if (generateImmediately) {
        const gen = await generateBriefContent(orgId, evidencePack, title);
        initialContent = gen.content;
        warnings = gen.warnings;
        generationModel = gen.model;
      }

      const brief = await prisma.contentBrief.create({
        data: {
          organizationId: orgId,
          opportunityId: opportunityId ?? null,
          personaId: personaId ?? null,
          title,
          status: 'DRAFT',
          currentVersionNo: 1,
          evidencePack: evidencePack as never,
          createdBy: req.auth!.userId,
          versions: {
            create: {
              versionNo: 1,
              content: initialContent as never,
              generationModel,
              validationWarnings: warnings as never,
              createdBy: req.auth!.userId,
            },
          },
        },
        include: { versions: { orderBy: { versionNo: 'desc' } } },
      });

      res.status(201).json({ brief });
    } catch (err) {
      next(err);
    }
  },
);

contentRouter.get('/:briefId', async (req, res, next) => {
  try {
    const brief = await prisma.contentBrief.findFirst({
      where: { id: req.params.briefId, organizationId: req.org!.orgId },
      include: {
        opportunity: true,
        versions: { orderBy: { versionNo: 'desc' } },
      },
    });
    if (!brief) return next(Errors.notFound('Content brief not found'));
    res.json({ brief });
  } catch (err) {
    next(err);
  }
});

contentRouter.patch(
  '/:briefId',
  requireRole('ANALYST'),
  validateBody(updateBriefSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const existing = await prisma.contentBrief.findFirst({
        where: { id: req.params.briefId, organizationId: orgId },
      });
      if (!existing) return next(Errors.notFound('Content brief not found'));

      const { title, content } = req.body as { title?: string; content?: Record<string, unknown> };
      const nextVersion = existing.currentVersionNo + 1;

      const updated = await prisma.contentBrief.update({
        where: { id: existing.id },
        data: {
          ...(title ? { title } : {}),
          ...(content
            ? {
                currentVersionNo: nextVersion,
                versions: {
                  create: {
                    versionNo: nextVersion,
                    content: content as never,
                    createdBy: req.auth!.userId,
                  },
                },
              }
            : {}),
        },
        include: { versions: { orderBy: { versionNo: 'desc' } } },
      });

      res.json({ brief: updated });
    } catch (err) {
      next(err);
    }
  },
);

contentRouter.post('/:briefId/submit', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const existing = await prisma.contentBrief.findFirst({
      where: { id: req.params.briefId, organizationId: req.org!.orgId },
    });
    if (!existing) return next(Errors.notFound('Content brief not found'));
    const updated = await prisma.contentBrief.update({
      where: { id: existing.id },
      data: { status: 'IN_REVIEW' },
    });
    res.json({ brief: updated });
  } catch (err) {
    next(err);
  }
});

contentRouter.post('/:briefId/approve', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const existing = await prisma.contentBrief.findFirst({
      where: { id: req.params.briefId, organizationId: req.org!.orgId },
    });
    if (!existing) return next(Errors.notFound('Content brief not found'));
    const updated = await prisma.contentBrief.update({
      where: { id: existing.id },
      data: { status: 'APPROVED', approvedBy: req.auth!.userId, approvedAt: new Date() },
    });
    await recordAuditEvent({
      organizationId: req.org!.orgId,
      actorUserId: req.auth!.userId,
      action: 'brief.approved',
      targetType: 'content_brief',
      targetId: existing.id,
      req,
    });
    res.json({ brief: updated });
  } catch (err) {
    next(err);
  }
});

contentRouter.post('/:briefId/reject', requireRole('ADMIN'), async (req, res, next) => {
  try {
    const existing = await prisma.contentBrief.findFirst({
      where: { id: req.params.briefId, organizationId: req.org!.orgId },
    });
    if (!existing) return next(Errors.notFound('Content brief not found'));
    const updated = await prisma.contentBrief.update({
      where: { id: existing.id },
      data: { status: 'REJECTED' },
    });
    await recordAuditEvent({
      organizationId: req.org!.orgId,
      actorUserId: req.auth!.userId,
      action: 'brief.rejected',
      targetType: 'content_brief',
      targetId: existing.id,
      req,
    });
    res.json({ brief: updated });
  } catch (err) {
    next(err);
  }
});
