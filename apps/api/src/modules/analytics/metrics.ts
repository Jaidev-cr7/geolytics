/**
 * Pure, unit-tested GEOlytics analytics & historical trend calculation engine.
 *
 * Key invariants:
 * - Prompt repetitions are averaged per (promptId, provider, servedModel) FIRST,
 *   then macro-averaged across prompts so repeated runs never over-weight a prompt.
 * - Models and providers are never silently pooled; metrics are computed per
 *   `(provider, servedModel)`.
 * - Confidence intervals for Mention Rate and presence-based Share of Voice use
 *   seeded prompt-level percentile bootstrap (`bootstrapProportionCi` and
 *   `bootstrapShareOfVoiceCi`), treating prompts as the sampling unit.
 * - Prominence never defaults missing/invalid ranks to 1; unconditional prominence
 *   is macro-averaged across prompts (not divided by raw response count).
 * - LLM benchmark observations (`LLM_BENCHMARK`) and web search results (`WEB_SEARCH`)
 *   are strictly separated.
 */

import {
  bootstrapProportionCi,
  bootstrapShareOfVoiceCi,
  wilson95,
  type ConfidenceInterval,
  type WilsonInterval,
} from './stats.js';

export { wilson95, type ConfidenceInterval, type WilsonInterval };

export interface FeatureObservation {
  aiResponseId: string;
  promptId: string;
  servedModel: string;
  provider?: string;
  requestedModel?: string;
  modelRouting?: string;
  runDate: string; // YYYY-MM-DD
  answerFormat: string;
  mentionedBrandIds: string[];
  brandRanks: Record<string, number>;
  mentionCounts: Record<string, number>;
}

export interface BrandRef {
  id: string;
  name: string;
  kind: 'PRIMARY' | 'COMPETITOR';
}

export interface BenchmarkMetricsOptions {
  minPrompts?: number;
  minReps?: number;
  bootstrapResamples?: number;
  bootstrapSeed?: number;
}

/**
 * Computes ISO week bucket key `YYYY-Www` or daily key `YYYY-MM-DD`.
 */
export function toTimeBucket(dateStr: string, granularity: 'day' | 'week'): string {
  if (granularity === 'day') return dateStr.slice(0, 10);
  const d = new Date(`${dateStr.slice(0, 10)}T00:00:00Z`);
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function getValidPositiveRank(brandRanks: Record<string, number>, brandId: string): number | null {
  if (!Object.prototype.hasOwnProperty.call(brandRanks, brandId)) return null;
  const raw = brandRanks[brandId];
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return raw;
}

export interface BrandModelMetrics {
  brandId: string;
  brandName: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  provider: string;
  servedModel: string;
  requestedModels: string[];
  routingMismatchCount: number;
  promptCount: number;
  responseCount: number;
  avgRepsPerPrompt: number;
  minRepsPerPrompt: number;
  mentionRate: number;
  mentionRateCi: ConfidenceInterval;
  shareOfVoice: number;
  shareOfVoiceCi: ConfidenceInterval;
  rawCountShareOfVoice: number;
  conditionalProminence: number;
  unconditionalProminence: number;
  insufficientData: boolean;
  minPromptsRequired: number;
  minRepsRequired: number;
}

/**
 * Computes MR (with bootstrap CI), presence-based SoV (with joint bootstrap CI),
 * raw-count SoV, and prompt-macro-averaged prominence per (provider, servedModel, brand).
 *
 * Accepts either a legacy numeric `minPromptsForConfidence` third argument or an
 * options object `{ minPrompts, minReps, bootstrapResamples, bootstrapSeed }`.
 */
export function computeBenchmarkMetrics(
  observations: readonly FeatureObservation[],
  brands: readonly BrandRef[],
  minPromptsOrOptions: number | BenchmarkMetricsOptions = 5,
): BrandModelMetrics[] {
  const opts: BenchmarkMetricsOptions =
    typeof minPromptsOrOptions === 'number'
      ? { minPrompts: minPromptsOrOptions, minReps: 1 }
      : minPromptsOrOptions;

  const minPrompts = Math.max(1, Math.floor(opts.minPrompts ?? 5));
  const minReps = Math.max(1, Math.floor(opts.minReps ?? 1));
  const bootstrapResamples = Math.max(1, Math.floor(opts.bootstrapResamples ?? 2000));
  const bootstrapSeed = opts.bootstrapSeed ?? 42;

  const bySlice = new Map<string, { provider: string; servedModel: string; items: FeatureObservation[] }>();
  for (const obs of observations) {
    const provider = obs.provider?.trim() || 'unknown';
    const key = `${provider}||${obs.servedModel}`;
    let slice = bySlice.get(key);
    if (!slice) {
      slice = { provider, servedModel: obs.servedModel, items: [] };
      bySlice.set(key, slice);
    }
    slice.items.push(obs);
  }

  const results: BrandModelMetrics[] = [];

  for (const sliceKey of Array.from(bySlice.keys()).sort()) {
    const { provider, servedModel, items: modelObs } = bySlice.get(sliceKey)!;

    // Provenance metadata for this (provider, servedModel) slice
    const requestedModelSet = new Set<string>();
    let routingMismatchCount = 0;
    for (const obs of modelObs) {
      if (obs.requestedModel && obs.requestedModel.trim()) {
        requestedModelSet.add(obs.requestedModel.trim());
      }
      if (obs.modelRouting === 'MISMATCH') {
        routingMismatchCount += 1;
      }
    }
    const requestedModels = Array.from(requestedModelSet).sort();

    // Group by promptId to average repetitions first (sorted for deterministic resampling)
    const byPrompt = new Map<string, FeatureObservation[]>();
    for (const obs of modelObs) {
      const list = byPrompt.get(obs.promptId) ?? [];
      list.push(obs);
      byPrompt.set(obs.promptId, list);
    }

    const promptIds = Array.from(byPrompt.keys()).sort();
    const promptCount = promptIds.length;
    const responseCount = modelObs.length;
    const repCounts = promptIds.map((pid) => byPrompt.get(pid)!.length);
    const avgRepsPerPrompt = promptCount > 0 ? Number((responseCount / promptCount).toFixed(2)) : 0;
    const minRepsPerPrompt = repCounts.length > 0 ? Math.min(...repCounts) : 0;

    const promptRatesByBrand = new Map<string, number[]>();
    const mrSumByBrand = new Map<string, number>();
    const rawCountByBrand = new Map<string, number>();
    const condPromPromptSum = new Map<string, number>();
    const condPromPromptCount = new Map<string, number>();
    const uncondPromPromptSum = new Map<string, number>();

    for (const b of brands) {
      promptRatesByBrand.set(b.id, []);
      mrSumByBrand.set(b.id, 0);
      rawCountByBrand.set(b.id, 0);
      condPromPromptSum.set(b.id, 0);
      condPromPromptCount.set(b.id, 0);
      uncondPromPromptSum.set(b.id, 0);
    }

    const perPromptBrandRates: Array<Record<string, number>> = [];

    for (const pid of promptIds) {
      const reps = byPrompt.get(pid)!;
      const promptBrandRateRow: Record<string, number> = {};

      for (const b of brands) {
        let mentionedInReps = 0;
        let promptPromSum = 0;
        let promptValidRankCount = 0;

        for (const r of reps) {
          const isMentioned = r.mentionedBrandIds.includes(b.id);
          if (isMentioned) {
            mentionedInReps += 1;
            // Audit Finding #3: NEVER default missing/invalid rank to 1.
            // Only include mentions with a valid positive rank (> 0) in reciprocal-rank prominence.
            const validRank = getValidPositiveRank(r.brandRanks, b.id);
            if (validRank !== null) {
              promptPromSum += 1 / validRank;
              promptValidRankCount += 1;
            }
          }
          const rawCnt = r.mentionCounts[b.id];
          if (typeof rawCnt === 'number' && Number.isFinite(rawCnt) && rawCnt > 0) {
            rawCountByBrand.set(b.id, (rawCountByBrand.get(b.id) ?? 0) + rawCnt);
          }
        }

        const promptMr = mentionedInReps / reps.length;
        promptRatesByBrand.get(b.id)!.push(promptMr);
        promptBrandRateRow[b.id] = promptMr;
        mrSumByBrand.set(b.id, (mrSumByBrand.get(b.id) ?? 0) + promptMr);

        // Unconditional prominence: per-prompt average where unmentioned / unranked reps contribute 0
        const promptUncondProm = promptPromSum / reps.length;
        uncondPromPromptSum.set(b.id, (uncondPromPromptSum.get(b.id) ?? 0) + promptUncondProm);

        // Conditional prominence: averaged over valid-ranked mentions within prompt, then across prompts with valid ranks
        if (promptValidRankCount > 0) {
          const promptCondProm = promptPromSum / promptValidRankCount;
          condPromPromptSum.set(b.id, (condPromPromptSum.get(b.id) ?? 0) + promptCondProm);
          condPromPromptCount.set(b.id, (condPromPromptCount.get(b.id) ?? 0) + 1);
        }
      }

      perPromptBrandRates.push(promptBrandRateRow);
    }

    const totalMrSum = Array.from(mrSumByBrand.values()).reduce((a, c) => a + c, 0);
    const totalRawCount = Array.from(rawCountByBrand.values()).reduce((a, c) => a + c, 0);

    for (const b of brands) {
      const bMrSum = mrSumByBrand.get(b.id) ?? 0;
      const mentionRate = promptCount > 0 ? bMrSum / promptCount : 0;
      const shareOfVoice = totalMrSum > 0 ? bMrSum / totalMrSum : 0;
      const rawCountShareOfVoice = totalRawCount > 0 ? (rawCountByBrand.get(b.id) ?? 0) / totalRawCount : 0;
      const cCount = condPromPromptCount.get(b.id) ?? 0;
      const conditionalProminence = cCount > 0 ? (condPromPromptSum.get(b.id) ?? 0) / cCount : 0;
      // Macro-averaged across prompts (NOT divided by raw response count)
      const unconditionalProminence =
        promptCount > 0 ? (uncondPromPromptSum.get(b.id) ?? 0) / promptCount : 0;

      const promptRates = promptRatesByBrand.get(b.id) ?? [];
      const mentionRateCi = bootstrapProportionCi(promptRates, {
        resamples: bootstrapResamples,
        seed: bootstrapSeed,
      });
      const shareOfVoiceCi = bootstrapShareOfVoiceCi(perPromptBrandRates, b.id, {
        resamples: bootstrapResamples,
        seed: bootstrapSeed,
      });

      results.push({
        brandId: b.id,
        brandName: b.name,
        kind: b.kind,
        provider,
        servedModel,
        requestedModels,
        routingMismatchCount,
        promptCount,
        responseCount,
        avgRepsPerPrompt,
        minRepsPerPrompt,
        mentionRate: Number(mentionRate.toFixed(4)),
        mentionRateCi,
        shareOfVoice: Number(shareOfVoice.toFixed(4)),
        shareOfVoiceCi,
        rawCountShareOfVoice: Number(rawCountShareOfVoice.toFixed(4)),
        conditionalProminence: Number(conditionalProminence.toFixed(4)),
        unconditionalProminence: Number(unconditionalProminence.toFixed(4)),
        insufficientData: promptCount < minPrompts || minRepsPerPrompt < minReps,
        minPromptsRequired: minPrompts,
        minRepsRequired: minReps,
      });
    }
  }

  return results;
}

export interface VisibilityTrendPoint {
  bucket: string;
  provider: string;
  servedModel: string;
  seriesKey: string;
  seriesLabel: string;
  mentionRate: number;
  mentionRateCi: ConfidenceInterval;
  promptCount: number;
  responseCount: number;
  avgRepsPerPrompt: number;
  minRepsPerPrompt: number;
  insufficientData: boolean;
}

/**
 * Computes historical visibility trends with prompt-level bootstrap confidence intervals:
 * - groupBy='brand': primary brand visibility over time per (provider, model)
 * - groupBy='competitor': primary + competitor visibility over time per (provider, model)
 * - groupBy='content_format': primary brand visibility over time grouped by answerFormat
 */
export function computeVisibilityTrends(
  observations: readonly FeatureObservation[],
  brands: readonly BrandRef[],
  options: {
    groupBy: 'brand' | 'competitor' | 'content_format';
    granularity: 'day' | 'week';
    minPromptsPerBucket?: number;
    minRepsPerPrompt?: number;
    bootstrapResamples?: number;
    bootstrapSeed?: number;
  },
): VisibilityTrendPoint[] {
  const minPrompts = Math.max(1, Math.floor(options.minPromptsPerBucket ?? 2));
  const minReps = Math.max(1, Math.floor(options.minRepsPerPrompt ?? 1));
  const bootstrapResamples = Math.max(1, Math.floor(options.bootstrapResamples ?? 2000));
  const bootstrapSeed = options.bootstrapSeed ?? 42;

  const primaryBrand = brands.find((b) => b.kind === 'PRIMARY');
  if (!primaryBrand) return [];

  const buckets = new Map<string, FeatureObservation[]>();
  for (const obs of observations) {
    const bKey = toTimeBucket(obs.runDate, options.granularity);
    const provider = obs.provider?.trim() || 'unknown';
    const key = `${bKey}||${provider}||${obs.servedModel}`;
    const list = buckets.get(key) ?? [];
    list.push(obs);
    buckets.set(key, list);
  }

  const points: VisibilityTrendPoint[] = [];

  for (const [compoundKey, slice] of Array.from(buckets.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const [bucket, provider, servedModel] = compoundKey.split('||') as [string, string, string];

    if (options.groupBy === 'brand' || options.groupBy === 'competitor') {
      const targetBrands = options.groupBy === 'brand' ? [primaryBrand] : brands;

      const byPrompt = new Map<string, FeatureObservation[]>();
      for (const obs of slice) {
        const list = byPrompt.get(obs.promptId) ?? [];
        list.push(obs);
        byPrompt.set(obs.promptId, list);
      }

      const sortedPromptIds = Array.from(byPrompt.keys()).sort();
      const promptCount = sortedPromptIds.length;
      const repCounts = sortedPromptIds.map((pid) => byPrompt.get(pid)!.length);
      const avgRepsPerPrompt = promptCount > 0 ? Number((slice.length / promptCount).toFixed(2)) : 0;
      const minRepsPerPrompt = repCounts.length > 0 ? Math.min(...repCounts) : 0;

      for (const b of targetBrands) {
        const promptRates: number[] = [];
        let mrSum = 0;
        for (const pid of sortedPromptIds) {
          const reps = byPrompt.get(pid)!;
          const hits = reps.filter((r) => r.mentionedBrandIds.includes(b.id)).length;
          const rate = hits / reps.length;
          promptRates.push(rate);
          mrSum += rate;
        }
        const mentionRate = promptCount > 0 ? mrSum / promptCount : 0;
        const mentionRateCi = bootstrapProportionCi(promptRates, {
          resamples: bootstrapResamples,
          seed: bootstrapSeed,
        });

        points.push({
          bucket,
          provider,
          servedModel,
          seriesKey: b.id,
          seriesLabel: b.name,
          mentionRate: Number(mentionRate.toFixed(4)),
          mentionRateCi,
          promptCount,
          responseCount: slice.length,
          avgRepsPerPrompt,
          minRepsPerPrompt,
          insufficientData: promptCount < minPrompts || minRepsPerPrompt < minReps,
        });
      }
    } else {
      // content_format: group slice by answerFormat and compute primary brand visibility
      const byFormat = new Map<string, FeatureObservation[]>();
      for (const obs of slice) {
        const list = byFormat.get(obs.answerFormat) ?? [];
        list.push(obs);
        byFormat.set(obs.answerFormat, list);
      }
      for (const [fmt, fmtSlice] of Array.from(byFormat.entries()).sort(([a], [b]) => a.localeCompare(b))) {
        const byPrompt = new Map<string, FeatureObservation[]>();
        for (const obs of fmtSlice) {
          const list = byPrompt.get(obs.promptId) ?? [];
          list.push(obs);
          byPrompt.set(obs.promptId, list);
        }
        const sortedPromptIds = Array.from(byPrompt.keys()).sort();
        const promptCount = sortedPromptIds.length;
        const repCounts = sortedPromptIds.map((pid) => byPrompt.get(pid)!.length);
        const avgRepsPerPrompt = promptCount > 0 ? Number((fmtSlice.length / promptCount).toFixed(2)) : 0;
        const minRepsPerPrompt = repCounts.length > 0 ? Math.min(...repCounts) : 0;

        const promptRates: number[] = [];
        let mrSum = 0;
        for (const pid of sortedPromptIds) {
          const reps = byPrompt.get(pid)!;
          const hits = reps.filter((r) => r.mentionedBrandIds.includes(primaryBrand.id)).length;
          const rate = hits / reps.length;
          promptRates.push(rate);
          mrSum += rate;
        }
        const mentionRate = promptCount > 0 ? mrSum / promptCount : 0;
        const mentionRateCi = bootstrapProportionCi(promptRates, {
          resamples: bootstrapResamples,
          seed: bootstrapSeed,
        });

        points.push({
          bucket,
          provider,
          servedModel,
          seriesKey: fmt,
          seriesLabel: fmt,
          mentionRate: Number(mentionRate.toFixed(4)),
          mentionRateCi,
          promptCount,
          responseCount: fmtSlice.length,
          avgRepsPerPrompt,
          minRepsPerPrompt,
          insufficientData: promptCount < minPrompts || minRepsPerPrompt < minReps,
        });
      }
    }
  }

  return points;
}
