/**
 * Pure, deterministic sampling strategies for human annotation:
 *
 * 1. `sampleForGoldEvaluation` — unbiased, reproducible stratified sampling across
 *    the COMPLETE eligible mention dataset (NO recency cutoff, NO uncertainty sorting).
 *    Stratifies proportionally with documented floor quotas across
 *    `brandId x predictedClass x sourceType x provider`.
 *
 * 2. `sampleForActiveLearning` — explicitly separated uncertainty-prioritized sampler
 *    labeled `ACTIVE_LEARNING` for training data collection (never for unbiased evaluation).
 */

export interface SamplingCandidate {
  id: string;
  brandId: string;
  brandName?: string;
  predictedClass: string;
  confidence: number;
  sourceType: string;
  provider: string;
  aspect?: string;
}

export interface SampledItem<T extends SamplingCandidate> {
  item: T;
  stratumKey: string;
}

export interface StratumCountEntry {
  population: number;
  sampled: number;
  brandId: string;
  predictedClass: string;
  sourceType: string;
  provider: string;
}

export interface ClassQuotaEntry {
  population: number;
  sampled: number;
  populationShare: number;
  sampledShare: number;
  oversampled: boolean;
}

export interface GoldEvaluationSamplingPlan {
  purpose: 'GOLD_EVALUATION';
  strategy: 'STRATIFIED_PROPORTIONAL_WITH_CLASS_FLOORS';
  seed: number;
  targetCount: number;
  actualCount: number;
  eligiblePopulationCount: number;
  minPerClassRequested: number;
  classQuotas: Record<string, ClassQuotaEntry>;
  stratumCounts: Record<string, StratumCountEntry>;
  brandCounts: Record<string, number>;
  sourceTypeCounts: Record<string, number>;
  providerCounts: Record<string, number>;
  notes: string[];
}

export interface ActiveLearningSamplingPlan {
  purpose: 'ACTIVE_LEARNING';
  strategy: 'UNCERTAINTY_PRIORITIZED_WITH_BRAND_CAP';
  seed: number;
  targetCount: number;
  actualCount: number;
  eligiblePopulationCount: number;
  brandCapRatio: number;
  brandCap: number;
  meanSampledConfidence: number;
  meanPopulationConfidence: number;
  stratumCounts: Record<string, StratumCountEntry>;
  brandCounts: Record<string, number>;
  sourceTypeCounts: Record<string, number>;
  providerCounts: Record<string, number>;
  notes: string[];
}

export interface GoldEvaluationOptions {
  targetCount: number;
  minPerClass?: number;
  seed?: number;
}

export interface ActiveLearningOptions {
  targetCount: number;
  brandCapRatio?: number;
  seed?: number;
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Deterministic Mulberry32 PRNG.
 */
function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Deterministic Fisher-Yates shuffle on a cloned array.
 */
function seededShuffle<T>(items: readonly T[], rng: () => number): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Canonical stratum key combining brand, predicted sentiment class, source surface, and provider.
 */
export function buildStratumKey(c: Pick<SamplingCandidate, 'brandId' | 'predictedClass' | 'sourceType' | 'provider'>): string {
  const cls = (c.predictedClass || 'UNKNOWN').toUpperCase();
  const src = (c.sourceType || 'UNKNOWN').toUpperCase();
  const prov = (c.provider || 'unknown').toLowerCase();
  return `${c.brandId}|${cls}|${src}|${prov}`;
}

/**
 * Largest-remainder proportional allocation respecting per-bucket capacity limits.
 */
function allocateProportionally(
  keys: string[],
  capacities: Map<string, number>,
  totalToAllocate: number,
): Map<string, number> {
  const result = new Map<string, number>();
  for (const k of keys) result.set(k, 0);
  if (totalToAllocate <= 0 || keys.length === 0) return result;

  let remaining = totalToAllocate;
  const active = keys.filter((k) => (capacities.get(k) ?? 0) > 0);

  while (remaining > 0 && active.length > 0) {
    let totalCap = 0;
    for (const k of active) {
      totalCap += (capacities.get(k) ?? 0) - (result.get(k) ?? 0);
    }
    if (totalCap <= 0) break;

    const quotas: Array<{ key: string; floor: number; remainder: number; capLeft: number }> = [];
    let allocatedThisRound = 0;

    for (const k of active) {
      const capLeft = (capacities.get(k) ?? 0) - (result.get(k) ?? 0);
      if (capLeft <= 0) continue;
      const exact = (remaining * capLeft) / totalCap;
      const fl = Math.min(capLeft, Math.floor(exact));
      quotas.push({ key: k, floor: fl, remainder: exact - fl, capLeft });
      result.set(k, (result.get(k) ?? 0) + fl);
      allocatedThisRound += fl;
    }

    remaining -= allocatedThisRound;

    if (remaining > 0) {
      quotas.sort((a, b) => {
        if (b.remainder !== a.remainder) return b.remainder - a.remainder;
        return a.key.localeCompare(b.key);
      });
      let gaveAny = false;
      for (const q of quotas) {
        if (remaining <= 0) break;
        const current = result.get(q.key) ?? 0;
        const cap = capacities.get(q.key) ?? 0;
        if (current < cap) {
          result.set(q.key, current + 1);
          remaining -= 1;
          gaveAny = true;
        }
      }
      if (!gaveAny) break;
    }

    // Remove saturated keys
    for (let i = active.length - 1; i >= 0; i -= 1) {
      const k = active[i]!;
      if ((result.get(k) ?? 0) >= (capacities.get(k) ?? 0)) {
        active.splice(i, 1);
      }
    }
  }

  return result;
}

/**
 * Unbiased, reproducible stratified sampling across the COMPLETE eligible dataset
 * for Gold Set evaluation.
 *
 * - Never applies a recency cutoff (`take: targetCount * 3`)
 * - Never sorts by lowest model confidence
 * - Applies optional per-class floor quotas (`minPerClass`) to ensure minority classes
 *   like `MIXED` have statistical support, while sampling uniformly at random within
 *   every `brandId x predictedClass x sourceType x provider` stratum via seeded shuffle.
 */
export function sampleForGoldEvaluation<T extends SamplingCandidate>(
  candidates: readonly T[],
  options: GoldEvaluationOptions,
): {
  selected: Array<SampledItem<T>>;
  samplingPlan: GoldEvaluationSamplingPlan;
} {
  const targetCount = Math.max(0, Math.floor(options.targetCount));
  const minPerClass = Math.max(0, Math.floor(options.minPerClass ?? 25));
  const seed = options.seed ?? 42;
  const rng = createSeededRng(seed);

  // Deduplicate and sort by id so output is strictly invariant to DB query ordering
  const uniqueMap = new Map<string, T>();
  for (const c of candidates) {
    if (!uniqueMap.has(c.id)) uniqueMap.set(c.id, c);
  }
  const canonical = Array.from(uniqueMap.values()).sort((a, b) => a.id.localeCompare(b.id));

  const eligiblePopulationCount = canonical.length;
  const effectiveTarget = Math.min(targetCount, eligiblePopulationCount);

  const strata = new Map<string, T[]>();
  const classToStrata = new Map<string, string[]>();
  const classCounts = new Map<string, number>();

  for (const item of canonical) {
    const cls = (item.predictedClass || 'UNKNOWN').toUpperCase();
    const key = buildStratumKey(item);
    let bucket = strata.get(key);
    if (!bucket) {
      bucket = [];
      strata.set(key, bucket);
      const list = classToStrata.get(cls) ?? [];
      list.push(key);
      classToStrata.set(cls, list);
    }
    bucket.push(item);
    classCounts.set(cls, (classCounts.get(cls) ?? 0) + 1);
  }

  const sortedStratumKeys = Array.from(strata.keys()).sort();
  const sortedClasses = Array.from(classCounts.keys()).sort();
  for (const cls of sortedClasses) {
    classToStrata.get(cls)!.sort();
  }

  // Uniform seeded shuffle inside every stratum (completely independent of confidence or recency)
  const shuffledStrata = new Map<string, T[]>();
  for (const key of sortedStratumKeys) {
    shuffledStrata.set(key, seededShuffle(strata.get(key)!, rng));
  }

  // Step 1: Allocate class budgets with floor quotas (oversampling minority classes when requested)
  const classBudgets = new Map<string, number>();
  for (const cls of sortedClasses) classBudgets.set(cls, 0);

  if (effectiveTarget > 0 && sortedClasses.length > 0) {
    if (minPerClass > 0) {
      let totalDesiredFloor = 0;
      const desiredFloors = new Map<string, number>();
      for (const cls of sortedClasses) {
        const f = Math.min(classCounts.get(cls) ?? 0, minPerClass);
        desiredFloors.set(cls, f);
        totalDesiredFloor += f;
      }

      if (totalDesiredFloor <= effectiveTarget) {
        for (const cls of sortedClasses) {
          classBudgets.set(cls, desiredFloors.get(cls)!);
        }
        const remaining = effectiveTarget - totalDesiredFloor;
        if (remaining > 0) {
          const remainingCaps = new Map<string, number>();
          for (const cls of sortedClasses) {
            remainingCaps.set(cls, (classCounts.get(cls) ?? 0) - (classBudgets.get(cls) ?? 0));
          }
          const extra = allocateProportionally(sortedClasses, remainingCaps, remaining);
          for (const cls of sortedClasses) {
            classBudgets.set(cls, (classBudgets.get(cls) ?? 0) + (extra.get(cls) ?? 0));
          }
        }
      } else {
        // Target is smaller than sum of floors: distribute as evenly as possible across classes
        let rem = effectiveTarget;
        const active = [...sortedClasses];
        while (rem > 0 && active.length > 0) {
          const share = Math.max(1, Math.floor(rem / active.length));
          let progressed = false;
          for (let i = 0; i < active.length && rem > 0; i += 1) {
            const cls = active[i]!;
            const capLeft = (classCounts.get(cls) ?? 0) - (classBudgets.get(cls) ?? 0);
            if (capLeft <= 0) continue;
            const take = Math.min(capLeft, share, rem);
            classBudgets.set(cls, (classBudgets.get(cls) ?? 0) + take);
            rem -= take;
            progressed = true;
          }
          for (let i = active.length - 1; i >= 0; i -= 1) {
            const cls = active[i]!;
            if ((classBudgets.get(cls) ?? 0) >= (classCounts.get(cls) ?? 0)) {
              active.splice(i, 1);
            }
          }
          if (!progressed) break;
        }
      }
    } else {
      // Pure proportional allocation across classes
      const alloc = allocateProportionally(sortedClasses, classCounts, effectiveTarget);
      for (const cls of sortedClasses) {
        classBudgets.set(cls, alloc.get(cls) ?? 0);
      }
    }
  }

  // Step 2: Within each class, allocate proportionally across (brandId x sourceType x provider) strata
  const stratumAllocations = new Map<string, number>();
  for (const key of sortedStratumKeys) stratumAllocations.set(key, 0);

  for (const cls of sortedClasses) {
    const budget = classBudgets.get(cls) ?? 0;
    const keysInClass = classToStrata.get(cls) ?? [];
    if (budget <= 0 || keysInClass.length === 0) continue;

    // Give each stratum in the class a 1-item floor when budget allows, then proportional remainder
    const remainingCaps = new Map<string, number>();
    let rem = budget;
    if (budget >= keysInClass.length) {
      for (const k of keysInClass) {
        stratumAllocations.set(k, 1);
        rem -= 1;
        remainingCaps.set(k, (strata.get(k)?.length ?? 0) - 1);
      }
    } else {
      for (const k of keysInClass) {
        remainingCaps.set(k, strata.get(k)?.length ?? 0);
      }
    }

    if (rem > 0) {
      const extra = allocateProportionally(keysInClass, remainingCaps, rem);
      for (const k of keysInClass) {
        stratumAllocations.set(k, (stratumAllocations.get(k) ?? 0) + (extra.get(k) ?? 0));
      }
    }
  }

  // Step 3: Draw samples from each shuffled stratum
  const selected: Array<SampledItem<T>> = [];
  const stratumCounts: Record<string, StratumCountEntry> = {};
  const brandCounts: Record<string, number> = {};
  const sourceTypeCounts: Record<string, number> = {};
  const providerCounts: Record<string, number> = {};
  const sampledClassCounts = new Map<string, number>();

  for (const key of sortedStratumKeys) {
    const bucket = shuffledStrata.get(key)!;
    const takeCount = Math.min(bucket.length, stratumAllocations.get(key) ?? 0);
    const exemplar = bucket[0]!;

    stratumCounts[key] = {
      population: bucket.length,
      sampled: takeCount,
      brandId: exemplar.brandId,
      predictedClass: (exemplar.predictedClass || 'UNKNOWN').toUpperCase(),
      sourceType: (exemplar.sourceType || 'UNKNOWN').toUpperCase(),
      provider: (exemplar.provider || 'unknown').toLowerCase(),
    };

    for (let i = 0; i < takeCount; i += 1) {
      const item = bucket[i]!;
      selected.push({ item, stratumKey: key });
      brandCounts[item.brandId] = (brandCounts[item.brandId] ?? 0) + 1;
      const src = (item.sourceType || 'UNKNOWN').toUpperCase();
      sourceTypeCounts[src] = (sourceTypeCounts[src] ?? 0) + 1;
      const prov = (item.provider || 'unknown').toLowerCase();
      providerCounts[prov] = (providerCounts[prov] ?? 0) + 1;
      const cls = (item.predictedClass || 'UNKNOWN').toUpperCase();
      sampledClassCounts.set(cls, (sampledClassCounts.get(cls) ?? 0) + 1);
    }
  }

  // Final deterministic shuffle of presentation order so reviewers do not see items grouped by class
  const presentationOrder = seededShuffle(selected, rng);

  const classQuotas: Record<string, ClassQuotaEntry> = {};
  const notes: string[] = [
    'Sampled across the complete eligible mention population without recency cutoff or confidence sorting.',
  ];
  for (const cls of sortedClasses) {
    const pop = classCounts.get(cls) ?? 0;
    const samp = sampledClassCounts.get(cls) ?? 0;
    const popShare = eligiblePopulationCount > 0 ? pop / eligiblePopulationCount : 0;
    const sampShare = presentationOrder.length > 0 ? samp / presentationOrder.length : 0;
    const oversampled = sampShare > popShare + 0.02;
    classQuotas[cls] = {
      population: pop,
      sampled: samp,
      populationShare: round4(popShare),
      sampledShare: round4(sampShare),
      oversampled,
    };
    if (oversampled) {
      notes.push(
        `Minority class ${cls} oversampled via floor quota (${samp}/${presentationOrder.length} = ${(sampShare * 100).toFixed(1)}% vs population ${(popShare * 100).toFixed(1)}%).`,
      );
    }
  }

  return {
    selected: presentationOrder,
    samplingPlan: {
      purpose: 'GOLD_EVALUATION',
      strategy: 'STRATIFIED_PROPORTIONAL_WITH_CLASS_FLOORS',
      seed,
      targetCount,
      actualCount: presentationOrder.length,
      eligiblePopulationCount,
      minPerClassRequested: minPerClass,
      classQuotas,
      stratumCounts,
      brandCounts,
      sourceTypeCounts,
      providerCounts,
      notes,
    },
  };
}

/**
 * Uncertainty-prioritized sampler explicitly labeled `ACTIVE_LEARNING`.
 *
 * Intended ONLY for selecting hard examples to expand training datasets.
 * MUST NEVER be used as an unbiased evaluation split or model promotion gate.
 */
export function sampleForActiveLearning<T extends SamplingCandidate>(
  candidates: readonly T[],
  options: ActiveLearningOptions,
): {
  selected: Array<SampledItem<T>>;
  samplingPlan: ActiveLearningSamplingPlan;
} {
  const targetCount = Math.max(0, Math.floor(options.targetCount));
  const brandCapRatio = Math.min(1, Math.max(0.05, options.brandCapRatio ?? 0.35));
  const seed = options.seed ?? 42;

  const uniqueMap = new Map<string, T>();
  for (const c of candidates) {
    if (!uniqueMap.has(c.id)) uniqueMap.set(c.id, c);
  }
  const canonical = Array.from(uniqueMap.values());
  const eligiblePopulationCount = canonical.length;
  const effectiveTarget = Math.min(targetCount, eligiblePopulationCount);
  const brandCap = Math.max(5, Math.ceil(targetCount * brandCapRatio));

  // Sort by lowest model confidence first, breaking ties deterministically by id
  const sortedByUncertainty = [...canonical].sort((a, b) => {
    const ca = Number.isFinite(a.confidence) ? a.confidence : 0.5;
    const cb = Number.isFinite(b.confidence) ? b.confidence : 0.5;
    if (ca !== cb) return ca - cb;
    return a.id.localeCompare(b.id);
  });

  const chosen: T[] = [];
  const deferred: T[] = [];
  const brandUsed = new Map<string, number>();

  for (const item of sortedByUncertainty) {
    if (chosen.length >= effectiveTarget) break;
    const used = brandUsed.get(item.brandId) ?? 0;
    if (used >= brandCap) {
      deferred.push(item);
      continue;
    }
    brandUsed.set(item.brandId, used + 1);
    chosen.push(item);
  }

  // If brand caps left unfilled slots and deferred items exist, backfill in uncertainty order
  for (const item of deferred) {
    if (chosen.length >= effectiveTarget) break;
    brandUsed.set(item.brandId, (brandUsed.get(item.brandId) ?? 0) + 1);
    chosen.push(item);
  }

  const populationStrata = new Map<string, { count: number; exemplar: T }>();
  for (const c of canonical) {
    const k = buildStratumKey(c);
    const existing = populationStrata.get(k);
    if (existing) {
      existing.count += 1;
    } else {
      populationStrata.set(k, { count: 1, exemplar: c });
    }
  }

  const sampledStrata = new Map<string, number>();
  const brandCounts: Record<string, number> = {};
  const sourceTypeCounts: Record<string, number> = {};
  const providerCounts: Record<string, number> = {};

  const selected: Array<SampledItem<T>> = chosen.map((item) => {
    const key = buildStratumKey(item);
    sampledStrata.set(key, (sampledStrata.get(key) ?? 0) + 1);
    brandCounts[item.brandId] = (brandCounts[item.brandId] ?? 0) + 1;
    const src = (item.sourceType || 'UNKNOWN').toUpperCase();
    sourceTypeCounts[src] = (sourceTypeCounts[src] ?? 0) + 1;
    const prov = (item.provider || 'unknown').toLowerCase();
    providerCounts[prov] = (providerCounts[prov] ?? 0) + 1;
    return { item, stratumKey: key };
  });

  const stratumCounts: Record<string, StratumCountEntry> = {};
  for (const key of Array.from(populationStrata.keys()).sort()) {
    const info = populationStrata.get(key)!;
    stratumCounts[key] = {
      population: info.count,
      sampled: sampledStrata.get(key) ?? 0,
      brandId: info.exemplar.brandId,
      predictedClass: (info.exemplar.predictedClass || 'UNKNOWN').toUpperCase(),
      sourceType: (info.exemplar.sourceType || 'UNKNOWN').toUpperCase(),
      provider: (info.exemplar.provider || 'unknown').toLowerCase(),
    };
  }

  const meanPopConf =
    eligiblePopulationCount > 0
      ? canonical.reduce((acc, c) => acc + (Number.isFinite(c.confidence) ? c.confidence : 0.5), 0) /
        eligiblePopulationCount
      : 0;
  const meanSampConf =
    chosen.length > 0
      ? chosen.reduce((acc, c) => acc + (Number.isFinite(c.confidence) ? c.confidence : 0.5), 0) /
        chosen.length
      : 0;

  return {
    selected,
    samplingPlan: {
      purpose: 'ACTIVE_LEARNING',
      strategy: 'UNCERTAINTY_PRIORITIZED_WITH_BRAND_CAP',
      seed,
      targetCount,
      actualCount: selected.length,
      eligiblePopulationCount,
      brandCapRatio,
      brandCap,
      meanSampledConfidence: round4(meanSampConf),
      meanPopulationConfidence: round4(meanPopConf),
      stratumCounts,
      brandCounts,
      sourceTypeCounts,
      providerCounts,
      notes: [
        'ACTIVE_LEARNING sample prioritizes lowest-confidence predictions across the complete eligible dataset.',
        'Intentionally uncertainty-biased for training data collection; MUST NOT be used for unbiased evaluation or model promotion gating.',
      ],
    },
  };
}
