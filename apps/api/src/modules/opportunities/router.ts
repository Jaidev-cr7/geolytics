import { Router } from 'express';
import { updateOpportunityStatusSchema } from '@geolytics/shared';
import { prisma } from '../../lib/db.js';
import { Errors } from '../../lib/errors.js';
import { getQueues } from '../../jobs/queues.js';
import { requireRole } from '../../middleware/require-role.js';
import { validateBody } from '../../middleware/validate.js';
import { computeOpportunityScore } from './scoring.js';

export const opportunitiesRouter = Router({ mergeParams: true });

/**
 * Recomputes P0 PROMPT_GAP opportunities for an organization from collected benchmark observations.
 */
export async function recomputePromptGapOpportunities(orgId: string): Promise<number> {
  const [brands, prompts, features] = await Promise.all([
    prisma.brand.findMany({
      where: { organizationId: orgId, deletedAt: null },
      select: { id: true, name: true, kind: true },
    }),
    prisma.prompt.findMany({
      where: { organizationId: orgId, deletedAt: null, isActive: true },
      select: { id: true, text: true, businessRelevance: true, topicId: true },
    }),
    prisma.responseFeature.findMany({
      where: { organizationId: orgId },
      include: {
        aiResponse: { select: { id: true, textPlain: true, servedModel: true } },
      },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    }),
  ]);

  const primary = brands.find((b) => b.kind === 'PRIMARY');
  const competitors = brands.filter((b) => b.kind === 'COMPETITOR');
  if (!primary || competitors.length === 0) return 0;

  let upserted = 0;
  for (const prompt of prompts) {
    const pFeatures = features.filter((f) => f.promptId === prompt.id);
    if (pFeatures.length < 1) continue;

    const brandHits = pFeatures.filter((f) => f.mentionedBrandIds.includes(primary.id)).length;
    const brandMr = brandHits / pFeatures.length;

    const compRates = competitors.map((c) => {
      const hits = pFeatures.filter((f) => f.mentionedBrandIds.includes(c.id)).length;
      return { brand: c, mr: hits / pFeatures.length };
    });
    const maxCompMr = Math.max(0, ...compRates.map((c) => c.mr));
    const compsAboveHalf = compRates.filter((c) => c.mr >= 0.5);

    // P0 PROMPT_GAP detection rule: competitor visible (>=0.5), primary brand absent/low (<=0.2)
    if (maxCompMr < 0.5 || brandMr > 0.2) continue;

    const models = Array.from(new Set(pFeatures.map((f) => f.servedModel)));
    const modelsAgreeing = models.filter((m) => {
      const mSlice = pFeatures.filter((f) => f.servedModel === m);
      const bRate = mSlice.filter((f) => f.mentionedBrandIds.includes(primary.id)).length / mSlice.length;
      const cRate = Math.max(
        0,
        ...competitors.map(
          (c) => mSlice.filter((f) => f.mentionedBrandIds.includes(c.id)).length / mSlice.length,
        ),
      );
      return cRate >= 0.5 && bRate <= 0.2;
    }).length;

    const scored = computeOpportunityScore({
      brandMentionRate: brandMr,
      maxCompetitorMentionRate: maxCompMr,
      competitorsAboveHalfCount: compsAboveHalf.length,
      totalCompetitors: competitors.length,
      businessRelevance: prompt.businessRelevance,
      contentCoverageScore: null,
      monitoredResponseCount: pFeatures.length,
      modelsAgreeing,
      totalModels: models.length,
    });

    const compNames = compsAboveHalf.map((c) => c.brand.name).join(', ');
    const summary = `Competitors (${compNames}) appeared in ${Math.round(maxCompMr * 100)}% of benchmark answers (${pFeatures.length} observations across ${models.length} model(s)), while ${primary.name} appeared in ${Math.round(brandMr * 100)}%.`;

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
    const evidenceRows = pFeatures.slice(0, 3).map((f) => ({
      organizationId: orgId,
      opportunityId: opp.id,
      evidenceType: 'LLM_BENCHMARK' as const,
      aiResponseId: f.aiResponse.id,
      excerpt: f.aiResponse.textPlain.slice(0, 400),
      metadata: { servedModel: f.servedModel, answerFormat: f.answerFormat },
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
