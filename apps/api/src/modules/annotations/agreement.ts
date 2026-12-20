/**
 * Pure, deterministic inter-annotator agreement metrics for Gold Set validation.
 *
 * Implements:
 * - Cohen's kappa (pairwise nominal agreement, 2 raters)
 * - Nominal Krippendorff's alpha (2+ raters, supports missing ratings)
 * - Gold Set agreement summary with low-agreement & small-sample warnings
 */

export interface PerClassAgreementMetrics {
  both: number;
  raterAOnly: number;
  raterBOnly: number;
  supportA: number;
  supportB: number;
  /** Jaccard agreement for this class: both / (both + raterAOnly + raterBOnly) */
  agreementRate: number;
  /** Dice / specific-agreement F1: 2 * both / (supportA + supportB) */
  f1: number;
}

export interface CohensKappaResult {
  n: number;
  observedAgreement: number;
  expectedAgreement: number;
  kappa: number | null;
  categories: string[];
  perClass: Record<string, PerClassAgreementMetrics>;
  lowAgreementWarning: boolean;
  warnings: string[];
  warning: string | null;
}

export interface KrippendorffsAlphaResult {
  alpha: number | null;
  observedDisagreement: number;
  expectedDisagreement: number;
  pairableUnits: number;
  totalUnits: number;
  totalPairableValues: number;
  categories: string[];
  lowAgreementWarning: boolean;
  warnings: string[];
  warning: string | null;
}

export interface AnnotationLabelInput {
  id?: string;
  reviewerId: string;
  label: string;
  reviewRound?: number;
  supersedesId?: string | null;
  createdAt?: Date | string;
}

export interface TaskWithLabelsInput {
  id?: string;
  labels: AnnotationLabelInput[];
}

export interface GoldSetAgreementSummary {
  method: 'cohens_kappa' | 'krippendorffs_alpha';
  cohensKappa: number | null;
  krippendorffsAlpha: number | null;
  doubleReviewedCount: number;
  singleReviewedCount: number;
  unreviewedCount: number;
  totalTasks: number;
  distinctReviewers: number;
  agreementRate: number;
  perClassAgreement: Record<string, PerClassAgreementMetrics>;
  lowAgreementWarning: boolean;
  guidance: string;
  kappaDetails: CohensKappaResult;
  alphaDetails: KrippendorffsAlphaResult;
}

const MIN_RELIABLE_DOUBLE_REVIEWED = 30;
const MIN_ACCEPTABLE_AGREEMENT = 0.6;

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function collectCategories(observed: Iterable<string>, explicit?: string[]): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];
  if (explicit) {
    for (const c of explicit) {
      if (!seen.has(c)) {
        seen.add(c);
        ordered.push(c);
      }
    }
  }
  const extra: string[] = [];
  for (const val of observed) {
    if (!seen.has(val)) {
      seen.add(val);
      extra.push(val);
    }
  }
  extra.sort();
  return [...ordered, ...extra];
}

/**
 * Computes Cohen's kappa for paired nominal annotations from two raters.
 */
export function cohensKappa(
  pairs: Array<[string, string]>,
  categories?: string[],
): CohensKappaResult {
  const n = pairs.length;
  const observedSet = new Set<string>();
  for (const [a, b] of pairs) {
    observedSet.add(a);
    observedSet.add(b);
  }
  const cats = collectCategories(observedSet, categories);

  if (n === 0) {
    const emptyPerClass: Record<string, PerClassAgreementMetrics> = {};
    for (const c of cats) {
      emptyPerClass[c] = {
        both: 0,
        raterAOnly: 0,
        raterBOnly: 0,
        supportA: 0,
        supportB: 0,
        agreementRate: 0,
        f1: 0,
      };
    }
    const warnings = ['No double-reviewed pairs available to compute Cohen\'s kappa (n = 0 < 30).'];
    return {
      n: 0,
      observedAgreement: 0,
      expectedAgreement: 0,
      kappa: null,
      categories: cats,
      perClass: emptyPerClass,
      lowAgreementWarning: true,
      warnings,
      warning: warnings.join(' '),
    };
  }

  const countA = new Map<string, number>();
  const countB = new Map<string, number>();
  const bothCount = new Map<string, number>();

  for (const c of cats) {
    countA.set(c, 0);
    countB.set(c, 0);
    bothCount.set(c, 0);
  }

  let exactMatches = 0;
  for (const [a, b] of pairs) {
    countA.set(a, (countA.get(a) ?? 0) + 1);
    countB.set(b, (countB.get(b) ?? 0) + 1);
    if (a === b) {
      exactMatches += 1;
      bothCount.set(a, (bothCount.get(a) ?? 0) + 1);
    }
  }

  const po = exactMatches / n;
  let pe = 0;
  for (const c of cats) {
    const pa = (countA.get(c) ?? 0) / n;
    const pb = (countB.get(c) ?? 0) / n;
    pe += pa * pb;
  }

  let kappa: number;
  if (Math.abs(1 - pe) <= 1e-12) {
    kappa = Math.abs(po - 1) <= 1e-12 ? 1 : 0;
  } else {
    kappa = (po - pe) / (1 - pe);
  }

  const perClass: Record<string, PerClassAgreementMetrics> = {};
  for (const c of cats) {
    const both = bothCount.get(c) ?? 0;
    const supportA = countA.get(c) ?? 0;
    const supportB = countB.get(c) ?? 0;
    const raterAOnly = supportA - both;
    const raterBOnly = supportB - both;
    const union = both + raterAOnly + raterBOnly;
    const denom = supportA + supportB;
    perClass[c] = {
      both,
      raterAOnly,
      raterBOnly,
      supportA,
      supportB,
      agreementRate: union > 0 ? round4(both / union) : 0,
      f1: denom > 0 ? round4((2 * both) / denom) : 0,
    };
  }

  const warnings: string[] = [];
  if (n < MIN_RELIABLE_DOUBLE_REVIEWED) {
    warnings.push(
      `Small double-reviewed sample size (n = ${n} < ${MIN_RELIABLE_DOUBLE_REVIEWED}); kappa estimate has high variance.`,
    );
  }
  if (kappa < MIN_ACCEPTABLE_AGREEMENT) {
    warnings.push(
      `Low inter-annotator agreement (kappa = ${round4(kappa)} < ${MIN_ACCEPTABLE_AGREEMENT}); review guidelines and adjudicate disagreements.`,
    );
  }

  return {
    n,
    observedAgreement: round4(po),
    expectedAgreement: round4(pe),
    kappa: round4(kappa),
    categories: cats,
    perClass,
    lowAgreementWarning: warnings.length > 0,
    warnings,
    warning: warnings.length > 0 ? warnings.join(' ') : null,
  };
}

/**
 * Computes nominal Krippendorff's alpha for 2+ reviewers with optional missing values.
 *
 * `matrix` is unit-major: each row represents one annotation unit/item, and each
 * column represents a reviewer's rating (or `null` when that reviewer did not rate the unit).
 */
export function krippendorffsAlpha(
  matrix: Array<Array<string | null>>,
  categories?: string[],
): KrippendorffsAlphaResult {
  const totalUnits = matrix.length;
  const observedSet = new Set<string>();
  const pairableRows: string[][] = [];

  for (const row of matrix) {
    const ratings: string[] = [];
    for (const cell of row) {
      if (cell !== null && cell !== undefined && cell !== '') {
        ratings.push(cell);
        observedSet.add(cell);
      }
    }
    if (ratings.length >= 2) {
      pairableRows.push(ratings);
    }
  }

  const cats = collectCategories(observedSet, categories);
  const pairableUnits = pairableRows.length;

  if (pairableUnits === 0) {
    const warnings = ['No pairable units with >= 2 reviewer ratings to compute Krippendorff\'s alpha.'];
    return {
      alpha: null,
      observedDisagreement: 0,
      expectedDisagreement: 0,
      pairableUnits: 0,
      totalUnits,
      totalPairableValues: 0,
      categories: cats,
      lowAgreementWarning: true,
      warnings,
      warning: warnings.join(' '),
    };
  }

  // n = total number of pairable ratings across units with m_u >= 2
  let totalPairableValues = 0;
  const categoryTotals = new Map<string, number>();
  for (const c of cats) {
    categoryTotals.set(c, 0);
  }

  let observedDisagreementSum = 0;

  for (const ratings of pairableRows) {
    const mu = ratings.length;
    totalPairableValues += mu;

    const unitCounts = new Map<string, number>();
    for (const r of ratings) {
      unitCounts.set(r, (unitCounts.get(r) ?? 0) + 1);
      categoryTotals.set(r, (categoryTotals.get(r) ?? 0) + 1);
    }

    // Nominal within-unit disagreement: (m_u^2 - sum_c n_uc^2) / (m_u - 1)
    let sumSq = 0;
    for (const cnt of unitCounts.values()) {
      sumSq += cnt * cnt;
    }
    observedDisagreementSum += (mu * mu - sumSq) / (mu - 1);
  }

  const doVal = observedDisagreementSum / totalPairableValues;

  let totalSumSq = 0;
  for (const cnt of categoryTotals.values()) {
    totalSumSq += cnt * cnt;
  }
  const deVal =
    totalPairableValues > 1
      ? (totalPairableValues * totalPairableValues - totalSumSq) /
        (totalPairableValues * (totalPairableValues - 1))
      : 0;

  let alpha: number;
  if (deVal <= 1e-12) {
    alpha = doVal <= 1e-12 ? 1 : 0;
  } else {
    alpha = 1 - doVal / deVal;
  }

  const warnings: string[] = [];
  if (pairableUnits < MIN_RELIABLE_DOUBLE_REVIEWED) {
    warnings.push(
      `Small double-reviewed sample size (pairable units = ${pairableUnits} < ${MIN_RELIABLE_DOUBLE_REVIEWED}); alpha estimate has high variance.`,
    );
  }
  if (alpha < MIN_ACCEPTABLE_AGREEMENT) {
    warnings.push(
      `Low inter-annotator agreement (alpha = ${round4(alpha)} < ${MIN_ACCEPTABLE_AGREEMENT}); clarify annotation rubric and adjudicate conflicts.`,
    );
  }

  return {
    alpha: round4(alpha),
    observedDisagreement: round4(doVal),
    expectedDisagreement: round4(deVal),
    pairableUnits,
    totalUnits,
    totalPairableValues,
    categories: cats,
    lowAgreementWarning: warnings.length > 0,
    warnings,
    warning: warnings.length > 0 ? warnings.join(' ') : null,
  };
}

/**
 * Extracts each reviewer's latest (non-superseded) label on a single task.
 */
export function getLatestLabelsByReviewer<T extends AnnotationLabelInput>(
  labels: T[],
): Map<string, T> {
  const supersededIds = new Set<string>();
  for (const lbl of labels) {
    if (lbl.supersedesId) {
      supersededIds.add(lbl.supersedesId);
    }
  }

  const active = labels.filter((l) => !l.id || !supersededIds.has(l.id));
  const sorted = [...active].sort((a, b) => {
    const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (ta !== tb) return ta - tb;
    return (a.reviewRound ?? 0) - (b.reviewRound ?? 0);
  });

  const byReviewer = new Map<string, T>();
  for (const lbl of sorted) {
    byReviewer.set(lbl.reviewerId, lbl);
  }
  return byReviewer;
}

/**
 * Computes full Gold Set inter-annotator agreement summary from tasks and their append-only labels.
 */
export function computeGoldSetAgreement(
  tasksWithLabels: TaskWithLabelsInput[],
  categories?: string[],
): GoldSetAgreementSummary {
  const allReviewersSet = new Set<string>();
  const taskReviewerMaps: Array<Map<string, AnnotationLabelInput>> = [];

  let doubleReviewedCount = 0;
  let singleReviewedCount = 0;
  let unreviewedCount = 0;
  let exactUnanimousDouble = 0;

  for (const task of tasksWithLabels) {
    const latestMap = getLatestLabelsByReviewer(task.labels ?? []);
    taskReviewerMaps.push(latestMap);
    for (const reviewerId of latestMap.keys()) {
      allReviewersSet.add(reviewerId);
    }
    if (latestMap.size >= 2) {
      doubleReviewedCount += 1;
      const distinctLabels = new Set(Array.from(latestMap.values()).map((l) => l.label));
      if (distinctLabels.size === 1) {
        exactUnanimousDouble += 1;
      }
    } else if (latestMap.size === 1) {
      singleReviewedCount += 1;
    } else {
      unreviewedCount += 1;
    }
  }

  const allReviewers = Array.from(allReviewersSet).sort();

  // Build unit-by-reviewer matrix for Krippendorff's alpha
  const matrix: Array<Array<string | null>> = taskReviewerMaps.map((latestMap) =>
    allReviewers.map((rId) => latestMap.get(rId)?.label ?? null),
  );

  // Build pairs for Cohen's kappa
  const pairs: Array<[string, string]> = [];
  if (allReviewers.length === 2) {
    const r1 = allReviewers[0]!;
    const r2 = allReviewers[1]!;
    for (const latestMap of taskReviewerMaps) {
      const a = latestMap.get(r1);
      const b = latestMap.get(r2);
      if (a && b) {
        pairs.push([a.label, b.label]);
      }
    }
  } else {
    for (const latestMap of taskReviewerMaps) {
      if (latestMap.size >= 2) {
        const ordered = Array.from(latestMap.values()).sort((a, b) => {
          const ra = a.reviewRound ?? Number.MAX_SAFE_INTEGER;
          const rb = b.reviewRound ?? Number.MAX_SAFE_INTEGER;
          if (ra !== rb) return ra - rb;
          return a.reviewerId.localeCompare(b.reviewerId);
        });
        pairs.push([ordered[0]!.label, ordered[1]!.label]);
      }
    }
  }

  const kappaDetails = cohensKappa(pairs, categories);
  const alphaDetails = krippendorffsAlpha(matrix, categories);
  const method: 'cohens_kappa' | 'krippendorffs_alpha' =
    allReviewers.length > 2 ? 'krippendorffs_alpha' : 'cohens_kappa';

  const primaryScore =
    method === 'krippendorffs_alpha' ? alphaDetails.alpha : kappaDetails.kappa;
  const agreementRate =
    doubleReviewedCount > 0 ? round4(exactUnanimousDouble / doubleReviewedCount) : 0;

  const lowAgreementWarning =
    doubleReviewedCount < MIN_RELIABLE_DOUBLE_REVIEWED ||
    primaryScore === null ||
    primaryScore < MIN_ACCEPTABLE_AGREEMENT;

  let guidance: string;
  if (doubleReviewedCount === 0) {
    guidance =
      'No double-reviewed items yet. Assign at least 30 items to a second independent blind reviewer before relying on Gold Set metrics.';
  } else if (doubleReviewedCount < MIN_RELIABLE_DOUBLE_REVIEWED) {
    const scoreStr = primaryScore !== null ? primaryScore.toFixed(2) : 'N/A';
    guidance =
      `Only ${doubleReviewedCount} double-reviewed items (target >= ${MIN_RELIABLE_DOUBLE_REVIEWED}). Current ${method === 'krippendorffs_alpha' ? "Krippendorff's alpha" : "Cohen's kappa"} is ${scoreStr}; expand blind double review for reliable agreement bounds.`;
  } else if (primaryScore === null || primaryScore < MIN_ACCEPTABLE_AGREEMENT) {
    guidance =
      `Inter-annotator agreement (${primaryScore !== null ? primaryScore.toFixed(2) : 'N/A'}) is below 0.60. Refine guidelines for ambiguous/MIXED aspect sentiment and adjudicate conflicts before freezing.`;
  } else if (primaryScore < 0.8) {
    guidance =
      `Moderate-to-substantial agreement (${primaryScore.toFixed(2)}). Adjudicate remaining disagreements and inspect per-class agreement on minority classes.`;
  } else {
    guidance = `Strong inter-annotator agreement (${primaryScore.toFixed(2)} across ${doubleReviewedCount} double-reviewed items). Ready for Gold Set freeze.`;
  }

  return {
    method,
    cohensKappa: kappaDetails.kappa,
    krippendorffsAlpha: alphaDetails.alpha,
    doubleReviewedCount,
    singleReviewedCount,
    unreviewedCount,
    totalTasks: tasksWithLabels.length,
    distinctReviewers: allReviewers.length,
    agreementRate,
    perClassAgreement: kappaDetails.perClass,
    lowAgreementWarning,
    guidance,
    kappaDetails,
    alphaDetails,
  };
}
