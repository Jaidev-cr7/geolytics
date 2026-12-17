/**
 * Pure, unit-tested GEOlytics analytics & historical trend calculation engine.
 *
 * Key invariants:
 * - Prompt repetitions are averaged per (prompt, model) FIRST, then macro-averaged
 *   across prompts so repeated runs never over-weight a prompt.
 * - Models are never silently pooled; metrics are computed per `servedModel`.
 * - LLM benchmark observations (`LLM_BENCHMARK`) and Tavily search results
 *   (`WEB_SEARCH`) are strictly separated.
 */

export interface FeatureObservation {
  aiResponseId: string;
  promptId: string;
  servedModel: string;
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

export interface WilsonInterval {
  lower: number;
  upper: number;
}

/**
 * Wilson score 95% confidence interval for a proportion p over n trials.
 */
export function wilson95(p: number, n: number): WilsonInterval {
  if (n <= 0) return { lower: 0, upper: 0 };
  const z = 1.959963984540054;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return {
    lower: Number(Math.max(0, center - half).toFixed(4)),
    upper: Number(Math.min(1, center + half).toFixed(4)),
  };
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

export interface BrandModelMetrics {
  brandId: string;
  brandName: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  servedModel: string;
  promptCount: number;
  responseCount: number;
  mentionRate: number;
  mentionRateCi: WilsonInterval;
  shareOfVoice: number;
  rawCountShareOfVoice: number;
  conditionalProminence: number;
  unconditionalProminence: number;
  insufficientData: boolean;
}

/**
 * Computes MR, presence-based SoV, raw-count SoV, and prominence per (model, brand).
 */
export function computeBenchmarkMetrics(
  observations: readonly FeatureObservation[],
  brands: readonly BrandRef[],
  minPromptsForConfidence = 5,
): BrandModelMetrics[] {
  const byModel = new Map<string, FeatureObservation[]>();
  for (const obs of observations) {
    const list = byModel.get(obs.servedModel) ?? [];
    list.push(obs);
    byModel.set(obs.servedModel, list);
  }

  const results: BrandModelMetrics[] = [];

  for (const [servedModel, modelObs] of byModel.entries()) {
    // Group by promptId to average repetitions first
    const byPrompt = new Map<string, FeatureObservation[]>();
    for (const obs of modelObs) {
      const list = byPrompt.get(obs.promptId) ?? [];
      list.push(obs);
      byPrompt.set(obs.promptId, list);
    }

    const promptIds = Array.from(byPrompt.keys());
    const promptCount = promptIds.length;

    const mrSumByBrand = new Map<string, number>();
    const rawCountByBrand = new Map<string, number>();
    const condPromSum = new Map<string, number>();
    const condPromCount = new Map<string, number>();
    const uncondPromSum = new Map<string, number>();

    for (const b of brands) {
      mrSumByBrand.set(b.id, 0);
      rawCountByBrand.set(b.id, 0);
      condPromSum.set(b.id, 0);
      condPromCount.set(b.id, 0);
      uncondPromSum.set(b.id, 0);
    }

    for (const pid of promptIds) {
      const reps = byPrompt.get(pid)!;
      for (const b of brands) {
        let mentionedInReps = 0;
        for (const r of reps) {
          const isMentioned = r.mentionedBrandIds.includes(b.id);
          if (isMentioned) {
            mentionedInReps += 1;
            const rank = r.brandRanks[b.id] ?? 1;
            const prom = rank > 0 ? 1 / rank : 0;
            condPromSum.set(b.id, (condPromSum.get(b.id) ?? 0) + prom);
            condPromCount.set(b.id, (condPromCount.get(b.id) ?? 0) + 1);
            uncondPromSum.set(b.id, (uncondPromSum.get(b.id) ?? 0) + prom);
          }
          rawCountByBrand.set(b.id, (rawCountByBrand.get(b.id) ?? 0) + (r.mentionCounts[b.id] ?? 0));
        }
        const promptMr = mentionedInReps / reps.length;
        mrSumByBrand.set(b.id, (mrSumByBrand.get(b.id) ?? 0) + promptMr);
      }
    }

    const totalMrSum = Array.from(mrSumByBrand.values()).reduce((a, c) => a + c, 0);
    const totalRawCount = Array.from(rawCountByBrand.values()).reduce((a, c) => a + c, 0);

    for (const b of brands) {
      const bMrSum = mrSumByBrand.get(b.id) ?? 0;
      const mentionRate = promptCount > 0 ? bMrSum / promptCount : 0;
      const shareOfVoice = totalMrSum > 0 ? bMrSum / totalMrSum : 0;
      const rawCountShareOfVoice = totalRawCount > 0 ? (rawCountByBrand.get(b.id) ?? 0) / totalRawCount : 0;
      const cCount = condPromCount.get(b.id) ?? 0;
      const conditionalProminence = cCount > 0 ? (condPromSum.get(b.id) ?? 0) / cCount : 0;
      const unconditionalProminence =
        modelObs.length > 0 ? (uncondPromSum.get(b.id) ?? 0) / modelObs.length : 0;

      results.push({
        brandId: b.id,
        brandName: b.name,
        kind: b.kind,
        servedModel,
        promptCount,
        responseCount: modelObs.length,
        mentionRate: Number(mentionRate.toFixed(4)),
        mentionRateCi: wilson95(mentionRate, promptCount),
        shareOfVoice: Number(shareOfVoice.toFixed(4)),
        rawCountShareOfVoice: Number(rawCountShareOfVoice.toFixed(4)),
        conditionalProminence: Number(conditionalProminence.toFixed(4)),
        unconditionalProminence: Number(unconditionalProminence.toFixed(4)),
        insufficientData: promptCount < minPromptsForConfidence,
      });
    }
  }

  return results;
}

export interface VisibilityTrendPoint {
  bucket: string;
  servedModel: string;
  seriesKey: string;
  seriesLabel: string;
  mentionRate: number;
  promptCount: number;
  responseCount: number;
  insufficientData: boolean;
}

/**
 * Computes P0 basic historical visibility trends:
 * - groupBy='brand': primary brand visibility over time per model
 * - groupBy='competitor': primary + competitor visibility over time per model
 * - groupBy='content_format': primary brand visibility over time grouped by answerFormat
 */
export function computeVisibilityTrends(
  observations: readonly FeatureObservation[],
  brands: readonly BrandRef[],
  options: {
    groupBy: 'brand' | 'competitor' | 'content_format';
    granularity: 'day' | 'week';
    minPromptsPerBucket?: number;
  },
): VisibilityTrendPoint[] {
  const minPrompts = options.minPromptsPerBucket ?? 2;
  const primaryBrand = brands.find((b) => b.kind === 'PRIMARY');
  if (!primaryBrand) return [];

  const buckets = new Map<string, FeatureObservation[]>();
  for (const obs of observations) {
    const bKey = toTimeBucket(obs.runDate, options.granularity);
    const key = `${bKey}||${obs.servedModel}`;
    const list = buckets.get(key) ?? [];
    list.push(obs);
    buckets.set(key, list);
  }

  const points: VisibilityTrendPoint[] = [];

  for (const [compoundKey, slice] of Array.from(buckets.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const [bucket, servedModel] = compoundKey.split('||') as [string, string];

    if (options.groupBy === 'brand' || options.groupBy === 'competitor') {
      const targetBrands =
        options.groupBy === 'brand' ? [primaryBrand] : brands;

      const byPrompt = new Map<string, FeatureObservation[]>();
      for (const obs of slice) {
        const list = byPrompt.get(obs.promptId) ?? [];
        list.push(obs);
        byPrompt.set(obs.promptId, list);
      }

      for (const b of targetBrands) {
        let mrSum = 0;
        for (const reps of byPrompt.values()) {
          const hits = reps.filter((r) => r.mentionedBrandIds.includes(b.id)).length;
          mrSum += hits / reps.length;
        }
        const promptCount = byPrompt.size;
        points.push({
          bucket,
          servedModel,
          seriesKey: b.id,
          seriesLabel: b.name,
          mentionRate: Number((promptCount > 0 ? mrSum / promptCount : 0).toFixed(4)),
          promptCount,
          responseCount: slice.length,
          insufficientData: promptCount < minPrompts,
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
        let mrSum = 0;
        for (const reps of byPrompt.values()) {
          const hits = reps.filter((r) => r.mentionedBrandIds.includes(primaryBrand.id)).length;
          mrSum += hits / reps.length;
        }
        const promptCount = byPrompt.size;
        points.push({
          bucket,
          servedModel,
          seriesKey: fmt,
          seriesLabel: fmt,
          mentionRate: Number((promptCount > 0 ? mrSum / promptCount : 0).toFixed(4)),
          promptCount,
          responseCount: fmtSlice.length,
          insufficientData: promptCount < minPrompts,
        });
      }
    }
  }

  return points;
}
