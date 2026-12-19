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

function parseDateBound(dateStr: string, bound: 'start' | 'end'): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return new Date(`${dateStr}T${bound === 'end' ? '23:59:59.999' : '00:00:00.000'}Z`);
  }
  return new Date(dateStr);
}

async function resolveSentimentModelForOrg(
  orgId: string,
  requestedModelVersionId?: string,
): Promise<{
  activeModel: { id: string; name: string; version: string; kind: string } | null;
  displayedModel: { id: string; name: string; version: string; kind: string } | null;
  warning: string | null;
}> {
  const activeModel = await prisma.modelVersion.findFirst({
    where: { task: 'SENTIMENT', status: 'ACTIVE' },
    select: { id: true, name: true, version: true, kind: true },
  });

  if (requestedModelVersionId) {
    const requested = await prisma.modelVersion.findFirst({
      where: { id: requestedModelVersionId, task: 'SENTIMENT' },
      select: { id: true, name: true, version: true, kind: true },
    });
    return { activeModel, displayedModel: requested ?? activeModel, warning: null };
  }

  if (!activeModel) {
    return { activeModel: null, displayedModel: null, warning: null };
  }

  const activeCount = await prisma.sentimentPrediction.count({
    where: { organizationId: orgId, modelVersionId: activeModel.id },
  });
  if (activeCount > 0) {
    return { activeModel, displayedModel: activeModel, warning: null };
  }

  // Fallback to the latest sentiment model version that has predictions for this org,
  // with an explicit warning so historical predictions are never misattributed to the active model.
  const latestWithPreds = await prisma.sentimentPrediction.findFirst({
    where: { organizationId: orgId },
    orderBy: { createdAt: 'desc' },
    select: {
      modelVersion: { select: { id: true, name: true, version: true, kind: true } },
    },
  });

  if (latestWithPreds?.modelVersion) {
    const dm = latestWithPreds.modelVersion;
    return {
      activeModel,
      displayedModel: dm,
      warning: `Active model ${activeModel.name} (${activeModel.version}) has no scored predictions for this workspace yet; showing historical predictions from ${dm.name} (${dm.version}).`,
    };
  }

  return { activeModel, displayedModel: activeModel, warning: null };
}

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
                ...(filter.from ? { gte: parseDateBound(filter.from, 'start') } : {}),
                ...(filter.to ? { lte: parseDateBound(filter.to, 'end') } : {}),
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

    // Independent Tavily web search summary via exact DB aggregation (never pooled with LLM_BENCHMARK)
    const [searchSummaryRow] = await prisma.$queryRaw<
      Array<{ total_prompts: bigint; owned_prompts: bigint; total_runs: bigint }>
    >`
      SELECT
        COUNT(DISTINCT sr.prompt_id) AS total_prompts,
        COUNT(DISTINCT CASE WHEN res.ownership = 'OWNED' THEN sr.prompt_id END) AS owned_prompts,
        COUNT(DISTINCT sr.id) AS total_runs
      FROM search_runs sr
      LEFT JOIN search_results res ON res.search_run_id = sr.id
      WHERE sr.organization_id = ${orgId}::uuid
        AND sr.status = 'SUCCEEDED'
    `;
    const uniqueSearchPromptCount = Number(searchSummaryRow?.total_prompts ?? 0n);
    const ownedVisiblePrompts = Number(searchSummaryRow?.owned_prompts ?? 0n);
    const totalSearchRuns = Number(searchSummaryRow?.total_runs ?? 0n);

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
        n: uniqueSearchPromptCount,
        totalRuns: totalSearchRuns,
        ownedDomainVisibilityRate:
          uniqueSearchPromptCount > 0
            ? Number((ownedVisiblePrompts / uniqueSearchPromptCount).toFixed(4))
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

    // Compute net sentiment per brand strictly on LLM_BENCHMARK mentions (never pooled with WEB_SEARCH)
    const requestedModelId =
      typeof req.query.modelVersionId === 'string' && req.query.modelVersionId
        ? req.query.modelVersionId
        : undefined;
    const { activeModel, displayedModel, warning } = await resolveSentimentModelForOrg(orgId, requestedModelId);
    const sentimentByBrand: Record<string, { positive: number; negative: number; neutral: number; mixed: number; netSentiment: number; total: number }> = {};

    if (displayedModel) {
      const rows = await prisma.$queryRaw<
        Array<{ brand_id: string; label: string; cnt: bigint }>
      >`
        SELECT bm.brand_id, sp.label::text AS label, COUNT(*) AS cnt
        FROM sentiment_predictions sp
        JOIN brand_mentions bm ON bm.id = sp.brand_mention_id
        WHERE sp.organization_id = ${orgId}::uuid
          AND sp.model_version_id = ${displayedModel.id}::uuid
          AND bm.ai_response_id IS NOT NULL
        GROUP BY bm.brand_id, sp.label
      `;
      for (const row of rows) {
        const bid = row.brand_id;
        const cnt = Number(row.cnt);
        const entry = sentimentByBrand[bid] ?? {
          positive: 0,
          negative: 0,
          neutral: 0,
          mixed: 0,
          netSentiment: 0,
          total: 0,
        };
        if (row.label === 'POSITIVE') entry.positive += cnt;
        else if (row.label === 'NEGATIVE') entry.negative += cnt;
        else if (row.label === 'NEUTRAL') entry.neutral += cnt;
        else if (row.label === 'MIXED') entry.mixed += cnt;
        entry.total += cnt;
        entry.netSentiment = Number(((entry.positive - entry.negative) / entry.total).toFixed(4));
        sentimentByBrand[bid] = entry;
      }
    }

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      n: observations.length,
      sentimentModel: displayedModel ? { name: displayedModel.name, version: displayedModel.version, kind: displayedModel.kind } : null,
      activeSentimentModel: activeModel ? { name: activeModel.name, version: activeModel.version, kind: activeModel.kind } : null,
      warning,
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
    const requestedModelId =
      typeof req.query.modelVersionId === 'string' && req.query.modelVersionId
        ? req.query.modelVersionId
        : undefined;
    const evidenceFilter =
      req.query.evidenceType === 'WEB_SEARCH' || req.query.evidenceType === 'ALL'
        ? req.query.evidenceType
        : 'LLM_BENCHMARK';

    const { activeModel, displayedModel, warning } = await resolveSentimentModelForOrg(orgId, requestedModelId);
    if (!displayedModel) {
      res.json({ evidenceType: evidenceFilter, n: 0, model: null, activeModel: null, warning: null, distribution: [], byAspect: [] });
      return;
    }

    const brandId = typeof req.query.brandId === 'string' && req.query.brandId ? req.query.brandId : null;

    // Exact DB aggregation without row-limit truncation; keeps LLM_BENCHMARK and WEB_SEARCH separated
    const rows =
      evidenceFilter === 'LLM_BENCHMARK'
        ? await prisma.$queryRaw<Array<{ label: string; aspect: string; cnt: bigint }>>`
            SELECT sp.label::text AS label, sp.aspect::text AS aspect, COUNT(*) AS cnt
            FROM sentiment_predictions sp
            JOIN brand_mentions bm ON bm.id = sp.brand_mention_id
            WHERE sp.organization_id = ${orgId}::uuid
              AND sp.model_version_id = ${displayedModel.id}::uuid
              AND bm.ai_response_id IS NOT NULL
              AND (${brandId}::uuid IS NULL OR bm.brand_id = ${brandId}::uuid)
            GROUP BY sp.label, sp.aspect
          `
        : evidenceFilter === 'WEB_SEARCH'
          ? await prisma.$queryRaw<Array<{ label: string; aspect: string; cnt: bigint }>>`
              SELECT sp.label::text AS label, sp.aspect::text AS aspect, COUNT(*) AS cnt
              FROM sentiment_predictions sp
              JOIN brand_mentions bm ON bm.id = sp.brand_mention_id
              WHERE sp.organization_id = ${orgId}::uuid
                AND sp.model_version_id = ${displayedModel.id}::uuid
                AND bm.ai_response_id IS NULL
                AND (${brandId}::uuid IS NULL OR bm.brand_id = ${brandId}::uuid)
              GROUP BY sp.label, sp.aspect
            `
          : await prisma.$queryRaw<Array<{ label: string; aspect: string; cnt: bigint }>>`
              SELECT sp.label::text AS label, sp.aspect::text AS aspect, COUNT(*) AS cnt
              FROM sentiment_predictions sp
              JOIN brand_mentions bm ON bm.id = sp.brand_mention_id
              WHERE sp.organization_id = ${orgId}::uuid
                AND sp.model_version_id = ${displayedModel.id}::uuid
                AND (${brandId}::uuid IS NULL OR bm.brand_id = ${brandId}::uuid)
              GROUP BY sp.label, sp.aspect
            `;

    const counts: Record<string, number> = { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0, MIXED: 0 };
    const byAspectMap = new Map<string, Record<string, number>>();
    let total = 0;
    for (const row of rows) {
      const cnt = Number(row.cnt);
      total += cnt;
      counts[row.label] = (counts[row.label] ?? 0) + cnt;
      const asp = byAspectMap.get(row.aspect) ?? { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0, MIXED: 0, total: 0 };
      asp[row.label] = (asp[row.label] ?? 0) + cnt;
      asp.total = (asp.total ?? 0) + cnt;
      byAspectMap.set(row.aspect, asp);
    }

    res.json({
      evidenceType: evidenceFilter,
      n: total,
      model: { name: displayedModel.name, version: displayedModel.version, kind: displayedModel.kind },
      activeModel: activeModel ? { name: activeModel.name, version: activeModel.version, kind: activeModel.kind } : null,
      warning,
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

    const srcRows = await prisma.$queryRaw<Array<{ category: string; cnt: bigint }>>`
      SELECT ws.source_category::text AS category, COUNT(*) AS cnt
      FROM search_results sr
      JOIN web_sources ws ON ws.id = sr.web_source_id
      WHERE sr.organization_id = ${orgId}::uuid
      GROUP BY ws.source_category
      ORDER BY cnt DESC
    `;
    const totalSrc = srcRows.reduce((acc, r) => acc + Number(r.cnt), 0);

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
        items: srcRows.map((r) => {
          const count = Number(r.cnt);
          return {
            category: r.category,
            count,
            share: totalSrc > 0 ? Number((count / totalSrc).toFixed(4)) : 0,
          };
        }),
      },
    });
  } catch (err) {
    next(err);
  }
});

analyticsRouter.get('/domains', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const domainRows = await prisma.$queryRaw<
      Array<{
        domain: string;
        cnt: bigint;
        mean_rank: number;
        prompt_count: bigint;
        category: string;
        ownership: string;
      }>
    >`
      SELECT
        ws.domain,
        COUNT(*) AS cnt,
        ROUND(AVG(sr.rank)::numeric, 2)::float8 AS mean_rank,
        COUNT(DISTINCT srun.prompt_id) AS prompt_count,
        MIN(ws.source_category::text) AS category,
        MIN(sr.ownership::text) AS ownership
      FROM search_results sr
      JOIN web_sources ws ON ws.id = sr.web_source_id
      JOIN search_runs srun ON srun.id = sr.search_run_id
      WHERE sr.organization_id = ${orgId}::uuid
      GROUP BY ws.domain
      ORDER BY cnt DESC
      LIMIT 200
    `;
    const [totalRow] = await prisma.$queryRaw<Array<{ total: bigint }>>`
      SELECT COUNT(*) AS total FROM search_results WHERE organization_id = ${orgId}::uuid
    `;
    const total = Number(totalRow?.total ?? 0n);

    // Separate tables for provider-returned citations vs unverified model-stated URLs
    const [providerCitationRows, statedCitationRows] = await Promise.all([
      prisma.$queryRaw<Array<{ domain: string; cnt: bigint }>>`
        SELECT domain, COUNT(*) AS cnt
        FROM response_citations
        WHERE organization_id = ${orgId}::uuid AND evidence_type = 'PROVIDER_CITATION'
        GROUP BY domain
        ORDER BY cnt DESC
        LIMIT 200
      `,
      prisma.$queryRaw<Array<{ domain: string; cnt: bigint }>>`
        SELECT domain, COUNT(*) AS cnt
        FROM response_citations
        WHERE organization_id = ${orgId}::uuid AND evidence_type = 'MODEL_STATED_URL'
        GROUP BY domain
        ORDER BY cnt DESC
        LIMIT 200
      `,
    ]);

    const providerTotal = providerCitationRows.reduce((acc, r) => acc + Number(r.cnt), 0);
    const statedTotal = statedCitationRows.reduce((acc, r) => acc + Number(r.cnt), 0);

    res.json({
      webSearchDomains: {
        evidenceType: 'WEB_SEARCH',
        n: total,
        items: domainRows.map((r) => {
          const count = Number(r.cnt);
          return {
            domain: r.domain,
            count,
            share: total > 0 ? Number((count / total).toFixed(4)) : 0,
            meanRank: Number(r.mean_rank),
            promptCount: Number(r.prompt_count),
            category: r.category,
            ownership: r.ownership,
          };
        }),
      },
      providerCitationDomains: {
        evidenceType: 'PROVIDER_CITATION',
        n: providerTotal,
        items: providerCitationRows.map((r) => ({ domain: r.domain, count: Number(r.cnt) })),
      },
      modelStatedDomains: {
        evidenceType: 'MODEL_STATED_URL',
        n: statedTotal,
        items: statedCitationRows.map((r) => ({ domain: r.domain, count: Number(r.cnt) })),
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
