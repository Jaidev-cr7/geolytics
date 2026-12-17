import { Router } from 'express';
import { analyticsFilterSchema } from '@geolytics/shared';
import { prisma } from '../../lib/db.js';
import {
  computeBenchmarkMetrics,
  computeVisibilityTrends,
  type BrandRef,
  type FeatureObservation,
} from './metrics.js';

export const analyticsRouter = Router({ mergeParams: true });

async function loadObservationsAndBrands(
  orgId: string,
  query: Record<string, unknown>,
): Promise<{
  observations: FeatureObservation[];
  brands: BrandRef[];
  filter: ReturnType<typeof analyticsFilterSchema.parse>;
}> {
  const filter = analyticsFilterSchema.parse(query);
  const [brandsRaw, featuresRaw] = await Promise.all([
    prisma.brand.findMany({
      where: { organizationId: orgId, deletedAt: null },
      select: { id: true, name: true, kind: true },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    }),
    prisma.responseFeature.findMany({
      where: {
        organizationId: orgId,
        ...(filter.models && filter.models.length > 0 ? { servedModel: { in: filter.models } } : {}),
        ...(filter.promptIds && filter.promptIds.length > 0 ? { promptId: { in: filter.promptIds } } : {}),
        ...(filter.from || filter.to
          ? {
              runDate: {
                ...(filter.from ? { gte: new Date(filter.from) } : {}),
                ...(filter.to ? { lte: new Date(filter.to) } : {}),
              },
            }
          : {}),
      },
      orderBy: { runDate: 'asc' },
    }),
  ]);

  const observations: FeatureObservation[] = featuresRaw.map((f) => ({
    aiResponseId: f.aiResponseId,
    promptId: f.promptId,
    servedModel: f.servedModel,
    runDate: f.runDate.toISOString().slice(0, 10),
    answerFormat: f.answerFormat,
    mentionedBrandIds: f.mentionedBrandIds,
    brandRanks: (f.brandRanks ?? {}) as Record<string, number>,
    mentionCounts: (f.mentionCounts ?? {}) as Record<string, number>,
  }));

  return {
    observations,
    brands: brandsRaw.map((b) => ({ id: b.id, name: b.name, kind: b.kind })),
    filter,
  };
}

analyticsRouter.get('/overview', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { observations, brands } = await loadObservationsAndBrands(orgId, req.query as Record<string, unknown>);
    const metrics = computeBenchmarkMetrics(observations, brands);
    const primaryBrand = brands.find((b) => b.kind === 'PRIMARY') ?? null;

    // Independent Tavily web search summary (never pooled with LLM_BENCHMARK)
    const searchRuns = await prisma.searchRun.findMany({
      where: { organizationId: orgId, status: 'SUCCEEDED' },
      include: { results: { include: { webSource: true } } },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });

    const uniqueSearchPrompts = new Set(searchRuns.map((s) => s.promptId));
    let ownedVisiblePrompts = 0;
    const seenOwnedPrompt = new Set<string>();
    for (const sr of searchRuns) {
      if (sr.results.some((r) => r.ownership === 'OWNED')) {
        seenOwnedPrompt.add(sr.promptId);
      }
    }
    ownedVisiblePrompts = seenOwnedPrompt.size;

    const models = Array.from(new Set(observations.map((o) => o.servedModel)));
    const warnings: string[] = [];
    if (observations.length === 0) {
      warnings.push('No benchmark responses collected yet. Run a benchmark to populate metrics.');
    }

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      n: observations.length,
      models,
      primaryBrand,
      metrics,
      webSearchSummary: {
        evidenceType: 'WEB_SEARCH',
        n: uniqueSearchPrompts.size,
        ownedDomainVisibilityRate:
          uniqueSearchPrompts.size > 0
            ? Number((ownedVisiblePrompts / uniqueSearchPrompts.size).toFixed(4))
            : 0,
      },
      warnings,
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get('/competitors', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { observations, brands } = await loadObservationsAndBrands(orgId, req.query as Record<string, unknown>);
    const metrics = computeBenchmarkMetrics(observations, brands);

    // Compute net sentiment per brand from active sentiment model
    const activeModel = await prisma.modelVersion.findFirst({
      where: { task: 'SENTIMENT', status: 'ACTIVE' },
    });
    const sentimentByBrand: Record<string, { positive: number; negative: number; neutral: number; mixed: number; netSentiment: number; total: number }> = {};

    if (activeModel) {
      const preds = await prisma.sentimentPrediction.findMany({
        where: {
          organizationId: orgId,
          modelVersionId: activeModel.id,
          confidence: { gte: 0.5 },
        },
        include: { brandMention: { select: { brandId: true } } },
      });
      for (const p of preds) {
        const bid = p.brandMention.brandId;
        const entry = sentimentByBrand[bid] ?? {
          positive: 0,
          negative: 0,
          neutral: 0,
          mixed: 0,
          netSentiment: 0,
          total: 0,
        };
        if (p.label === 'POSITIVE') entry.positive += 1;
        else if (p.label === 'NEGATIVE') entry.negative += 1;
        else if (p.label === 'NEUTRAL') entry.neutral += 1;
        else if (p.label === 'MIXED') entry.mixed += 1;
        entry.total += 1;
        entry.netSentiment = Number(((entry.positive - entry.negative) / entry.total).toFixed(4));
        sentimentByBrand[bid] = entry;
      }
    }

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      n: observations.length,
      sentimentModel: activeModel ? { name: activeModel.name, version: activeModel.version, kind: activeModel.kind } : null,
      matrix: metrics.map((m) => ({
        ...m,
        sentiment: sentimentByBrand[m.brandId] ?? null,
      })),
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get('/sentiment', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const activeModel = await prisma.modelVersion.findFirst({
      where: { task: 'SENTIMENT', status: 'ACTIVE' },
    });
    if (!activeModel) {
      res.json({ evidenceType: 'LLM_BENCHMARK', n: 0, model: null, distribution: [], byAspect: [] });
      return;
    }

    const brandId = typeof req.query.brandId === 'string' && req.query.brandId ? req.query.brandId : undefined;
    const preds = await prisma.sentimentPrediction.findMany({
      where: {
        organizationId: orgId,
        modelVersionId: activeModel.id,
        ...(brandId ? { brandMention: { brandId } } : {}),
      },
      include: {
        brandMention: {
          select: {
            brandId: true,
            sentenceText: true,
            brand: { select: { name: true, kind: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    });

    const counts: Record<string, number> = { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0, MIXED: 0 };
    const byAspectMap = new Map<string, Record<string, number>>();
    for (const p of preds) {
      counts[p.label] = (counts[p.label] ?? 0) + 1;
      const asp = byAspectMap.get(p.aspect) ?? { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0, MIXED: 0, total: 0 };
      asp[p.label] = (asp[p.label] ?? 0) + 1;
      asp.total = (asp.total ?? 0) + 1;
      byAspectMap.set(p.aspect, asp);
    }

    const total = preds.length;
    res.json({
      evidenceType: 'LLM_BENCHMARK',
      n: total,
      model: { name: activeModel.name, version: activeModel.version, kind: activeModel.kind },
      distribution: Object.entries(counts).map(([label, count]) => ({
        label,
        count,
        share: total > 0 ? Number((count / total).toFixed(4)) : 0,
      })),
      byAspect: Array.from(byAspectMap.entries()).map(([aspect, c]) => ({
        aspect,
        ...c,
        insufficientData: (c.total ?? 0) < 5,
      })),
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get('/formats', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { observations } = await loadObservationsAndBrands(orgId, req.query as Record<string, unknown>);
    const answerMap = new Map<string, number>();
    for (const o of observations) {
      answerMap.set(o.answerFormat, (answerMap.get(o.answerFormat) ?? 0) + 1);
    }
    const totalAns = observations.length;

    const searchResults = await prisma.searchResult.findMany({
      where: { organizationId: orgId },
      include: { webSource: { select: { sourceCategory: true } } },
      take: 2000,
    });
    const srcMap = new Map<string, number>();
    for (const sr of searchResults) {
      const cat = sr.webSource.sourceCategory;
      srcMap.set(cat, (srcMap.get(cat) ?? 0) + 1);
    }
    const totalSrc = searchResults.length;

    res.json({
      llmAnswerFormats: {
        evidenceType: 'LLM_BENCHMARK',
        n: totalAns,
        items: Array.from(answerMap.entries()).map(([format, count]) => ({
          format,
          count,
          share: totalAns > 0 ? Number((count / totalAns).toFixed(4)) : 0,
        })),
      },
      webSourceCategories: {
        evidenceType: 'WEB_SEARCH',
        n: totalSrc,
        items: Array.from(srcMap.entries()).map(([category, count]) => ({
          category,
          count,
          share: totalSrc > 0 ? Number((count / totalSrc).toFixed(4)) : 0,
        })),
      },
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get('/domains', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const searchResults = await prisma.searchResult.findMany({
      where: { organizationId: orgId },
      include: {
        webSource: true,
        searchRun: { select: { promptId: true } },
      },
      take: 2000,
    });

    const domainAgg = new Map<
      string,
      { count: number; rankSum: number; prompts: Set<string>; category: string; ownership: string }
    >();
    for (const sr of searchResults) {
      const d = sr.webSource.domain;
      const cur = domainAgg.get(d) ?? {
        count: 0,
        rankSum: 0,
        prompts: new Set<string>(),
        category: sr.webSource.sourceCategory,
        ownership: sr.ownership,
      };
      cur.count += 1;
      cur.rankSum += sr.rank;
      cur.prompts.add(sr.searchRun.promptId);
      domainAgg.set(d, cur);
    }
    const total = searchResults.length;

    // Separate table for unverified model-stated domains
    const statedCitations = await prisma.responseCitation.findMany({
      where: { organizationId: orgId, evidenceType: 'MODEL_STATED_URL' },
      select: { domain: true, url: true },
      take: 1000,
    });
    const statedMap = new Map<string, number>();
    for (const c of statedCitations) {
      statedMap.set(c.domain, (statedMap.get(c.domain) ?? 0) + 1);
    }

    res.json({
      webSearchDomains: {
        evidenceType: 'WEB_SEARCH',
        n: total,
        items: Array.from(domainAgg.entries())
          .map(([domain, agg]) => ({
            domain,
            count: agg.count,
            share: total > 0 ? Number((agg.count / total).toFixed(4)) : 0,
            meanRank: Number((agg.rankSum / agg.count).toFixed(2)),
            promptCount: agg.prompts.size,
            category: agg.category,
            ownership: agg.ownership,
          }))
          .sort((a, b) => b.count - a.count),
      },
      modelStatedDomains: {
        evidenceType: 'MODEL_STATED_URL',
        n: statedCitations.length,
        items: Array.from(statedMap.entries())
          .map(([domain, count]) => ({ domain, count }))
          .sort((a, b) => b.count - a.count),
      },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * P0 Basic Historical Trend Analysis:
 * - groupBy=brand: primary brand visibility over time
 * - groupBy=competitor: brand & competitor visibility over time
 * - groupBy=content_format: visibility trends grouped by answer content format
 */
analyticsRouter.get('/trends', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const { observations, brands, filter } = await loadObservationsAndBrands(
      orgId,
      req.query as Record<string, unknown>,
    );

    const points = computeVisibilityTrends(observations, brands, {
      groupBy: filter.groupBy,
      granularity: filter.granularity,
    });

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      n: observations.length,
      groupBy: filter.groupBy,
      granularity: filter.granularity,
      models: Array.from(new Set(observations.map((o) => o.servedModel))),
      points,
    });
  } catch (err) {
    next(err);
  }
});
