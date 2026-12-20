import { Router } from 'express';
import { updateOpportunityStatusSchema } from '@geolytics/shared';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { getQueues } from '../../jobs/queues.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { computeOpportunityScore } from './scoring.js';

export const opportunitiesRouter = Router({ mergeParams: true });

export interface OpportunityFeatureRecord {
  promptId: string;
  provider: string;
  servedModel: string;
  answerFormat: string;
  runDate: Date;
  createdAt: Date;
  mentionedBrandIds: string[];
  runBatchId?: string | null;
  aiResponse: {
    id: string;
    textPlain: string;
    servedModel: string;
    provider?: string;
  };
}

export interface PromptGapAggregation {
  brandMentionRate: number;
  competitorRates: Array<{ brandId: string; brandName: string; mentionRate: number }>;
  maxCompetitorMentionRate: number;
  competitorsAboveHalf: Array<{ brandId: string; brandName: string; mentionRate: number }>;
  modelsAgreeing: number;
  totalModels: number;
  latestFeatures: OpportunityFeatureRecord[];
}

/**
 * Selects consistent latest features per (provider, servedModel) slice for a prompt
 * (using the newest runBatchId when available, falling back to newest runDate), then
 * averages repetitions within each slice BEFORE macro-averaging across slices so
 * uneven repetition counts never over-weight any model or stale batch.
 */
export function computePromptGapRates(
  promptFeatures: readonly OpportunityFeatureRecord[],
  primaryBrandId: string,
  competitors: ReadonlyArray<{ id: string; name: string }>,
): PromptGapAggregation | null {
  if (promptFeatures.length === 0) return null;

  const bySlice = new Map<string, OpportunityFeatureRecord[]>();
  for (const f of promptFeatures) {
    const provider = f.aiResponse.provider || f.provider || 'openrouter';
    const key = `${provider}||${f.servedModel}`;
    const list = bySlice.get(key) ?? [];
    list.push(f);
    bySlice.set(key, list);
  }

  const latestFeatures: OpportunityFeatureRecord[] = [];
  let brandRateSum = 0;
  const compRateSums = new Map<string, number>();
  for (const c of competitors) compRateSums.set(c.id, 0);

  let modelsAgreeing = 0;
  let totalModels = 0;

  for (const sliceKey of Array.from(bySlice.keys()).sort()) {
    const slice = bySlice.get(sliceKey)!;
    // Sort newest first by runDate then createdAt so we pick the latest consistent batch
    const sorted = [...slice].sort((a, b) => {
      const dateDiff = b.runDate.getTime() - a.runDate.getTime();
      if (dateDiff !== 0) return dateDiff;
      return b.createdAt.getTime() - a.createdAt.getTime();
    });

    const newest = sorted[0]!;
    const latestBatchId = newest.runBatchId ?? null;
    const latestDateKey = newest.runDate.toISOString().slice(0, 10);

    const consistentLatest = latestBatchId
      ? sorted.filter((f) => f.runBatchId === latestBatchId)
      : sorted.filter((f) => f.runDate.toISOString().slice(0, 10) === latestDateKey);

    if (consistentLatest.length === 0) continue;

    latestFeatures.push(...consistentLatest);
    totalModels += 1;

    const repsCount = consistentLatest.length;
    const bRate =
      consistentLatest.filter((f) => f.mentionedBrandIds.includes(primaryBrandId)).length / repsCount;
    brandRateSum += bRate;

    let sliceMaxCompRate = 0;
    for (const c of competitors) {
      const cRate =
        consistentLatest.filter((f) => f.mentionedBrandIds.includes(c.id)).length / repsCount;
      compRateSums.set(c.id, (compRateSums.get(c.id) ?? 0) + cRate);
      if (cRate > sliceMaxCompRate) sliceMaxCompRate = cRate;
    }

    if (sliceMaxCompRate >= 0.5 && bRate <= 0.2) {
      modelsAgreeing += 1;
    }
  }

  if (totalModels === 0) return null;

  const brandMentionRate = brandRateSum / totalModels;
  const competitorRates = competitors.map((c) => ({
    brandId: c.id,
    brandName: c.name,
    mentionRate: (compRateSums.get(c.id) ?? 0) / totalModels,
  }));
  const maxCompetitorMentionRate = Math.max(0, ...competitorRates.map((c) => c.mentionRate));
  const competitorsAboveHalf = competitorRates.filter((c) => c.mentionRate >= 0.5);

  return {
    brandMentionRate,
    competitorRates,
    maxCompetitorMentionRate,
    competitorsAboveHalf,
    modelsAgreeing,
    totalModels,
    latestFeatures,
  };
}

/**
 * Recomputes P0 PROMPT_GAP opportunities for an organization from collected benchmark observations.
 */
export async function recomputePromptGapOpportunities(orgId: string): Promise<number> {
  const [brands, prompts] = await Promise.all([
    prisma.brand.findMany({
      where: { organizationId: orgId, deletedAt: null },
      select: { id: true, name: true, kind: true },
    }),
    prisma.prompt.findMany({
      where: { organizationId: orgId, deletedAt: null, isActive: true },
      select: { id: true, text: true, businessRelevance: true, topicId: true },
    }),
  ]);

  const primary = brands.find((b) => b.kind === 'PRIMARY');
  const competitors = brands.filter((b) => b.kind === 'COMPETITOR');
  if (!primary || competitors.length === 0 || prompts.length === 0) return 0;

  const activePromptIds = prompts.map((p) => p.id);
  const rawFeatures = await prisma.responseFeature.findMany({
    where: {
      organizationId: orgId,
      promptId: { in: activePromptIds },
      aiResponse: { analysisStatus: 'SUCCEEDED' },
    },
    include: {
      aiResponse: {
        select: {
          id: true,
          textPlain: true,
          servedModel: true,
          provider: true,
          providerRun: { select: { runBatchId: true } },
        },
      },
    },
    orderBy: [{ runDate: 'desc' }, { createdAt: 'desc' }],
  });

  const featuresByPrompt = new Map<string, OpportunityFeatureRecord[]>();
  for (const f of rawFeatures) {
    const rec: OpportunityFeatureRecord = {
      promptId: f.promptId,
      provider: f.aiResponse.provider || f.provider || 'openrouter',
      servedModel: f.servedModel,
      answerFormat: f.answerFormat,
      runDate: f.runDate,
      createdAt: f.createdAt,
      mentionedBrandIds: f.mentionedBrandIds,
      runBatchId: f.aiResponse.providerRun?.runBatchId ?? null,
      aiResponse: {
        id: f.aiResponse.id,
        textPlain: f.aiResponse.textPlain,
        servedModel: f.aiResponse.servedModel,
        provider: f.aiResponse.provider,
      },
    };
    const list = featuresByPrompt.get(f.promptId) ?? [];
    list.push(rec);
    featuresByPrompt.set(f.promptId, list);
  }

  let upserted = 0;
  for (const prompt of prompts) {
    const pFeatures = featuresByPrompt.get(prompt.id);
    if (!pFeatures || pFeatures.length < 1) continue;

    const aggregated = computePromptGapRates(pFeatures, primary.id, competitors);
    if (!aggregated) continue;

    const {
      brandMentionRate: brandMr,
      maxCompetitorMentionRate: maxCompMr,
      competitorsAboveHalf: compsAboveHalf,
      modelsAgreeing,
      totalModels,
      latestFeatures,
    } = aggregated;

    // P0 PROMPT_GAP detection rule: competitor visible (>=0.5), primary brand absent/low (<=0.2)
    if (maxCompMr < 0.5 || brandMr > 0.2) continue;

    const scored = computeOpportunityScore({
      brandMentionRate: brandMr,
      maxCompetitorMentionRate: maxCompMr,
      competitorsAboveHalfCount: compsAboveHalf.length,
      totalCompetitors: competitors.length,
      businessRelevance: prompt.businessRelevance,
      contentCoverageScore: null,
      monitoredResponseCount: latestFeatures.length,
      modelsAgreeing,
      totalModels,
    });

    const compNames = compsAboveHalf.map((c) => c.brandName).join(', ');
    const summary = `Competitors (${compNames}) appeared in ${Math.round(maxCompMr * 100)}% of prompt-averaged benchmark answers (${latestFeatures.length} latest observations across ${totalModels} model slice(s)), while ${primary.name} appeared in ${Math.round(brandMr * 100)}%.`;

    const existing = await prisma.opportunity.findUnique({
      where: {
        organizationId_type_subjectKey: {
          organizationId: orgId,
          type: 'PROMPT_GAP',
          subjectKey: prompt.id,
        },
      },
    });

    if (existing && existing.status === 'DISMISSED' && scored.score - existing.score < 20) {
      continue;
    }

    const opp = await prisma.opportunity.upsert({
      where: {
        organizationId_type_subjectKey: {
          organizationId: orgId,
          type: 'PROMPT_GAP',
          subjectKey: prompt.id,
        },
      },
      update: {
        title: `Visibility gap: ${prompt.text.slice(0, 90)}`,
        summary,
        score: scored.score,
        scoreBreakdown: scored.breakdown as never,
        lastScoredAt: new Date(),
      },
      create: {
        organizationId: orgId,
        type: 'PROMPT_GAP',
        subjectKey: prompt.id,
        promptId: prompt.id,
        topicId: prompt.topicId,
        title: `Visibility gap: ${prompt.text.slice(0, 90)}`,
        summary,
        score: scored.score,
        scoreBreakdown: scored.breakdown as never,
        scoringVersion: scored.scoringVersion,
        status: 'NEW',
      },
    });

    // Replace evidence rows with latest supporting excerpts
    await prisma.opportunityEvidence.deleteMany({ where: { opportunityId: opp.id } });
    const evidenceRows = latestFeatures.slice(0, 3).map((f) => ({
      organizationId: orgId,
      opportunityId: opp.id,
      evidenceType: 'LLM_BENCHMARK' as const,
      aiResponseId: f.aiResponse.id,
      excerpt: f.aiResponse.textPlain.slice(0, 400),
      metadata: {
        provider: f.provider,
        servedModel: f.servedModel,
        answerFormat: f.answerFormat,
        runDate: f.runDate.toISOString().slice(0, 10),
      },
    }));
    if (evidenceRows.length > 0) {
      await prisma.opportunityEvidence.createMany({ data: evidenceRows });
    }
    upserted += 1;
  }

  return upserted;
}

opportunitiesRouter.get('/', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { status, type } = req.query;
    const opportunities = await prisma.opportunity.findMany({
      where: {
        organizationId: orgId,
        ...(typeof status === 'string' && status ? { status: status as never } : {}),
        ...(typeof type === 'string' && type ? { type: type as never } : {}),
      },
      include: {
        prompt: { select: { id: true, text: true, businessRelevance: true } },
        _count: { select: { evidence: true, briefs: true } },
      },
      orderBy: { score: 'desc' },
      take: 100,
    });
    res.json({ evidenceType: 'DERIVED_ESTIMATE', opportunities });
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.get('/:opportunityId', async (req, res, next) => {
  try {
    const opportunity = await prisma.opportunity.findFirst({
      where: { id: req.params.opportunityId, organizationId: req.org!.orgId },
      include: {
        prompt: { include: { topic: true, persona: true } },
        evidence: true,
        reviews: {
          include: { actor: { select: { id: true, name: true, email: true } } },
          orderBy: { createdAt: 'desc' },
        },
        briefs: { select: { id: true, title: true, status: true, createdAt: true } },
      },
    });
    if (!opportunity) return next(Errors.notFound('Opportunity not found'));
    res.json({ evidenceType: 'DERIVED_ESTIMATE', opportunity });
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.patch(
  '/:opportunityId/status',
  requireRole('ANALYST'),
  validateBody(updateOpportunityStatusSchema),
  async (req, res, next) => {
    try {
      const orgId = req.org!.orgId;
      const existing = await prisma.opportunity.findFirst({
        where: { id: req.params.opportunityId, organizationId: orgId },
      });
      if (!existing) return next(Errors.notFound('Opportunity not found'));

      const { status, note, dismissedReason } = req.body as {
        status: 'NEW' | 'IN_REVIEW' | 'ACCEPTED' | 'IN_PROGRESS' | 'DONE' | 'DISMISSED';
        note: string;
        dismissedReason?: string;
      };

      const [updated] = await prisma.$transaction([
        prisma.opportunity.update({
          where: { id: existing.id },
          data: {
            status,
            dismissedReason: status === 'DISMISSED' ? dismissedReason ?? note : null,
          },
        }),
        prisma.opportunityReview.create({
          data: {
            organizationId: orgId,
            opportunityId: existing.id,
            actorId: req.auth!.userId,
            fromStatus: existing.status,
            toStatus: status,
            note,
          },
        }),
      ]);

      res.json({ opportunity: updated });
    } catch (err) {
      next(err);
    }
  },
);

opportunitiesRouter.post('/recompute', requireRole('ANALYST'), async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    // Try queueing; if Redis is unavailable in dev/single-node, run inline cleanly
    try {
      await getQueues().opportunities.add(
        'opportunities.score',
        { orgId },
        { jobId: `opp-${orgId}-${Math.floor(Date.now() / 10000)}` },
      );
      res.status(202).json({ queued: true });
    } catch {
      const count = await recomputePromptGapOpportunities(orgId);
      res.json({ queued: false, recomputedCount: count });
    }
  } catch (err) {
    next(err);
  }
});
