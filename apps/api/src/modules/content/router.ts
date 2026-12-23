import { Router } from 'express';
import { createBriefSchema, updateBriefSchema } from '@geolytics/shared';
import { getEnv, getGenerationModel } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import { Errors, ProviderError } from '../../lib/errors.js';
import { expensiveRateLimiter } from '../../middleware/rate-limit.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { recordAuditEvent } from '../audit-log/service.js';
import { budgetManager, getLlmProvider, normalizeProviderName } from '../providers/budget.js';
import { resolveProviderCredential } from '../providers/credentials.js';
import { sanitizeBriefContent, type EvidencePack } from './validator.js';

export const contentRouter = Router({ mergeParams: true });

async function buildEvidencePack(
  orgId: string,
  opportunityId?: string,
  brandId?: string,
): Promise<EvidencePack> {
  const [selectedBrand, competitors] = await Promise.all([
    brandId
      ? prisma.brand.findFirst({
          where: { id: brandId, organizationId: orgId, deletedAt: null },
        })
      : prisma.brand.findFirst({
          where: { organizationId: orgId, kind: 'PRIMARY', deletedAt: null },
        }),
    prisma.brand.findMany({
      where: { organizationId: orgId, kind: 'COMPETITOR', deletedAt: null, monitoringActive: true },
      select: { name: true },
      orderBy: { name: 'asc' },
      take: 15,
    }),
  ]);

  const brandName = selectedBrand?.name ?? 'Target Brand';
  const brandMetadata = selectedBrand
    ? {
        brandId: selectedBrand.id,
        industry: selectedBrand.industry || undefined,
        websiteUrl: selectedBrand.websiteUrl,
        description: selectedBrand.description || undefined,
        productsServices: selectedBrand.productsServices ?? [],
        targetAudience: selectedBrand.targetAudience || undefined,
        targetCountries: selectedBrand.targetCountries ?? [],
      }
    : undefined;
  const competitorNames = competitors
    .map((c) => c.name)
    .filter((name) => name.toLowerCase() !== brandName.toLowerCase());

  if (!opportunityId) {
    return {
      promptText: '',
      brandName,
      brandMetadata,
      competitorsMentioned: competitorNames,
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

  // Pull real independent web search results for this prompt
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
    brandMetadata,
    competitorsMentioned: competitorNames,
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
  const env = getEnv();
  const { provider: providerKey, model } = getGenerationModel(env);
  const providerEnum = normalizeProviderName(providerKey);
  const cred = await resolveProviderCredential(orgId, providerEnum);
  const credentialSource = cred.source === 'byok' ? 'byok' : 'platform';

  const reservation = await budgetManager.reserveBudget({
    orgId,
    provider: providerEnum,
    operation: 'generation',
    units: 1,
    credentialSource: cred.source,
  });

  if (!reservation.reserved) {
    throw Errors.budgetExceeded(
      reservation.reason ?? `Daily ${providerEnum} generation reserve exhausted`,
    );
  }

  const provider = getLlmProvider(providerKey);

  const systemPrompt = [
    'You are a GEO content strategist. Produce a JSON content brief strictly grounded in the provided EVIDENCE_PACK.',
    'RULES:',
    '1. Never invent URLs, statistics, or citations. Reference sources ONLY by their sourceId (e.g. "S1") in referencedSourceIds.',
    '2. Respond with valid JSON containing: goal, targetAudience, recommendedFormat, keyQuestions (string[]), outline ({heading, bullets[]}[]), entitiesToCover (string[]), faqSuggestions ({question, answer}[]), referencedSourceIds (string[]).',
  ].join('\n');

  const userPrompt = `Create a content brief titled "${title}".\n\nEVIDENCE_PACK:\n${JSON.stringify(evidencePack, null, 2)}`;

  let upstreamCalled = false;
  const started = Date.now();

  try {
    if (env.PROVIDER_MODE === 'live' && !cred.apiKey) {
      throw new ProviderError({
        kind: 'AUTH_FAILED',
        message: `${providerEnum} API key is not configured (neither organization BYOK nor platform key)`,
        retryable: false,
      });
    }

    upstreamCalled = true;
    const llmRes = await provider.generate({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.4,
      maxTokens: 900,
      apiKey: cred.apiKey ?? undefined,
      credentialSource,
    });

    await budgetManager.commitReservation(reservation.reservationId);

    await prisma.usageRecord.create({
      data: {
        organizationId: orgId,
        provider: providerEnum,
        operation: 'generation',
        model: llmRes.servedModel,
        units: 1,
        promptTokens: llmRes.usage.promptTokens,
        completionTokens: llmRes.usage.completionTokens,
        costUsd: llmRes.usage.costUsd,
        status: 'SUCCEEDED',
        credentialSource,
        providerCalled: true,
        attempt: 1,
        latencyMs: llmRes.latencyMs,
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
  } catch (err) {
    const latencyMs = Date.now() - started;
    const errKind = err instanceof ProviderError ? err.kind : 'UPSTREAM_ERROR';

    if (upstreamCalled) {
      await budgetManager.commitReservation(reservation.reservationId);
      await prisma.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: providerEnum,
          operation: 'generation',
          model,
          units: 1,
          status: errKind,
          credentialSource,
          providerCalled: true,
          attempt: 1,
          latencyMs,
        },
      });
    } else {
      await budgetManager.refundReservation(reservation.reservationId);
      await prisma.usageRecord.create({
        data: {
          organizationId: orgId,
          provider: providerEnum,
          operation: 'generation',
          model,
          units: 0,
          status: errKind,
          credentialSource,
          providerCalled: false,
          attempt: 1,
          latencyMs,
        },
      });
    }
    throw err;
  }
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
      const { opportunityId, brandId, personaId, title, generateImmediately } = req.body as {
        opportunityId?: string;
        brandId?: string;
        personaId?: string | null;
        title: string;
        generateImmediately: boolean;
      };

      const evidencePack = await buildEvidencePack(orgId, opportunityId, brandId);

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
