/**
 * Pure, deterministic statistical inference engine for GEOlytics analytics.
 *
 * Statistical invariants:
 * - Prompts are the sampling unit for benchmark inference (never raw repeated responses).
 * - Prompt repetitions are averaged per (promptId, provider, servedModel) FIRST to a
 *   per-prompt mention rate in [0, 1].
 * - Bootstrap confidence intervals use a seeded PRNG (mulberry32) so results are 100%
 *   reproducible for identical inputs and seeds.
 * - Paired period comparisons match prompts present in BOTH periods and classify changes as
 *   SUPPORTED, INCONCLUSIVE, or INSUFFICIENT_EVIDENCE.
 * - Multiple comparisons across brand x model grids are controlled via Benjamini-Hochberg.
 * - Wilson 95% intervals are strictly restricted to genuine single Bernoulli proportions
 *   (n independent binary trials, NOT repeated-run averages).
 */

import type { ChangeStatus } from '@geolytics/shared';

export interface ConfidenceInterval {
  lower: number;
  upper: number;
}

/** Alias retained for backward compatibility with existing callers/tests. */
export type WilsonInterval = ConfidenceInterval;

export interface BootstrapOptions {
  resamples?: number;
  seed?: number;
  alpha?: number;
}

export interface PromptRepetitionObservation {
  promptId: string;
  provider?: string;
  servedModel: string;
  mentioned: boolean;
  /** Positive 1-based rank if validly ranked; null/undefined/<=0 treated as unranked (never defaulted to 1). */
  rank?: number | null;
  mentionCount?: number;
}

export interface AggregatedPromptMetric {
  promptId: string;
  provider: string;
  servedModel: string;
  repCount: number;
  mentionRate: number;
  unconditionalProminence: number;
  conditionalProminence: number | null;
  validRankMentionCount: number;
  rawMentionCount: number;
}

export interface PeriodPromptRate {
  promptId: string;
  mentionRate: number;
  repCount: number;
}

export interface PairedPeriodComparisonOptions {
  minPrompts?: number;
  minReps?: number;
  minEffectSize?: number;
  resamples?: number;
  seed?: number;
  alpha?: number;
}

export interface PairedPeriodComparisonResult {
  periodAPromptCount: number;
  periodBPromptCount: number;
  pairedPromptCount: number;
  minRepsPeriodA: number;
  minRepsPeriodB: number;
  medianRepsPeriodA: number;
  medianRepsPeriodB: number;
  meanA: number;
  meanB: number;
  delta: number;
  ci: ConfidenceInterval;
  pValue: number;
  status: ChangeStatus;
  direction: 'IMPROVED' | 'DECLINED' | 'UNCHANGED';
  minPromptsRequired: number;
  minRepsRequired: number;
  minEffectSize: number;
  insufficiencyReasons: string[];
}

export interface BenjaminiHochbergEntry {
  index: number;
  rawPValue: number;
  adjustedPValue: number;
  qValue: number;
  significant: boolean;
}

export interface AspectSentimentInput {
  brandMentionId: string;
  brandId: string;
  aspect: string;
  label: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED';
  confidence: number;
}

export interface MentionSentimentSummary {
  positive: number;
  negative: number;
  neutral: number;
  mixed: number;
  total: number;
  netSentiment: number;
  aggregationUnit: 'MENTION';
}

export interface AggregatedMentionSentimentResult {
  overall: MentionSentimentSummary;
  byBrand: Record<string, MentionSentimentSummary>;
  resolvedMentions: Array<{
    brandMentionId: string;
    brandId: string;
    label: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED';
    aspectVotes: number;
  }>;
}

function round4(val: number): number {
  return Number(val.toFixed(4));
}

function round6(val: number): number {
  return Number(val.toFixed(6));
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0]!;
  const pos = clamp(q, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo]!;
  const weight = pos - lo;
  return sorted[lo]! * (1 - weight) + sorted[hi]! * weight;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid]!;
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Deterministic 32-bit PRNG (Mulberry32).
 * Produces uniform floats in [0, 1) reproducibly for a given integer seed.
 */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Wilson score 95% confidence interval for a genuine single Bernoulli proportion
 * (p = k / n over n independent binary trials).
 *
 * IMPORTANT: Do NOT use on repeated-run prompt averages (continuous rates in [0, 1]);
 * use `bootstrapProportionCi` for prompt-level aggregated rates.
 */
export function wilson95(p: number, n: number): WilsonInterval {
  if (n <= 0 || !Number.isFinite(p)) return { lower: 0, upper: 0 };
  const clampedP = clamp(p, 0, 1);
  const z = 1.959963984540054;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (clampedP + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((clampedP * (1 - clampedP)) / n + z2 / (4 * n * n))) / denom;
  return {
    lower: round4(Math.max(0, center - half)),
    upper: round4(Math.min(1, center + half)),
  };
}

/**
 * Aggregates raw repetition observations to prompt-level metrics first, grouped by
 * (promptId, provider, servedModel). Missing or non-positive ranks are never defaulted to 1.
 */
export function aggregatePromptMentionRates(
  observations: readonly PromptRepetitionObservation[],
): AggregatedPromptMetric[] {
  const groups = new Map<string, PromptRepetitionObservation[]>();

  for (const obs of observations) {
    const provider = obs.provider ?? 'unknown';
    const key = `${obs.promptId}||${provider}||${obs.servedModel}`;
    const list = groups.get(key) ?? [];
    list.push(obs);
    groups.set(key, list);
  }

  const results: AggregatedPromptMetric[] = [];
  for (const key of Array.from(groups.keys()).sort()) {
    const reps = groups.get(key)!;
    const [promptId, provider, servedModel] = key.split('||') as [string, string, string];
    let mentionedCount = 0;
    let validRankMentionCount = 0;
    let promSum = 0;
    let rawMentionCount = 0;

    for (const r of reps) {
      if (r.mentioned) {
        mentionedCount += 1;
        if (typeof r.rank === 'number' && Number.isFinite(r.rank) && r.rank > 0) {
          promSum += 1 / r.rank;
          validRankMentionCount += 1;
        }
      }
      if (typeof r.mentionCount === 'number' && Number.isFinite(r.mentionCount) && r.mentionCount > 0) {
        rawMentionCount += r.mentionCount;
      }
    }

    const repCount = reps.length;
    results.push({
      promptId,
      provider,
      servedModel,
      repCount,
      mentionRate: repCount > 0 ? mentionedCount / repCount : 0,
      unconditionalProminence: repCount > 0 ? promSum / repCount : 0,
      conditionalProminence: validRankMentionCount > 0 ? promSum / validRankMentionCount : null,
      validRankMentionCount,
      rawMentionCount,
    });
  }

  return results;
}

/**
 * Percentile bootstrap 95% confidence interval using prompts as the sampling unit.
 * Each value in `promptValues` is a per-prompt mention rate in [0, 1].
 */
export function bootstrapProportionCi(
  promptValues: readonly number[],
  options: BootstrapOptions = {},
): ConfidenceInterval {
  const n = promptValues.length;
  if (n === 0) return { lower: 0, upper: 0 };

  const resamples = Math.max(1, Math.floor(options.resamples ?? 2000));
  const seed = options.seed ?? 42;
  const alpha = clamp(options.alpha ?? 0.05, 0.0001, 0.5);

  const sanitized = promptValues.map((v) => (Number.isFinite(v) ? clamp(v, 0, 1) : 0));
  if (n === 1) {
    const v = round4(sanitized[0]!);
    return { lower: v, upper: v };
  }

  const rng = mulberry32(seed);
  const bootMeans = new Array<number>(resamples);

  for (let b = 0; b < resamples; b += 1) {
    let sum = 0;
    for (let i = 0; i < n; i += 1) {
      const idx = Math.floor(rng() * n);
      sum += sanitized[idx]!;
    }
    bootMeans[b] = sum / n;
  }

  bootMeans.sort((a, b) => a - b);
  const lower = round4(clamp(quantile(bootMeans, alpha / 2), 0, 1));
  const upper = round4(clamp(quantile(bootMeans, 1 - alpha / 2), 0, 1));
  return { lower: Math.min(lower, upper), upper: Math.max(lower, upper) };
}

/**
 * Percentile bootstrap 95% confidence interval for presence-based Share of Voice,
 * resampling prompts jointly across all tracked brands to preserve cross-brand covariance.
 */
export function bootstrapShareOfVoiceCi(
  perPromptBrandRates: readonly Record<string, number>[],
  targetBrandId: string,
  options: BootstrapOptions = {},
): ConfidenceInterval {
  const n = perPromptBrandRates.length;
  if (n === 0) return { lower: 0, upper: 0 };

  const resamples = Math.max(1, Math.floor(options.resamples ?? 2000));
  const seed = options.seed ?? 42;
  const alpha = clamp(options.alpha ?? 0.05, 0.0001, 0.5);

  // Precompute target rate and total-brand-rate per prompt for fast deterministic resampling
  const targetRates = new Array<number>(n);
  const totalRates = new Array<number>(n);
  for (let i = 0; i < n; i += 1) {
    const row = perPromptBrandRates[i]!;
    let target = 0;
    let total = 0;
    for (const [brandId, rawRate] of Object.entries(row)) {
      const rate = Number.isFinite(rawRate) ? Math.max(0, rawRate) : 0;
      total += rate;
      if (brandId === targetBrandId) {
        target = rate;
      }
    }
    targetRates[i] = target;
    totalRates[i] = total;
  }

  if (n === 1) {
    const sov = totalRates[0]! > 0 ? round4(clamp(targetRates[0]! / totalRates[0]!, 0, 1)) : 0;
    return { lower: sov, upper: sov };
  }

  const rng = mulberry32(seed);
  const bootSovs = new Array<number>(resamples);

  for (let b = 0; b < resamples; b += 1) {
    let targetSum = 0;
    let totalSum = 0;
    for (let i = 0; i < n; i += 1) {
      const idx = Math.floor(rng() * n);
      targetSum += targetRates[idx]!;
      totalSum += totalRates[idx]!;
    }
    bootSovs[b] = totalSum > 0 ? targetSum / totalSum : 0;
  }

  bootSovs.sort((a, b) => a - b);
  const lower = round4(clamp(quantile(bootSovs, alpha / 2), 0, 1));
  const upper = round4(clamp(quantile(bootSovs, 1 - alpha / 2), 0, 1));
  return { lower: Math.min(lower, upper), upper: Math.max(lower, upper) };
}

/**
 * Paired bootstrap comparison between Period A (baseline) and Period B (current).
 *
 * Matches prompts present in BOTH periods and bootstraps delta_i = rateB_i - rateA_i.
 * Assigns:
 * - 'INSUFFICIENT_EVIDENCE' if pairedPrompts < minPrompts, either period < minPrompts,
 *   or min/median reps per paired prompt < minReps.
 * - 'SUPPORTED' if sufficient evidence AND 95% CI excludes 0 AND |delta| >= minEffectSize.
 * - 'INCONCLUSIVE' otherwise.
 */
export function pairedPeriodComparison(
  periodAPrompts: readonly PeriodPromptRate[],
  periodBPrompts: readonly PeriodPromptRate[],
  options: PairedPeriodComparisonOptions = {},
): PairedPeriodComparisonResult {
  const minPrompts = Math.max(1, Math.floor(options.minPrompts ?? 20));
  const minReps = Math.max(1, Math.floor(options.minReps ?? 2));
  const minEffectSize = Math.max(0, options.minEffectSize ?? 0.05);
  const resamples = Math.max(1, Math.floor(options.resamples ?? 2000));
  const seed = options.seed ?? 42;
  const alpha = clamp(options.alpha ?? 0.05, 0.0001, 0.5);

  const mapA = new Map<string, PeriodPromptRate>();
  for (const p of periodAPrompts) {
    mapA.set(p.promptId, p);
  }
  const mapB = new Map<string, PeriodPromptRate>();
  for (const p of periodBPrompts) {
    mapB.set(p.promptId, p);
  }

  const pairedIds = Array.from(mapA.keys())
    .filter((id) => mapB.has(id))
    .sort();

  const periodAPromptCount = mapA.size;
  const periodBPromptCount = mapB.size;
  const pairedPromptCount = pairedIds.length;

  const repsA: number[] = [];
  const repsB: number[] = [];
  const ratesA: number[] = [];
  const ratesB: number[] = [];
  const deltas: number[] = [];

  for (const id of pairedIds) {
    const a = mapA.get(id)!;
    const b = mapB.get(id)!;
    const rA = Number.isFinite(a.mentionRate) ? clamp(a.mentionRate, 0, 1) : 0;
    const rB = Number.isFinite(b.mentionRate) ? clamp(b.mentionRate, 0, 1) : 0;
    ratesA.push(rA);
    ratesB.push(rB);
    deltas.push(rB - rA);
    repsA.push(Math.max(0, Math.floor(a.repCount)));
    repsB.push(Math.max(0, Math.floor(b.repCount)));
  }

  const minRepsPeriodA = repsA.length > 0 ? Math.min(...repsA) : 0;
  const minRepsPeriodB = repsB.length > 0 ? Math.min(...repsB) : 0;
  const medianRepsPeriodA = round4(median(repsA));
  const medianRepsPeriodB = round4(median(repsB));

  const insufficiencyReasons: string[] = [];
  if (periodAPromptCount < minPrompts) {
    insufficiencyReasons.push(`Baseline period has ${periodAPromptCount} prompts (minimum ${minPrompts} required).`);
  }
  if (periodBPromptCount < minPrompts) {
    insufficiencyReasons.push(`Current period has ${periodBPromptCount} prompts (minimum ${minPrompts} required).`);
  }
  if (pairedPromptCount < minPrompts) {
    insufficiencyReasons.push(`Only ${pairedPromptCount} matched prompts across both periods (minimum ${minPrompts} required).`);
  }
  if (pairedPromptCount > 0 && (minRepsPeriodA < minReps || medianRepsPeriodA < minReps)) {
    insufficiencyReasons.push(`Baseline period repetitions per prompt (min=${minRepsPeriodA}, median=${medianRepsPeriodA}) below minimum ${minReps}.`);
  }
  if (pairedPromptCount > 0 && (minRepsPeriodB < minReps || medianRepsPeriodB < minReps)) {
    insufficiencyReasons.push(`Current period repetitions per prompt (min=${minRepsPeriodB}, median=${medianRepsPeriodB}) below minimum ${minReps}.`);
  }

  const hasSufficientEvidence = insufficiencyReasons.length === 0;

  if (pairedPromptCount === 0) {
    return {
      periodAPromptCount,
      periodBPromptCount,
      pairedPromptCount: 0,
      minRepsPeriodA: 0,
      minRepsPeriodB: 0,
      medianRepsPeriodA: 0,
      medianRepsPeriodB: 0,
      meanA: 0,
      meanB: 0,
      delta: 0,
      ci: { lower: 0, upper: 0 },
      pValue: 1,
      status: 'INSUFFICIENT_EVIDENCE',
      direction: 'UNCHANGED',
      minPromptsRequired: minPrompts,
      minRepsRequired: minReps,
      minEffectSize,
      insufficiencyReasons,
    };
  }

  const meanA = ratesA.reduce((acc, v) => acc + v, 0) / pairedPromptCount;
  const meanB = ratesB.reduce((acc, v) => acc + v, 0) / pairedPromptCount;
  const delta = meanB - meanA;

  const rng = mulberry32(seed);
  const bootDeltas = new Array<number>(resamples);
  let leZeroCount = 0;
  let geZeroCount = 0;

  for (let b = 0; b < resamples; b += 1) {
    let sum = 0;
    for (let i = 0; i < pairedPromptCount; i += 1) {
      const idx = Math.floor(rng() * pairedPromptCount);
      sum += deltas[idx]!;
    }
    const meanDelta = sum / pairedPromptCount;
    bootDeltas[b] = meanDelta;
    if (meanDelta <= 0) leZeroCount += 1;
    if (meanDelta >= 0) geZeroCount += 1;
  }

  bootDeltas.sort((a, b) => a - b);
  const rawLower = clamp(quantile(bootDeltas, alpha / 2), -1, 1);
  const rawUpper = clamp(quantile(bootDeltas, 1 - alpha / 2), -1, 1);
  const ci: ConfidenceInterval = {
    lower: round4(Math.min(rawLower, rawUpper)),
    upper: round4(Math.max(rawLower, rawUpper)),
  };

  // Two-sided percentile-consistent bootstrap p-value
  const pPos = (1 + leZeroCount) / (resamples + 1);
  const pNeg = (1 + geZeroCount) / (resamples + 1);
  const pValue =
    deltas.every((d) => d === 0) ? 1 : round6(clamp(2 * Math.min(pPos, pNeg), 0, 1));

  const ciExcludesZero = (rawLower > 0 && rawUpper > 0) || (rawLower < 0 && rawUpper < 0);

  let status: ChangeStatus;
  if (!hasSufficientEvidence) {
    status = 'INSUFFICIENT_EVIDENCE';
  } else if (ciExcludesZero && Math.abs(delta) >= minEffectSize) {
    status = 'SUPPORTED';
  } else {
    status = 'INCONCLUSIVE';
  }

  const roundedDelta = round4(delta);
  const direction: 'IMPROVED' | 'DECLINED' | 'UNCHANGED' =
    roundedDelta > 0 ? 'IMPROVED' : roundedDelta < 0 ? 'DECLINED' : 'UNCHANGED';

  return {
    periodAPromptCount,
    periodBPromptCount,
    pairedPromptCount,
    minRepsPeriodA,
    minRepsPeriodB,
    medianRepsPeriodA,
    medianRepsPeriodB,
    meanA: round4(meanA),
    meanB: round4(meanB),
    delta: roundedDelta,
    ci,
    pValue,
    status,
    direction,
    minPromptsRequired: minPrompts,
    minRepsRequired: minReps,
    minEffectSize,
    insufficiencyReasons,
  };
}

/**
 * Benjamini-Hochberg step-up procedure for controlling the False Discovery Rate (FDR)
 * across multiple hypothesis tests (e.g., brand x model comparison grids).
 */
export function benjaminiHochberg(
  pValues: readonly number[],
  alpha = 0.05,
): BenjaminiHochbergEntry[] {
  const m = pValues.length;
  if (m === 0) return [];

  const clampedAlpha = clamp(alpha, 0, 1);
  const indexed = pValues.map((p, index) => ({
    index,
    rawPValue: Number.isFinite(p) ? clamp(p, 0, 1) : 1,
  }));

  indexed.sort((a, b) => a.rawPValue - b.rawPValue || a.index - b.index);

  const adjusted = new Array<number>(m);
  let runningMin = 1;
  for (let k = m - 1; k >= 0; k -= 1) {
    const rank = k + 1;
    const rawAdj = (indexed[k]!.rawPValue * m) / rank;
    runningMin = Math.min(runningMin, rawAdj, 1);
    adjusted[k] = runningMin;
  }

  const results = new Array<BenjaminiHochbergEntry>(m);
  for (let k = 0; k < m; k += 1) {
    const item = indexed[k]!;
    const qExact = adjusted[k]!;
    const qRounded = round6(qExact);
    results[item.index] = {
      index: item.index,
      rawPValue: round6(item.rawPValue),
      adjustedPValue: qRounded,
      qValue: qRounded,
      significant: qExact <= clampedAlpha,
    };
  }

  return results;
}

/**
 * Aggregates aspect-level sentiment predictions to the MENTION level (1 vote per BrandMention)
 * so a multi-aspect mention is never counted multiple times in brand netSentiment or overall
 * distribution.
 *
 * Tie-breaking order matches the PostgreSQL DISTINCT ON query in analytics/router.ts:
 * 1. Majority vote (aspect_votes DESC)
 * 2. Highest sum of confidence across agreeing aspects (sum_confidence DESC)
 * 3. Highest single-aspect confidence (max_confidence DESC)
 * 4. GENERAL aspect preference (has_general DESC)
 * 5. Deterministic alphabetical label tie-breaker (label ASC)
 */
export function aggregateMentionLevelSentiment(
  predictions: readonly AspectSentimentInput[],
): AggregatedMentionSentimentResult {
  type Label = AspectSentimentInput['label'];
  interface VoteBucket {
    aspectVotes: number;
    sumConfidence: number;
    maxConfidence: number;
    hasGeneral: number;
  }

  const byMention = new Map<
    string,
    { brandId: string; votes: Map<Label, VoteBucket> }
  >();

  for (const pred of predictions) {
    let entry = byMention.get(pred.brandMentionId);
    if (!entry) {
      entry = { brandId: pred.brandId, votes: new Map() };
      byMention.set(pred.brandMentionId, entry);
    }
    const conf = Number.isFinite(pred.confidence) ? pred.confidence : 0;
    const bucket = entry.votes.get(pred.label) ?? {
      aspectVotes: 0,
      sumConfidence: 0,
      maxConfidence: -Infinity,
      hasGeneral: 0,
    };
    bucket.aspectVotes += 1;
    bucket.sumConfidence += conf;
    bucket.maxConfidence = Math.max(bucket.maxConfidence, conf);
    if (pred.aspect === 'GENERAL') bucket.hasGeneral = 1;
    entry.votes.set(pred.label, bucket);
  }

  const makeEmpty = (): MentionSentimentSummary => ({
    positive: 0,
    negative: 0,
    neutral: 0,
    mixed: 0,
    total: 0,
    netSentiment: 0,
    aggregationUnit: 'MENTION',
  });

  const overall = makeEmpty();
  const byBrand: Record<string, MentionSentimentSummary> = {};
  const resolvedMentions: AggregatedMentionSentimentResult['resolvedMentions'] = [];

  for (const [brandMentionId, data] of byMention.entries()) {
    const candidates = Array.from(data.votes.entries()).sort(([labelA, a], [labelB, b]) => {
      if (b.aspectVotes !== a.aspectVotes) return b.aspectVotes - a.aspectVotes;
      if (b.sumConfidence !== a.sumConfidence) return b.sumConfidence - a.sumConfidence;
      if (b.maxConfidence !== a.maxConfidence) return b.maxConfidence - a.maxConfidence;
      if (b.hasGeneral !== a.hasGeneral) return b.hasGeneral - a.hasGeneral;
      return labelA.localeCompare(labelB);
    });

    const winner = candidates[0];
    if (!winner) continue;
    const [winningLabel, winningBucket] = winner;

    resolvedMentions.push({
      brandMentionId,
      brandId: data.brandId,
      label: winningLabel,
      aspectVotes: winningBucket.aspectVotes,
    });

    const brandSummary = byBrand[data.brandId] ?? makeEmpty();
    for (const target of [overall, brandSummary]) {
      if (winningLabel === 'POSITIVE') target.positive += 1;
      else if (winningLabel === 'NEGATIVE') target.negative += 1;
      else if (winningLabel === 'NEUTRAL') target.neutral += 1;
      else if (winningLabel === 'MIXED') target.mixed += 1;
      target.total += 1;
      target.netSentiment =
        target.total > 0 ? round4((target.positive - target.negative) / target.total) : 0;
    }
    byBrand[data.brandId] = brandSummary;
  }

  return { overall, byBrand, resolvedMentions };
}
