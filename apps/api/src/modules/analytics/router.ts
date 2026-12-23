import { Prisma } from '@prisma/client';
import { Router } from 'express';
import { analyticsFilterSchema, type AnalyticsFilter, type ChangeStatus } from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { prisma } from '../../lib/db.js';
import {
  computeBenchmarkMetrics,
  computeVisibilityTrends,
  type BrandRef,
  type FeatureObservation,
} from './metrics.js';
import {
  benjaminiHochberg,
  pairedPeriodComparison,
  type ConfidenceInterval,
  type PeriodPromptRate,
} from './stats.js';

export const analyticsRouter = Router({ mergeParams: true });

export const API_MEASUREMENT_DISCLAIMER =
  'Measured via provider API; not consumer AI apps. Results reflect controlled benchmark observations and do not reproduce consumer ChatGPT, Gemini, Perplexity, or Google AI Overview apps.';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SEARCH_PROVIDERS = new Set(['searxng', 'tavily', 'google_search_grounding']);

function filterValidUuids(ids: readonly string[]): string[] {
  return ids.filter((id) => UUID_RE.test(id));
}

function parseDateBound(dateStr: string, bound: 'start' | 'end'): Date {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return new Date(`${dateStr}T${bound === 'end' ? '23:59:59.999' : '00:00:00.000'}Z`);
  }
  return new Date(dateStr);
}

function toSqlDateStr(dateStr: string, bound: 'start' | 'end'): string {
  return parseDateBound(dateStr, bound).toISOString().slice(0, 10);
}

function sqlUuidIn(ids: readonly string[]): Prisma.Sql {
  return Prisma.join(
    ids.map((id) => Prisma.sql`${id}::uuid`),
    ', ',
  );
}

function sqlTextIn(values: readonly string[]): Prisma.Sql {
  return Prisma.join(
    values.map((v) => Prisma.sql`${v}`),
    ', ',
  );
}

/**
 * Resolves effective prompt IDs from promptIds, topicIds, and personaIds filters.
 * Returns `null` when no prompt-scoping filter is active, or `string[]` (possibly empty) when active.
 */
async function resolveEffectivePromptIds(
  orgId: string,
  filter: AnalyticsFilter,
): Promise<string[] | null> {
  let effective: Set<string> | null = null;

  if (filter.promptIds && filter.promptIds.length > 0) {
    effective = new Set(filterValidUuids(filter.promptIds));
  }

  const validTopicIds = filter.topicIds && filter.topicIds.length > 0 ? filterValidUuids(filter.topicIds) : null;
  const validPersonaIds =
    filter.personaIds && filter.personaIds.length > 0 ? filterValidUuids(filter.personaIds) : null;

  if (validTopicIds !== null || validPersonaIds !== null) {
    if (
      (validTopicIds !== null && validTopicIds.length === 0) ||
      (validPersonaIds !== null && validPersonaIds.length === 0)
    ) {
      return [];
    }

    const matchedPrompts = await prisma.prompt.findMany({
      where: {
        organizationId: orgId,
        ...(validTopicIds ? { topicId: { in: validTopicIds } } : {}),
        ...(validPersonaIds ? { personaId: { in: validPersonaIds } } : {}),
      },
      select: { id: true },
    });
    const matchedSet = new Set(matchedPrompts.map((p) => p.id));

    if (effective === null) {
      effective = matchedSet;
    } else {
      effective = new Set(Array.from(effective).filter((id) => matchedSet.has(id)));
    }
  }

  return effective === null ? null : Array.from(effective);
}

function buildLlmSqlConditions(
  filter: AnalyticsFilter,
  effectivePromptIds: string[] | null,
): Prisma.Sql[] {
  const conds: Prisma.Sql[] = [];

  if (filter.from) {
    const fromDateStr = toSqlDateStr(filter.from, 'start');
    conds.push(Prisma.sql`COALESCE(rf.run_date, ar.created_at::date) >= ${fromDateStr}::date`);
  }
  if (filter.to) {
    const toDateStr = toSqlDateStr(filter.to, 'end');
    conds.push(Prisma.sql`COALESCE(rf.run_date, ar.created_at::date) <= ${toDateStr}::date`);
  }
  if (filter.models && filter.models.length > 0) {
    conds.push(Prisma.sql`ar.served_model IN (${sqlTextIn(filter.models)})`);
  }
  if (filter.requestedModels && filter.requestedModels.length > 0) {
    conds.push(Prisma.sql`ar.requested_model IN (${sqlTextIn(filter.requestedModels)})`);
  }
  if (filter.provider && filter.provider.trim()) {
    conds.push(Prisma.sql`ar.provider = ${filter.provider.trim()}`);
  }
  if (effectivePromptIds !== null) {
    if (effectivePromptIds.length === 0) {
      conds.push(Prisma.sql`FALSE`);
    } else {
      conds.push(Prisma.sql`ar.prompt_id IN (${sqlUuidIn(effectivePromptIds)})`);
    }
  }

  return conds;
}

function buildSearchSqlConditions(
  orgId: string,
  filter: AnalyticsFilter,
  effectivePromptIds: string[] | null,
): Prisma.Sql[] {
  const conds: Prisma.Sql[] = [
    Prisma.sql`srun.organization_id = ${orgId}::uuid`,
    Prisma.sql`srun.status = 'SUCCEEDED'`,
  ];

  if (filter.from) {
    conds.push(Prisma.sql`srun.created_at >= ${parseDateBound(filter.from, 'start')}`);
  }
  if (filter.to) {
    conds.push(Prisma.sql`srun.created_at <= ${parseDateBound(filter.to, 'end')}`);
  }
  if (filter.provider && SEARCH_PROVIDERS.has(filter.provider.trim())) {
    conds.push(Prisma.sql`srun.provider_key = ${filter.provider.trim()}`);
  }
  if (effectivePromptIds !== null) {
    if (effectivePromptIds.length === 0) {
      conds.push(Prisma.sql`FALSE`);
    } else {
      conds.push(Prisma.sql`srun.prompt_id IN (${sqlUuidIn(effectivePromptIds)})`);
    }
  }

  return conds;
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

  if (requestedModelVersionId && UUID_RE.test(requestedModelVersionId)) {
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

async function loadObservationsForFilter(
  orgId: string,
  filter: AnalyticsFilter,
  effectivePromptIds: string[] | null,
  dateOverride?: { from?: string; to?: string },
): Promise<FeatureObservation[]> {
  if (effectivePromptIds !== null && effectivePromptIds.length === 0) {
    return [];
  }

  const from = dateOverride ? dateOverride.from : filter.from;
  const to = dateOverride ? dateOverride.to : filter.to;
  const providerFilter = filter.provider?.trim() || undefined;

  const featuresRaw = await prisma.responseFeature.findMany({
    where: {
      organizationId: orgId,
      ...(filter.models && filter.models.length > 0 ? { servedModel: { in: filter.models } } : {}),
      ...(filter.requestedModels && filter.requestedModels.length > 0
        ? {
            OR: [
              { requestedModel: { in: filter.requestedModels } },
              { aiResponse: { requestedModel: { in: filter.requestedModels } } },
            ],
          }
        : {}),
      ...(providerFilter
        ? {
            OR: [
              { provider: providerFilter },
              { aiResponse: { provider: providerFilter } },
            ],
          }
        : {}),
      ...(effectivePromptIds !== null ? { promptId: { in: effectivePromptIds } } : {}),
      ...(from || to
        ? {
            runDate: {
              ...(from ? { gte: parseDateBound(from, 'start') } : {}),
              ...(to ? { lte: parseDateBound(to, 'end') } : {}),
            },
          }
        : {}),
    },
    include: {
      aiResponse: {
        select: {
          provider: true,
          requestedModel: true,
          modelRouting: true,
        },
      },
    },
    orderBy: { runDate: 'asc' },
  });

  return featuresRaw.map((f) => ({
    aiResponseId: f.aiResponseId,
    promptId: f.promptId,
    servedModel: f.servedModel,
    provider: f.aiResponse?.provider || f.provider || 'openrouter',
    requestedModel: f.requestedModel || f.aiResponse?.requestedModel || undefined,
    modelRouting: f.aiResponse?.modelRouting || 'UNKNOWN',
    runDate: f.runDate.toISOString().slice(0, 10),
    answerFormat: f.answerFormat,
    mentionedBrandIds: f.mentionedBrandIds,
    brandRanks: (f.brandRanks ?? {}) as Record<string, number>,
    mentionCounts: (f.mentionCounts ?? {}) as Record<string, number>,
  }));
}

async function loadObservationsAndBrands(
  orgId: string,
  query: Record<string, unknown>,
): Promise<{
  observations: FeatureObservation[];
  brands: BrandRef[];
  filter: AnalyticsFilter;
  effectivePromptIds: string[] | null;
}> {
  const filter = analyticsFilterSchema.parse(query);
  const effectivePromptIds = await resolveEffectivePromptIds(orgId, filter);

  const [brandsRaw, observations] = await Promise.all([
    prisma.brand.findMany({
      where: { organizationId: orgId, deletedAt: null },
      select: { id: true, name: true, kind: true },
      orderBy: [{ kind: 'asc' }, { name: 'asc' }],
    }),
    loadObservationsForFilter(orgId, filter, effectivePromptIds),
  ]);

  return {
    observations,
    brands: brandsRaw.map((b) => ({ id: b.id, name: b.name, kind: b.kind })),
    filter,
    effectivePromptIds,
  };
}

export interface AnalyticsEvidenceSummary {
  promptCount: number;
  successfulReps: number;
  failedReps: number;
  skippedBudgetReps: number;
  skippedUnavailableReps: number;
  providers: string[];
  servedModels: string[];
  requestedModels: string[];
  routingMismatches: number;
  minPromptsRequired: number;
  minRepsRequired: number;
  disclaimer: string;
}

async function loadEvidenceSummary(
  orgId: string,
  filter: AnalyticsFilter,
  effectivePromptIds: string[] | null,
  observations: readonly FeatureObservation[],
  minPromptsRequired: number,
  minRepsRequired: number,
): Promise<AnalyticsEvidenceSummary> {
  const conds: Prisma.Sql[] = [Prisma.sql`pr.organization_id = ${orgId}::uuid`];

  if (filter.from) {
    const fromDateStr = toSqlDateStr(filter.from, 'start');
    conds.push(Prisma.sql`COALESCE(rf.run_date, pr.created_at::date) >= ${fromDateStr}::date`);
  }
  if (filter.to) {
    const toDateStr = toSqlDateStr(filter.to, 'end');
    conds.push(Prisma.sql`COALESCE(rf.run_date, pr.created_at::date) <= ${toDateStr}::date`);
  }
  if (filter.provider && filter.provider.trim()) {
    conds.push(Prisma.sql`COALESCE(ar.provider, pr.provider_key) = ${filter.provider.trim()}`);
  }
  if (filter.models && filter.models.length > 0) {
    conds.push(Prisma.sql`COALESCE(ar.served_model, lm.model_identifier) IN (${sqlTextIn(filter.models)})`);
  }
  if (filter.requestedModels && filter.requestedModels.length > 0) {
    conds.push(
      Prisma.sql`COALESCE(ar.requested_model, lm.model_identifier) IN (${sqlTextIn(filter.requestedModels)})`,
    );
  }
  if (effectivePromptIds !== null) {
    if (effectivePromptIds.length === 0) {
      conds.push(Prisma.sql`FALSE`);
    } else {
      conds.push(Prisma.sql`pr.prompt_id IN (${sqlUuidIn(effectivePromptIds)})`);
    }
  }

  const statusRows = await prisma.$queryRaw<Array<{ status: string; cnt: bigint }>>`
    SELECT pr.status::text AS status, COUNT(*) AS cnt
    FROM provider_runs pr
    LEFT JOIN llm_models lm ON lm.id = pr.llm_model_id
    LEFT JOIN ai_responses ar ON ar.provider_run_id = pr.id
    LEFT JOIN response_features rf ON rf.ai_response_id = ar.id
    WHERE ${Prisma.join(conds, ' AND ')}
    GROUP BY pr.status
  `;

  let failedReps = 0;
  let skippedBudgetReps = 0;
  let skippedUnavailableReps = 0;
  for (const row of statusRows) {
    const cnt = Number(row.cnt);
    if (row.status === 'FAILED') failedReps += cnt;
    else if (row.status === 'SKIPPED_BUDGET') skippedBudgetReps += cnt;
    else if (row.status === 'SKIPPED_PROVIDER_UNAVAILABLE') skippedUnavailableReps += cnt;
  }

  const promptSet = new Set<string>();
  const providerSet = new Set<string>();
  const servedModelSet = new Set<string>();
  const requestedModelSet = new Set<string>();
  let routingMismatches = 0;

  for (const obs of observations) {
    promptSet.add(obs.promptId);
    if (obs.provider) providerSet.add(obs.provider);
    servedModelSet.add(obs.servedModel);
    if (obs.requestedModel) requestedModelSet.add(obs.requestedModel);
    if (obs.modelRouting === 'MISMATCH') routingMismatches += 1;
  }

  return {
    promptCount: promptSet.size,
    successfulReps: observations.length,
    failedReps,
    skippedBudgetReps,
    skippedUnavailableReps,
    providers: Array.from(providerSet).sort(),
    servedModels: Array.from(servedModelSet).sort(),
    requestedModels: Array.from(requestedModelSet).sort(),
    routingMismatches,
    minPromptsRequired,
    minRepsRequired,
    disclaimer: API_MEASUREMENT_DISCLAIMER,
  };
}

interface PeriodComparisonItem {
  brandId: string;
  brandName: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  provider: string;
  servedModel: string;
  periodAPromptCount: number;
  periodBPromptCount: number;
  pairedPromptCount: number;
  meanA: number;
  meanB: number;
  delta: number;
  ci: ConfidenceInterval;
  pValue: number;
  adjustedPValue: number;
  bhSignificant: boolean;
  status: ChangeStatus;
  unadjustedStatus: ChangeStatus;
  exploratory: boolean;
  direction: 'IMPROVED' | 'DECLINED' | 'UNCHANGED';
  insufficiencyReasons: string[];
}

interface PeriodComparisonPayload {
  baselinePeriod: { from: string | null; to: string | null };
  currentPeriod: { from: string | null; to: string | null };
  multipleComparisonMethod: 'benjamini_hochberg';
  alpha: number;
  minPromptsRequired: number;
  minRepsRequired: number;
  minEffectSize: number;
  comparisons: PeriodComparisonItem[];
}

function buildPeriodPromptRates(
  observations: readonly FeatureObservation[],
  brandId: string,
): PeriodPromptRate[] {
  const byPrompt = new Map<string, FeatureObservation[]>();
  for (const obs of observations) {
    const list = byPrompt.get(obs.promptId) ?? [];
    list.push(obs);
    byPrompt.set(obs.promptId, list);
  }
  const out: PeriodPromptRate[] = [];
  for (const [promptId, reps] of byPrompt.entries()) {
    const hits = reps.filter((r) => r.mentionedBrandIds.includes(brandId)).length;
    out.push({
      promptId,
      mentionRate: hits / reps.length,
      repCount: reps.length,
    });
  }
  return out;
}

function computePeriodComparisonGrid(
  baselineObservations: readonly FeatureObservation[],
  currentObservations: readonly FeatureObservation[],
  brands: readonly BrandRef[],
  filter: AnalyticsFilter,
  options: {
    minPrompts: number;
    minReps: number;
    minEffectSize: number;
    resamples: number;
  },
): PeriodComparisonPayload {
  const sliceMapA = new Map<string, FeatureObservation[]>();
  const sliceMapB = new Map<string, FeatureObservation[]>();
  const sliceKeys = new Set<string>();

  for (const obs of baselineObservations) {
    const key = `${obs.provider ?? 'unknown'}||${obs.servedModel}`;
    sliceKeys.add(key);
    const list = sliceMapA.get(key) ?? [];
    list.push(obs);
    sliceMapA.set(key, list);
  }
  for (const obs of currentObservations) {
    const key = `${obs.provider ?? 'unknown'}||${obs.servedModel}`;
    sliceKeys.add(key);
    const list = sliceMapB.get(key) ?? [];
    list.push(obs);
    sliceMapB.set(key, list);
  }

  const rawRows: Array<{
    brand: BrandRef;
    provider: string;
    servedModel: string;
    result: ReturnType<typeof pairedPeriodComparison>;
  }> = [];

  for (const sliceKey of Array.from(sliceKeys).sort()) {
    const [provider, servedModel] = sliceKey.split('||') as [string, string];
    const obsA = sliceMapA.get(sliceKey) ?? [];
    const obsB = sliceMapB.get(sliceKey) ?? [];

    for (const brand of brands) {
      const ratesA = buildPeriodPromptRates(obsA, brand.id);
      const ratesB = buildPeriodPromptRates(obsB, brand.id);
      const result = pairedPeriodComparison(ratesA, ratesB, {
        minPrompts: options.minPrompts,
        minReps: options.minReps,
        minEffectSize: options.minEffectSize,
        resamples: options.resamples,
        seed: 42,
      });
      rawRows.push({ brand, provider, servedModel, result });
    }
  }

  const alpha = 0.05;
  const bhResults = benjaminiHochberg(
    rawRows.map((r) => r.result.pValue),
    alpha,
  );
  const isMultiComparison = rawRows.length > 1;

  const comparisons: PeriodComparisonItem[] = rawRows.map((row, idx) => {
    const bh = bhResults[idx]!;
    const unadjustedStatus = row.result.status;
    let status: ChangeStatus = unadjustedStatus;
    let exploratory = true;

    if (unadjustedStatus === 'SUPPORTED') {
      if (!isMultiComparison || bh.significant) {
        status = 'SUPPORTED';
        exploratory = false;
      } else {
        // Did not survive Benjamini-Hochberg FDR adjustment across brand x model grid
        status = 'INCONCLUSIVE';
        exploratory = true;
      }
    } else {
      exploratory = true;
    }

    return {
      brandId: row.brand.id,
      brandName: row.brand.name,
      kind: row.brand.kind,
      provider: row.provider,
      servedModel: row.servedModel,
      periodAPromptCount: row.result.periodAPromptCount,
      periodBPromptCount: row.result.periodBPromptCount,
      pairedPromptCount: row.result.pairedPromptCount,
      meanA: row.result.meanA,
      meanB: row.result.meanB,
      delta: row.result.delta,
      ci: row.result.ci,
      pValue: row.result.pValue,
      adjustedPValue: bh.adjustedPValue,
      bhSignificant: bh.significant,
      status,
      unadjustedStatus,
      exploratory,
      direction: row.result.direction,
      insufficiencyReasons: row.result.insufficiencyReasons,
    };
  });

  return {
    baselinePeriod: { from: filter.compareFrom ?? null, to: filter.compareTo ?? null },
    currentPeriod: { from: filter.from ?? null, to: filter.to ?? null },
    multipleComparisonMethod: 'benjamini_hochberg',
    alpha,
    minPromptsRequired: options.minPrompts,
    minRepsRequired: options.minReps,
    minEffectSize: options.minEffectSize,
    comparisons,
  };
}

analyticsRouter.get('/overview', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const env = getEnv();
    const { observations, brands, filter, effectivePromptIds } = await loadObservationsAndBrands(
      orgId,
      req.query as Record<string, unknown>,
    );

    const minPrompts = filter.minPrompts ?? env.STATS_MIN_PROMPTS;
    const minReps = filter.minReps ?? env.STATS_MIN_REPS;

    const metrics = computeBenchmarkMetrics(observations, brands, {
      minPrompts,
      minReps,
      bootstrapResamples: env.STATS_BOOTSTRAP_RESAMPLES,
    });
    const primaryBrand = brands.find((b) => b.kind === 'PRIMARY') ?? null;

    const searchConds = buildSearchSqlConditions(orgId, filter, effectivePromptIds);

    const [evidence, searchSummaryRows, baselineObservations] = await Promise.all([
      loadEvidenceSummary(orgId, filter, effectivePromptIds, observations, minPrompts, minReps),
      // Independent web search summary via exact DB aggregation (never pooled with LLM_BENCHMARK)
      prisma.$queryRaw<Array<{ total_prompts: bigint; owned_prompts: bigint; total_runs: bigint }>>`
        SELECT
          COUNT(DISTINCT srun.prompt_id) AS total_prompts,
          COUNT(DISTINCT CASE WHEN res.ownership = 'OWNED' THEN srun.prompt_id END) AS owned_prompts,
          COUNT(DISTINCT srun.id) AS total_runs
        FROM search_runs srun
        LEFT JOIN search_results res ON res.search_run_id = srun.id
        WHERE ${Prisma.join(searchConds, ' AND ')}
      `,
      filter.compareFrom || filter.compareTo
        ? loadObservationsForFilter(orgId, filter, effectivePromptIds, {
            from: filter.compareFrom,
            to: filter.compareTo,
          })
        : Promise.resolve(null),
    ]);

    const searchSummaryRow = searchSummaryRows[0];
    const uniqueSearchPromptCount = Number(searchSummaryRow?.total_prompts ?? 0n);
    const ownedVisiblePrompts = Number(searchSummaryRow?.owned_prompts ?? 0n);
    const totalSearchRuns = Number(searchSummaryRow?.total_runs ?? 0n);

    const periodComparison = baselineObservations
      ? computePeriodComparisonGrid(baselineObservations, observations, brands, filter, {
          minPrompts,
          minReps,
          minEffectSize: env.STATS_MIN_EFFECT_SIZE,
          resamples: env.STATS_BOOTSTRAP_RESAMPLES,
        })
      : null;

    const models = Array.from(new Set(observations.map((o) => o.servedModel)));
    const warnings: string[] = [];
    if (observations.length === 0) {
      warnings.push('No benchmark responses collected yet. Run a benchmark to populate metrics.');
    } else if (evidence.promptCount < minPrompts) {
      warnings.push(
        `Sample contains ${evidence.promptCount} prompt(s); at least ${minPrompts} prompts and ${minReps} repetitions per prompt are recommended for reliable inference.`,
      );
    }
    if (evidence.routingMismatches > 0) {
      warnings.push(
        `${evidence.routingMismatches} observation(s) experienced a requested-vs-served model routing mismatch.`,
      );
    }

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      disclaimer: API_MEASUREMENT_DISCLAIMER,
      n: observations.length,
      models,
      evidence,
      primaryBrand,
      metrics,
      periodComparison,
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
    const env = getEnv();
    const { observations, brands, filter, effectivePromptIds } = await loadObservationsAndBrands(
      orgId,
      req.query as Record<string, unknown>,
    );

    const minPrompts = filter.minPrompts ?? env.STATS_MIN_PROMPTS;
    const minReps = filter.minReps ?? env.STATS_MIN_REPS;

    const metrics = computeBenchmarkMetrics(observations, brands, {
      minPrompts,
      minReps,
      bootstrapResamples: env.STATS_BOOTSTRAP_RESAMPLES,
    });

    const requestedModelId =
      typeof req.query.modelVersionId === 'string' && req.query.modelVersionId
        ? req.query.modelVersionId
        : undefined;

    const [evidence, sentimentModelInfo, baselineObservations] = await Promise.all([
      loadEvidenceSummary(orgId, filter, effectivePromptIds, observations, minPrompts, minReps),
      resolveSentimentModelForOrg(orgId, requestedModelId),
      filter.compareFrom || filter.compareTo
        ? loadObservationsForFilter(orgId, filter, effectivePromptIds, {
            from: filter.compareFrom,
            to: filter.compareTo,
          })
        : Promise.resolve(null),
    ]);

    const { activeModel, displayedModel, warning } = sentimentModelInfo;
    const sentimentByBrand: Record<
      string,
      {
        positive: number;
        negative: number;
        neutral: number;
        mixed: number;
        netSentiment: number;
        total: number;
        aggregationUnit: 'MENTION';
      }
    > = {};

    // Compute mention-level net sentiment (1 vote per active BrandMention) strictly on filtered LLM_BENCHMARK mentions
    if (displayedModel) {
      const llmConds = buildLlmSqlConditions(filter, effectivePromptIds);
      const whereParts: Prisma.Sql[] = [
        Prisma.sql`sp.organization_id = ${orgId}::uuid`,
        Prisma.sql`sp.model_version_id = ${displayedModel.id}::uuid`,
        Prisma.sql`bm.ai_response_id IS NOT NULL`,
        Prisma.sql`bm.superseded_at IS NULL`,
        ...llmConds,
      ];

      const rows = await prisma.$queryRaw<Array<{ brand_id: string; label: string; cnt: bigint }>>`
        WITH mention_label_votes AS (
          SELECT
            bm.id AS mention_id,
            bm.brand_id,
            sp.label::text AS label,
            COUNT(*) AS aspect_votes,
            SUM(sp.confidence) AS sum_confidence,
            MAX(sp.confidence) AS max_confidence,
            MAX(CASE WHEN sp.aspect = 'GENERAL' THEN 1 ELSE 0 END) AS has_general
          FROM sentiment_predictions sp
          JOIN brand_mentions bm ON bm.id = sp.brand_mention_id
          JOIN ai_responses ar ON ar.id = bm.ai_response_id
          LEFT JOIN response_features rf ON rf.ai_response_id = ar.id
          WHERE ${Prisma.join(whereParts, ' AND ')}
          GROUP BY bm.id, bm.brand_id, sp.label
        ),
        mention_resolved AS (
          SELECT DISTINCT ON (mention_id)
            mention_id,
            brand_id,
            label
          FROM mention_label_votes
          ORDER BY
            mention_id,
            aspect_votes DESC,
            sum_confidence DESC,
            max_confidence DESC,
            has_general DESC,
            label ASC
        )
        SELECT brand_id::text AS brand_id, label, COUNT(*) AS cnt
        FROM mention_resolved
        GROUP BY brand_id, label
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
          aggregationUnit: 'MENTION' as const,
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

    const periodComparison = baselineObservations
      ? computePeriodComparisonGrid(baselineObservations, observations, brands, filter, {
          minPrompts,
          minReps,
          minEffectSize: env.STATS_MIN_EFFECT_SIZE,
          resamples: env.STATS_BOOTSTRAP_RESAMPLES,
        })
      : null;

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      disclaimer: API_MEASUREMENT_DISCLAIMER,
      n: observations.length,
      evidence,
      sentimentAggregationUnit: 'MENTION',
      sentimentModel: displayedModel
        ? { name: displayedModel.name, version: displayedModel.version, kind: displayedModel.kind }
        : null,
      activeSentimentModel: activeModel
        ? { name: activeModel.name, version: activeModel.version, kind: activeModel.kind }
        : null,
      warning,
      periodComparison,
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
    const filter = analyticsFilterSchema.parse(req.query as Record<string, unknown>);
    const effectivePromptIds = await resolveEffectivePromptIds(orgId, filter);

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
      res.json({
        evidenceType: evidenceFilter,
        disclaimer: API_MEASUREMENT_DISCLAIMER,
        aggregationUnit: 'MENTION',
        byAspectAggregationUnit: 'ASPECT_PREDICTION',
        byAspectNote:
          'byAspect counts reflect aspect-level predictions (one mention may span multiple aspects); n, distribution, and netSentiment are aggregated at the mention level (1 vote per mention).',
        n: 0,
        netSentiment: 0,
        aspectPredictionCount: 0,
        model: null,
        activeModel: null,
        warning: null,
        distribution: [],
        byAspect: [],
      });
      return;
    }

    const rawBrandId = typeof req.query.brandId === 'string' && req.query.brandId ? req.query.brandId : null;
    if (rawBrandId && !UUID_RE.test(rawBrandId)) {
      res.json({
        evidenceType: evidenceFilter,
        disclaimer: API_MEASUREMENT_DISCLAIMER,
        aggregationUnit: 'MENTION',
        byAspectAggregationUnit: 'ASPECT_PREDICTION',
        byAspectNote:
          'byAspect counts reflect aspect-level predictions (one mention may span multiple aspects); n, distribution, and netSentiment are aggregated at the mention level (1 vote per mention).',
        n: 0,
        netSentiment: 0,
        aspectPredictionCount: 0,
        model: { name: displayedModel.name, version: displayedModel.version, kind: displayedModel.kind },
        activeModel: activeModel
          ? { name: activeModel.name, version: activeModel.version, kind: activeModel.kind }
          : null,
        warning,
        distribution: [
          { label: 'POSITIVE', count: 0, share: 0 },
          { label: 'NEGATIVE', count: 0, share: 0 },
          { label: 'NEUTRAL', count: 0, share: 0 },
          { label: 'MIXED', count: 0, share: 0 },
        ],
        byAspect: [],
      });
      return;
    }

    const baseConds: Prisma.Sql[] = [
      Prisma.sql`sp.organization_id = ${orgId}::uuid`,
      Prisma.sql`sp.model_version_id = ${displayedModel.id}::uuid`,
      Prisma.sql`bm.superseded_at IS NULL`,
    ];
    if (rawBrandId) {
      baseConds.push(Prisma.sql`bm.brand_id = ${rawBrandId}::uuid`);
    }

    const llmConds = buildLlmSqlConditions(filter, effectivePromptIds);
    const searchConds = buildSearchSqlConditions(orgId, filter, effectivePromptIds);

    if (evidenceFilter === 'LLM_BENCHMARK') {
      baseConds.push(Prisma.sql`bm.ai_response_id IS NOT NULL`, ...llmConds);
    } else if (evidenceFilter === 'WEB_SEARCH') {
      baseConds.push(Prisma.sql`bm.ai_response_id IS NULL`, Prisma.sql`bm.search_result_id IS NOT NULL`, ...searchConds);
    } else {
      const llmBranch = Prisma.join([Prisma.sql`bm.ai_response_id IS NOT NULL`, ...llmConds], ' AND ');
      const searchBranch = Prisma.join(
        [Prisma.sql`bm.ai_response_id IS NULL`, Prisma.sql`bm.search_result_id IS NOT NULL`, ...searchConds],
        ' AND ',
      );
      baseConds.push(Prisma.sql`((${llmBranch}) OR (${searchBranch}))`);
    }

    const whereClause = Prisma.join(baseConds, ' AND ');

    // Query 1: Mention-level distribution (1 vote per active BrandMention — Audit Finding #9)
    // Query 2: Aspect-level breakdown (clearly labeled as aspect-level predictions)
    const [mentionRows, aspectRows] = await Promise.all([
      prisma.$queryRaw<Array<{ label: string; cnt: bigint }>>`
        WITH mention_label_votes AS (
          SELECT
            bm.id AS mention_id,
            sp.label::text AS label,
            COUNT(*) AS aspect_votes,
            SUM(sp.confidence) AS sum_confidence,
            MAX(sp.confidence) AS max_confidence,
            MAX(CASE WHEN sp.aspect = 'GENERAL' THEN 1 ELSE 0 END) AS has_general
          FROM sentiment_predictions sp
          JOIN brand_mentions bm ON bm.id = sp.brand_mention_id
          LEFT JOIN ai_responses ar ON ar.id = bm.ai_response_id
          LEFT JOIN response_features rf ON rf.ai_response_id = ar.id
          LEFT JOIN search_results sres ON sres.id = bm.search_result_id
          LEFT JOIN search_runs srun ON srun.id = sres.search_run_id
          WHERE ${whereClause}
          GROUP BY bm.id, sp.label
        ),
        mention_resolved AS (
          SELECT DISTINCT ON (mention_id)
            mention_id,
            label
          FROM mention_label_votes
          ORDER BY
            mention_id,
            aspect_votes DESC,
            sum_confidence DESC,
            max_confidence DESC,
            has_general DESC,
            label ASC
        )
        SELECT label, COUNT(*) AS cnt
        FROM mention_resolved
        GROUP BY label
      `,
      prisma.$queryRaw<Array<{ label: string; aspect: string; cnt: bigint }>>`
        SELECT sp.label::text AS label, sp.aspect::text AS aspect, COUNT(*) AS cnt
        FROM sentiment_predictions sp
        JOIN brand_mentions bm ON bm.id = sp.brand_mention_id
        LEFT JOIN ai_responses ar ON ar.id = bm.ai_response_id
        LEFT JOIN response_features rf ON rf.ai_response_id = ar.id
        LEFT JOIN search_results sres ON sres.id = bm.search_result_id
        LEFT JOIN search_runs srun ON srun.id = sres.search_run_id
        WHERE ${whereClause}
        GROUP BY sp.label, sp.aspect
      `,
    ]);

    const mentionCounts: Record<string, number> = { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0, MIXED: 0 };
    let mentionTotal = 0;
    for (const row of mentionRows) {
      const cnt = Number(row.cnt);
      mentionTotal += cnt;
      mentionCounts[row.label] = (mentionCounts[row.label] ?? 0) + cnt;
    }
    const netSentiment =
      mentionTotal > 0
        ? Number(((mentionCounts.POSITIVE! - mentionCounts.NEGATIVE!) / mentionTotal).toFixed(4))
        : 0;

    const byAspectMap = new Map<string, Record<string, number>>();
    let aspectTotal = 0;
    for (const row of aspectRows) {
      const cnt = Number(row.cnt);
      aspectTotal += cnt;
      const asp = byAspectMap.get(row.aspect) ?? { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0, MIXED: 0, total: 0 };
      asp[row.label] = (asp[row.label] ?? 0) + cnt;
      asp.total = (asp.total ?? 0) + cnt;
      byAspectMap.set(row.aspect, asp);
    }

    res.json({
      evidenceType: evidenceFilter,
      disclaimer: API_MEASUREMENT_DISCLAIMER,
      aggregationUnit: 'MENTION',
      byAspectAggregationUnit: 'ASPECT_PREDICTION',
      byAspectNote:
        'byAspect counts reflect aspect-level predictions (one mention may span multiple aspects); n, distribution, and netSentiment are aggregated at the mention level (1 vote per mention).',
      n: mentionTotal,
      netSentiment,
      aspectPredictionCount: aspectTotal,
      model: { name: displayedModel.name, version: displayedModel.version, kind: displayedModel.kind },
      activeModel: activeModel
        ? { name: activeModel.name, version: activeModel.version, kind: activeModel.kind }
        : null,
      warning,
      distribution: Object.entries(mentionCounts).map(([label, count]) => ({
        label,
        count,
        share: mentionTotal > 0 ? Number((count / mentionTotal).toFixed(4)) : 0,
      })),
      byAspect: Array.from(byAspectMap.entries()).map(([aspect, c]) => ({
        aspect,
        ...c,
        level: 'ASPECT',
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
    const { observations, filter, effectivePromptIds } = await loadObservationsAndBrands(
      orgId,
      req.query as Record<string, unknown>,
    );
    const answerMap = new Map<string, number>();
    for (const o of observations) {
      answerMap.set(o.answerFormat, (answerMap.get(o.answerFormat) ?? 0) + 1);
    }
    const totalAns = observations.length;

    const searchConds = buildSearchSqlConditions(orgId, filter, effectivePromptIds);
    const srcRows = await prisma.$queryRaw<Array<{ category: string; cnt: bigint }>>`
      SELECT ws.source_category::text AS category, COUNT(*) AS cnt
      FROM search_results sr
      JOIN web_sources ws ON ws.id = sr.web_source_id
      JOIN search_runs srun ON srun.id = sr.search_run_id
      WHERE sr.organization_id = ${orgId}::uuid
        AND ${Prisma.join(searchConds, ' AND ')}
      GROUP BY ws.source_category
      ORDER BY cnt DESC
    `;
    const totalSrc = srcRows.reduce((acc, r) => acc + Number(r.cnt), 0);

    res.json({
      disclaimer: API_MEASUREMENT_DISCLAIMER,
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
    const filter = analyticsFilterSchema.parse(req.query as Record<string, unknown>);
    const effectivePromptIds = await resolveEffectivePromptIds(orgId, filter);

    const searchConds = buildSearchSqlConditions(orgId, filter, effectivePromptIds);
    const searchWhere = Prisma.join(
      [Prisma.sql`sr.organization_id = ${orgId}::uuid`, ...searchConds],
      ' AND ',
    );

    const llmConds = buildLlmSqlConditions(filter, effectivePromptIds);
    const citationBaseConds = [Prisma.sql`rc.organization_id = ${orgId}::uuid`, ...llmConds];

    const queryCitations = (evidenceType: 'PROVIDER_CITATION' | 'SEARCH_GROUNDING' | 'MODEL_STATED_URL') =>
      prisma.$queryRaw<Array<{ domain: string; cnt: bigint }>>`
        SELECT rc.domain, COUNT(*) AS cnt
        FROM response_citations rc
        JOIN ai_responses ar ON ar.id = rc.ai_response_id
        LEFT JOIN response_features rf ON rf.ai_response_id = ar.id
        WHERE ${Prisma.join(
          [...citationBaseConds, Prisma.sql`rc.evidence_type = ${evidenceType}::"EvidenceType"`],
          ' AND ',
        )}
        GROUP BY rc.domain
        ORDER BY cnt DESC
        LIMIT 200
      `;

    const [domainRows, totalRows, providerCitationRows, searchGroundingRows, statedCitationRows] =
      await Promise.all([
        prisma.$queryRaw<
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
          WHERE ${searchWhere}
          GROUP BY ws.domain
          ORDER BY cnt DESC
          LIMIT 200
        `,
        prisma.$queryRaw<Array<{ total: bigint }>>`
          SELECT COUNT(*) AS total
          FROM search_results sr
          JOIN search_runs srun ON srun.id = sr.search_run_id
          WHERE ${searchWhere}
        `,
        queryCitations('PROVIDER_CITATION'),
        queryCitations('SEARCH_GROUNDING'),
        queryCitations('MODEL_STATED_URL'),
      ]);

    const total = Number(totalRows[0]?.total ?? 0n);
    const providerTotal = providerCitationRows.reduce((acc, r) => acc + Number(r.cnt), 0);
    const groundingTotal = searchGroundingRows.reduce((acc, r) => acc + Number(r.cnt), 0);
    const statedTotal = statedCitationRows.reduce((acc, r) => acc + Number(r.cnt), 0);

    res.json({
      disclaimer: API_MEASUREMENT_DISCLAIMER,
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
      searchGroundingDomains: {
        evidenceType: 'SEARCH_GROUNDING',
        n: groundingTotal,
        items: searchGroundingRows.map((r) => ({ domain: r.domain, count: Number(r.cnt) })),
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
 * Historical Trend Analysis with prompt-level bootstrap confidence intervals:
 * - groupBy=brand: primary brand visibility over time
 * - groupBy=competitor: brand & competitor visibility over time
 * - groupBy=content_format: visibility trends grouped by answer content format
 */
analyticsRouter.get('/trends', async (req, res, next) => {
  try {
    const orgId = req.org!.orgId;
    const env = getEnv();
    const { observations, brands, filter, effectivePromptIds } = await loadObservationsAndBrands(
      orgId,
      req.query as Record<string, unknown>,
    );

    const minPrompts = filter.minPrompts ?? env.STATS_MIN_PROMPTS;
    const minReps = filter.minReps ?? env.STATS_MIN_REPS;

    const points = computeVisibilityTrends(observations, brands, {
      groupBy: filter.groupBy,
      granularity: filter.granularity,
      minPromptsPerBucket: minPrompts,
      minRepsPerPrompt: minReps,
      bootstrapResamples: env.STATS_BOOTSTRAP_RESAMPLES,
    });

    const evidence = await loadEvidenceSummary(
      orgId,
      filter,
      effectivePromptIds,
      observations,
      minPrompts,
      minReps,
    );

    res.json({
      evidenceType: 'LLM_BENCHMARK',
      disclaimer: API_MEASUREMENT_DISCLAIMER,
      n: observations.length,
      groupBy: filter.groupBy,
      granularity: filter.granularity,
      models: Array.from(new Set(observations.map((o) => o.servedModel))),
      evidence,
      points,
    });
  } catch (err) {
    next(err);
  }
});
