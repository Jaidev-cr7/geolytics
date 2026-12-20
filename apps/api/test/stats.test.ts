import { describe, expect, it } from 'vitest';
import {
  computeBenchmarkMetrics,
  computeVisibilityTrends,
  type BrandRef,
  type FeatureObservation,
} from '../src/modules/analytics/metrics.js';
import {
  aggregateMentionLevelSentiment,
  aggregatePromptMentionRates,
  benjaminiHochberg,
  bootstrapProportionCi,
  bootstrapShareOfVoiceCi,
  mulberry32,
  pairedPeriodComparison,
  wilson95,
  type PeriodPromptRate,
} from '../src/modules/analytics/stats.js';
import {
  computePromptGapRates,
  type OpportunityFeatureRecord,
} from '../src/modules/opportunities/router.js';

const BRANDS: BrandRef[] = [
  { id: 'b1', name: 'AcmeCloud', kind: 'PRIMARY' },
  { id: 'b2', name: 'RivalPM', kind: 'COMPETITOR' },
];

describe('Prompt-Level Averaging & Seeded Bootstrap CIs', () => {
  it('averages repetitions per (promptId, provider, servedModel) before macro-averaging', () => {
    const agg = aggregatePromptMentionRates([
      { promptId: 'p1', provider: 'gemini', servedModel: 'gemma-4-26b-a4b-it', mentioned: true, rank: 1, mentionCount: 2 },
      { promptId: 'p1', provider: 'gemini', servedModel: 'gemma-4-26b-a4b-it', mentioned: false, rank: null, mentionCount: 0 },
      { promptId: 'p1', provider: 'gemini', servedModel: 'gemma-4-26b-a4b-it', mentioned: true, rank: 2, mentionCount: 1 },
      { promptId: 'p2', provider: 'gemini', servedModel: 'gemma-4-26b-a4b-it', mentioned: false, rank: null, mentionCount: 0 },
      { promptId: 'p1', provider: 'openrouter', servedModel: 'llama-3.3', mentioned: true, rank: 1, mentionCount: 1 },
    ]);

    expect(agg).toHaveLength(3);
    const p1Gemini = agg.find((a) => a.promptId === 'p1' && a.provider === 'gemini')!;
    expect(p1Gemini.repCount).toBe(3);
    expect(p1Gemini.mentionRate).toBeCloseTo(2 / 3, 6);
    expect(p1Gemini.unconditionalProminence).toBeCloseTo((1 + 0 + 0.5) / 3, 6);
    expect(p1Gemini.conditionalProminence).toBeCloseTo((1 + 0.5) / 2, 6);
  });

  it('produces 100% deterministic seeded 2000-resample bootstrap CIs for Mention Rate and Share of Voice', () => {
    const r1 = mulberry32(42);
    const r2 = mulberry32(42);
    expect([r1(), r1(), r1()]).toEqual([r2(), r2(), r2()]);

    const promptRates = [1, 1, 0.5, 0.5, 1, 0, 0, 1, 0.5, 1, 0, 1, 1, 0.5, 0, 1, 1, 0, 0.5, 1];
    const ciA = bootstrapProportionCi(promptRates, { resamples: 2000, seed: 42 });
    const ciB = bootstrapProportionCi(promptRates, { resamples: 2000, seed: 42 });
    expect(ciA).toEqual(ciB);

    const mean = promptRates.reduce((a, b) => a + b, 0) / promptRates.length;
    expect(ciA.lower).toBeLessThan(mean);
    expect(ciA.upper).toBeGreaterThan(mean);
    expect(ciA.lower).toBeGreaterThanOrEqual(0);
    expect(ciA.upper).toBeLessThanOrEqual(1);

    const perPrompt = promptRates.map((b1Rate) => ({ b1: b1Rate, b2: 1 - b1Rate * 0.5 }));
    const sovCi1 = bootstrapShareOfVoiceCi(perPrompt, 'b1', { resamples: 2000, seed: 42 });
    const sovCi2 = bootstrapShareOfVoiceCi(perPrompt, 'b1', { resamples: 2000, seed: 42 });
    expect(sovCi1).toEqual(sovCi2);
    expect(sovCi1.lower).toBeLessThan(sovCi1.upper);

    // Wilson 95% remains valid for genuine single Bernoulli proportions
    const w = wilson95(0.5, 20);
    expect(w.lower).toBeGreaterThan(0.25);
    expect(w.upper).toBeLessThan(0.75);
  });
});

describe('Prominence Denominators & Missing Ranks (Audit Finding #3)', () => {
  it('macro-averages unconditionalProminence over prompts and NEVER defaults missing/invalid ranks to 1', () => {
    const obs: FeatureObservation[] = [
      // Prompt 1: 4 repetitions, b1 mentioned at rank 1 in all 4 -> prompt unconditional prom = 1.0
      { aiResponseId: 'r1', promptId: 'p1', provider: 'gemini', servedModel: 'gemma', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 1 } },
      { aiResponseId: 'r2', promptId: 'p1', provider: 'gemini', servedModel: 'gemma', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 1 } },
      { aiResponseId: 'r3', promptId: 'p1', provider: 'gemini', servedModel: 'gemma', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 1 } },
      { aiResponseId: 'r4', promptId: 'p1', provider: 'gemini', servedModel: 'gemma', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 1 } },
      // Prompt 2: 1 repetition, b1 NOT mentioned -> prompt unconditional prom = 0.0
      // Macro-average across 2 prompts MUST be (1.0 + 0.0) / 2 = 0.5 (NOT 4 / 5 = 0.8!)
      { aiResponseId: 'r5', promptId: 'p2', provider: 'gemini', servedModel: 'gemma', runDate: '2026-12-01', answerFormat: 'PROSE_EXPLANATION', mentionedBrandIds: ['b2'], brandRanks: {}, mentionCounts: { b2: 1 } },
      // Prompt 3: 1 repetition, b2 mentioned with MISSING rank and 0 rank -> NEVER defaulted to 1!
      { aiResponseId: 'r6', promptId: 'p3', provider: 'gemini', servedModel: 'gemma', runDate: '2026-12-01', answerFormat: 'PROSE_EXPLANATION', mentionedBrandIds: ['b2'], brandRanks: { b2: 0 }, mentionCounts: { b2: 1 } },
    ];

    const metrics = computeBenchmarkMetrics(obs, BRANDS, { minPrompts: 2, minReps: 1 });
    const b1 = metrics.find((m) => m.brandId === 'b1')!;
    const b2 = metrics.find((m) => m.brandId === 'b2')!;

    // b1: prompts p1(1.0), p2(0), p3(0) -> macro avg = 1/3 = 0.3333 (raw response denom would have been 4/6 = 0.6667!)
    expect(b1.unconditionalProminence).toBeCloseTo(1 / 3, 4);
    expect(b1.conditionalProminence).toBe(1);

    // b2: mentioned in p2 (missing rank) and p3 (rank=0) -> valid ranks = 0 -> prominence MUST be 0 (never defaulted to 1!)
    expect(b2.mentionRate).toBeCloseTo(2 / 3, 4);
    expect(b2.conditionalProminence).toBe(0);
    expect(b2.unconditionalProminence).toBe(0);
  });

  it('tracks requestedModels, routingMismatchCount, and bootstrap CIs on trends', () => {
    const obs: FeatureObservation[] = [
      { aiResponseId: 'r1', promptId: 'p1', provider: 'gemini', requestedModel: 'gemma-4-26b-a4b-it', servedModel: 'gemma-4-26b-a4b-it', modelRouting: 'MATCH', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b1'], brandRanks: { b1: 1 }, mentionCounts: { b1: 1 } },
      { aiResponseId: 'r2', promptId: 'p2', provider: 'gemini', requestedModel: 'gemma-4-26b-a4b-it', servedModel: 'gemma-4-26b-a4b-it', modelRouting: 'MISMATCH', runDate: '2026-12-01', answerFormat: 'RANKED_LIST', mentionedBrandIds: ['b2'], brandRanks: { b2: 1 }, mentionCounts: { b2: 1 } },
    ];

    const metrics = computeBenchmarkMetrics(obs, BRANDS, { minPrompts: 2, minReps: 1 });
    const b1 = metrics.find((m) => m.brandId === 'b1')!;
    expect(b1.provider).toBe('gemini');
    expect(b1.requestedModels).toEqual(['gemma-4-26b-a4b-it']);
    expect(b1.routingMismatchCount).toBe(1);
    expect(b1.shareOfVoiceCi.lower).toBeLessThanOrEqual(b1.shareOfVoice);
    expect(b1.shareOfVoiceCi.upper).toBeGreaterThanOrEqual(b1.shareOfVoice);

    const trends = computeVisibilityTrends(obs, BRANDS, { groupBy: 'brand', granularity: 'day', minPromptsPerBucket: 2 });
    expect(trends).toHaveLength(1);
    expect(trends[0]?.mentionRateCi).toBeDefined();
    expect(trends[0]?.mentionRateCi.lower).toBeLessThanOrEqual(trends[0]!.mentionRate);
    expect(trends[0]?.mentionRateCi.upper).toBeGreaterThanOrEqual(trends[0]!.mentionRate);
  });
});

describe('Paired Period Comparison & Benjamini-Hochberg', () => {
  const makePrompts = (count: number, rateFn: (i: number) => number, repCount = 3): PeriodPromptRate[] =>
    Array.from({ length: count }, (_, i) => ({
      promptId: `p-${String(i + 1).padStart(2, '0')}`,
      mentionRate: rateFn(i),
      repCount,
    }));

  it('classifies strong consistent gain over >= 20 paired prompts with >= 2 reps as SUPPORTED', () => {
    const periodA = makePrompts(25, (i) => (i % 5 === 0 ? 0.33 : 0.2), 3);
    const periodB = makePrompts(25, (i) => (i % 5 === 0 ? 0.67 : 0.7), 3);

    const cmp = pairedPeriodComparison(periodA, periodB, {
      minPrompts: 20,
      minReps: 2,
      minEffectSize: 0.05,
      resamples: 2000,
      seed: 42,
    });
    expect(cmp.status).toBe('SUPPORTED');
    expect(cmp.direction).toBe('IMPROVED');
    expect(cmp.pairedPromptCount).toBe(25);
    expect(cmp.ci.lower).toBeGreaterThan(0);
    expect(cmp.delta).toBeGreaterThanOrEqual(0.05);
    expect(cmp.pValue).toBeLessThan(0.05);
  });

  it('classifies noisy or sub-threshold delta with sufficient prompts as INCONCLUSIVE', () => {
    // Alternating +0.1 and -0.08 across 24 prompts -> mean delta = +0.01 (< 0.05 and CI crosses 0)
    const periodA = makePrompts(24, () => 0.5, 3);
    const periodB = makePrompts(24, (i) => (i % 2 === 0 ? 0.6 : 0.42), 3);

    const cmp = pairedPeriodComparison(periodA, periodB, {
      minPrompts: 20,
      minReps: 2,
      minEffectSize: 0.05,
      resamples: 2000,
      seed: 42,
    });
    expect(cmp.status).toBe('INCONCLUSIVE');
    expect(cmp.insufficiencyReasons).toHaveLength(0);
  });

  it('classifies < minPrompts or < minReps as INSUFFICIENT_EVIDENCE even with large delta', () => {
    const tooFewPrompts = pairedPeriodComparison(
      makePrompts(10, () => 0.0, 3),
      makePrompts(10, () => 1.0, 3),
      { minPrompts: 20, minReps: 2 },
    );
    expect(tooFewPrompts.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(tooFewPrompts.insufficiencyReasons.length).toBeGreaterThan(0);

    const tooFewReps = pairedPeriodComparison(
      makePrompts(25, () => 0.0, 1),
      makePrompts(25, () => 1.0, 3),
      { minPrompts: 20, minReps: 2 },
    );
    expect(tooFewReps.status).toBe('INSUFFICIENT_EVIDENCE');
    expect(tooFewReps.minRepsPeriodA).toBe(1);
  });

  it('computes Benjamini-Hochberg adjusted q-values and significance flags accurately', () => {
    const bh = benjaminiHochberg([0.001, 0.04, 0.03, 0.5], 0.05);
    expect(bh).toHaveLength(4);
    // Sorted p: [0.001 (r=1), 0.03 (r=2), 0.04 (r=3), 0.5 (r=4)]
    // Raw m*p/r: [0.004, 0.06, 0.053333, 0.5] -> monotone min from right: [0.004, 0.053333, 0.053333, 0.5]
    expect(bh[0]!.adjustedPValue).toBeCloseTo(0.004, 5);
    expect(bh[0]!.significant).toBe(true);
    expect(bh[2]!.adjustedPValue).toBeCloseTo(0.053333, 5);
    expect(bh[2]!.significant).toBe(false);
    expect(bh[1]!.adjustedPValue).toBeCloseTo(0.053333, 5);
    expect(bh[1]!.significant).toBe(false);
    expect(bh[3]!.adjustedPValue).toBeCloseTo(0.5, 5);
    expect(bh[3]!.significant).toBe(false);
  });
});

describe('Mention-Level Net Sentiment (Audit Finding #9) & Opportunity Prompt Averaging', () => {
  it('counts each multi-aspect BrandMention exactly ONCE in net sentiment', () => {
    // Mention m1 has 3 POSITIVE aspects (PRICING, FEATURES, SUPPORT) -> counts as 1 POSITIVE mention (NOT 3!)
    // Mention m2 has 1 NEGATIVE aspect (GENERAL) -> counts as 1 NEGATIVE mention
    // Mention m3 has tie 1 POSITIVE (conf 0.6) vs 1 NEGATIVE (conf 0.9) -> resolved by sumConfidence to NEGATIVE
    const result = aggregateMentionLevelSentiment([
      { brandMentionId: 'm1', brandId: 'b1', aspect: 'PRICING', label: 'POSITIVE', confidence: 0.9 },
      { brandMentionId: 'm1', brandId: 'b1', aspect: 'FEATURES', label: 'POSITIVE', confidence: 0.85 },
      { brandMentionId: 'm1', brandId: 'b1', aspect: 'SUPPORT', label: 'POSITIVE', confidence: 0.8 },
      { brandMentionId: 'm2', brandId: 'b1', aspect: 'GENERAL', label: 'NEGATIVE', confidence: 0.95 },
      { brandMentionId: 'm3', brandId: 'b1', aspect: 'PRICING', label: 'POSITIVE', confidence: 0.6 },
      { brandMentionId: 'm3', brandId: 'b1', aspect: 'RELIABILITY', label: 'NEGATIVE', confidence: 0.9 },
    ]);

    expect(result.overall.aggregationUnit).toBe('MENTION');
    expect(result.overall.total).toBe(3);
    expect(result.overall.positive).toBe(1);
    expect(result.overall.negative).toBe(2);
    // Net sentiment = (1 - 2) / 3 = -0.3333 (NOT aspect-level (4 - 2) / 6 = +0.3333!)
    expect(result.overall.netSentiment).toBeCloseTo(-1 / 3, 4);
    expect(result.byBrand.b1?.total).toBe(3);
  });

  it('averages repetitions per (provider, servedModel) slice on latest batch in computePromptGapRates', () => {
    const mk = (
      id: string,
      model: string,
      batchId: string,
      date: string,
      brands: string[],
    ): OpportunityFeatureRecord => ({
      promptId: 'p1',
      provider: 'gemini',
      servedModel: model,
      answerFormat: 'RANKED_LIST',
      runDate: new Date(`${date}T00:00:00Z`),
      createdAt: new Date(`${date}T01:00:00Z`),
      mentionedBrandIds: brands,
      runBatchId: batchId,
      aiResponse: { id, textPlain: 'sample', servedModel: model, provider: 'gemini' },
    });

    const agg = computePromptGapRates(
      [
        // Older batch on model-a (should be ignored because batch-2 is newer!)
        mk('r0', 'model-a', 'batch-1', '2026-12-01', ['b1']),
        // Latest batch-2 on model-a: 3 reps, competitor b2 in all 3, primary b1 in 0
        mk('r1', 'model-a', 'batch-2', '2026-12-05', ['b2']),
        mk('r2', 'model-a', 'batch-2', '2026-12-05', ['b2']),
        mk('r3', 'model-a', 'batch-2', '2026-12-05', ['b2']),
        // Latest batch-2 on model-b: 1 rep, neither mentioned -> slice rates: b1=0, b2=0
        mk('r4', 'model-b', 'batch-2', '2026-12-05', []),
      ],
      'b1',
      [{ id: 'b2', name: 'RivalPM' }],
    );

    expect(agg).not.toBeNull();
    // Macro average across 2 model slices: b2 = (1.0 + 0.0) / 2 = 0.5 (not 3/4 = 0.75!)
    expect(agg!.brandMentionRate).toBe(0);
    expect(agg!.maxCompetitorMentionRate).toBe(0.5);
    expect(agg!.modelsAgreeing).toBe(1);
    expect(agg!.totalModels).toBe(2);
  });
});
