import { describe, expect, it } from 'vitest';
import {
  cohensKappa,
  computeGoldSetAgreement,
  krippendorffsAlpha,
} from '../src/modules/annotations/agreement.js';
import {
  sampleForActiveLearning,
  sampleForGoldEvaluation,
  type SamplingCandidate,
} from '../src/modules/annotations/sampling.js';

function buildDataset(): SamplingCandidate[] {
  const items: SamplingCandidate[] = [];
  const brands = ['brand-a', 'brand-b', 'brand-c'];
  const providers = ['gemini', 'openrouter'];
  const sources = ['AI_RESPONSE', 'SEARCH_RESULT'];

  // 180 POSITIVE, 90 NEUTRAL, 60 NEGATIVE, 30 MIXED = 360 items with varied confidence
  const distribution: Array<{ cls: string; count: number }> = [
    { cls: 'POSITIVE', count: 180 },
    { cls: 'NEUTRAL', count: 90 },
    { cls: 'NEGATIVE', count: 60 },
    { cls: 'MIXED', count: 30 },
  ];

  let idx = 0;
  for (const { cls, count } of distribution) {
    for (let i = 0; i < count; i += 1) {
      idx += 1;
      items.push({
        id: `m-${String(idx).padStart(4, '0')}`,
        brandId: brands[i % brands.length]!,
        predictedClass: cls,
        // Spread confidence uniformly across [0.40, 0.99]
        confidence: Number((0.4 + ((i * 7) % 60) / 100).toFixed(2)),
        sourceType: sources[i % sources.length]!,
        provider: providers[i % providers.length]!,
      });
    }
  }
  return items;
}

describe('Gold Set Stratified Sampling vs Active Learning Sampling', () => {
  it('samples uniformly across the complete dataset with minority-class floor quotas and seed reproducibility', () => {
    const dataset = buildDataset();
    const res1 = sampleForGoldEvaluation(dataset, { targetCount: 100, minPerClass: 20, seed: 42 });
    const res2 = sampleForGoldEvaluation([...dataset].reverse(), {
      targetCount: 100,
      minPerClass: 20,
      seed: 42,
    });

    // Strict reproducibility regardless of input DB ordering
    expect(res1.selected.map((s) => s.item.id)).toEqual(res2.selected.map((s) => s.item.id));
    expect(res1.selected).toHaveLength(100);
    expect(res1.samplingPlan.purpose).toBe('GOLD_EVALUATION');
    expect(res1.samplingPlan.eligiblePopulationCount).toBe(360);

    // Minority class MIXED (30 / 360 = 8.3%) gets at least minPerClass=20 floor quota & is flagged oversampled
    expect(res1.samplingPlan.classQuotas.MIXED?.sampled).toBeGreaterThanOrEqual(20);
    expect(res1.samplingPlan.classQuotas.MIXED?.oversampled).toBe(true);

    // Must cover both providers, both sourceTypes, and all 3 brands
    expect(Object.keys(res1.samplingPlan.providerCounts).sort()).toEqual(['gemini', 'openrouter']);
    expect(Object.keys(res1.samplingPlan.sourceTypeCounts).sort()).toEqual([
      'AI_RESPONSE',
      'SEARCH_RESULT',
    ]);
    expect(Object.keys(res1.samplingPlan.brandCounts).sort()).toEqual([
      'brand-a',
      'brand-b',
      'brand-c',
    ]);

    // Must NOT sort by lowest confidence (mean sampled confidence should stay near population mean ~0.69)
    const popMeanConf =
      dataset.reduce((acc, c) => acc + c.confidence, 0) / dataset.length;
    const goldMeanConf =
      res1.selected.reduce((acc, s) => acc + s.item.confidence, 0) / res1.selected.length;
    expect(Math.abs(goldMeanConf - popMeanConf)).toBeLessThan(0.06);
  });

  it('keeps Active Learning explicitly separate and uncertainty-prioritized with brand caps', () => {
    const dataset = buildDataset();
    const al = sampleForActiveLearning(dataset, { targetCount: 60, brandCapRatio: 0.4, seed: 42 });

    expect(al.samplingPlan.purpose).toBe('ACTIVE_LEARNING');
    expect(al.selected).toHaveLength(60);

    // Mean confidence of Active Learning sample MUST be substantially lower than population mean
    expect(al.samplingPlan.meanSampledConfidence).toBeLessThan(
      al.samplingPlan.meanPopulationConfidence - 0.15,
    );

    // Respects brand cap (ceil(60 * 0.4) = 24)
    for (const cnt of Object.values(al.samplingPlan.brandCounts)) {
      expect(cnt).toBeLessThanOrEqual(24);
    }
  });
});

describe("Cohen's Kappa, Krippendorff's Alpha & Low-Agreement Warnings", () => {
  it("computes exact Cohen's kappa, per-class F1, and warns on small sample or low agreement", () => {
    // Perfect agreement across 32 balanced items -> kappa = 1, no warning
    const perfectPairs: Array<[string, string]> = [
      ...Array.from({ length: 8 }, (): [string, string] => ['POSITIVE', 'POSITIVE']),
      ...Array.from({ length: 8 }, (): [string, string] => ['NEGATIVE', 'NEGATIVE']),
      ...Array.from({ length: 8 }, (): [string, string] => ['NEUTRAL', 'NEUTRAL']),
      ...Array.from({ length: 8 }, (): [string, string] => ['MIXED', 'MIXED']),
    ];
    const perfect = cohensKappa(perfectPairs, ['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED']);
    expect(perfect.n).toBe(32);
    expect(perfect.observedAgreement).toBe(1);
    expect(perfect.kappa).toBe(1);
    expect(perfect.lowAgreementWarning).toBe(false);
    expect(perfect.perClass.MIXED?.f1).toBe(1);

    // Small sample (< 30) triggers lowAgreementWarning even when agreement is perfect
    const small = cohensKappa([
      ['POSITIVE', 'POSITIVE'],
      ['NEGATIVE', 'NEGATIVE'],
    ]);
    expect(small.kappa).toBe(1);
    expect(small.lowAgreementWarning).toBe(true);
    expect(small.warning).toMatch(/Small double-reviewed sample size/);

    // Poor agreement across 32 items -> kappa < 0.6 -> warning triggered
    const noisyPairs: Array<[string, string]> = Array.from({ length: 32 }, (_, i) =>
      i % 2 === 0 ? ['POSITIVE', 'NEGATIVE'] : ['POSITIVE', 'POSITIVE'],
    );
    const noisy = cohensKappa(noisyPairs, ['POSITIVE', 'NEGATIVE']);
    expect(noisy.kappa).not.toBeNull();
    expect(noisy.kappa!).toBeLessThan(0.6);
    expect(noisy.lowAgreementWarning).toBe(true);
    expect(noisy.warning).toMatch(/Low inter-annotator agreement/);
  });

  it("computes nominal Krippendorff's alpha for 3 reviewers with missing ratings", () => {
    // 30 units rated by 3 reviewers with missing entries (null), complete agreement -> alpha = 1
    const labels = ['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED'];
    const matrix: Array<Array<string | null>> = Array.from({ length: 30 }, (_, i) => {
      const lbl = labels[i % labels.length]!;
      return i % 3 === 0 ? [lbl, lbl, null] : i % 3 === 1 ? [null, lbl, lbl] : [lbl, null, lbl];
    });
    const res = krippendorffsAlpha(matrix, labels);
    expect(res.pairableUnits).toBe(30);
    expect(res.alpha).toBe(1);
    expect(res.observedDisagreement).toBe(0);
    expect(res.lowAgreementWarning).toBe(false);

    // Introduce heavy disagreement across reviewers -> alpha drops well below 0.6
    const badMatrix: Array<Array<string | null>> = Array.from({ length: 30 }, (_, i) => [
      labels[i % 4]!,
      labels[(i + 1) % 4]!,
      i % 2 === 0 ? labels[(i + 2) % 4]! : null,
    ]);
    const bad = krippendorffsAlpha(badMatrix, labels);
    expect(bad.alpha!).toBeLessThan(0.6);
    expect(bad.lowAgreementWarning).toBe(true);
  });

  it('respects append-only supersedesId revisions in computeGoldSetAgreement', () => {
    // Reviewer r2 revised their initial NEGATIVE label to POSITIVE via supersedesId
    const tasks = Array.from({ length: 32 }, (_, i) => {
      const lbl = i % 2 === 0 ? 'POSITIVE' : 'NEGATIVE';
      const oldId = `old-${i}`;
      return {
        id: `t-${i}`,
        labels: [
          { id: `l1-${i}`, reviewerId: 'r1', label: lbl, reviewRound: 1, createdAt: '2026-12-01T00:00:00Z' },
          { id: oldId, reviewerId: 'r2', label: 'MIXED', reviewRound: 2, createdAt: '2026-12-01T01:00:00Z' },
          {
            id: `l2-rev-${i}`,
            reviewerId: 'r2',
            label: lbl,
            reviewRound: 2,
            supersedesId: oldId,
            createdAt: '2026-12-01T02:00:00Z',
          },
        ],
      };
    });

    const summary = computeGoldSetAgreement(tasks, ['POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED']);
    expect(summary.doubleReviewedCount).toBe(32);
    expect(summary.agreementRate).toBe(1);
    expect(summary.cohensKappa).toBe(1);
    expect(summary.lowAgreementWarning).toBe(false);
  });
});
