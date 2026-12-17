/**
 * Transparent, explainable GEO Opportunity Scoring Engine (scoring_version = 1).
 *
 * Score = 100 * (w1*G + w2*C + w3*V + w4*K + w5*E) * Q
 * All components in [0, 1]. Output is explicitly a DERIVED_ESTIMATE.
 * Monitored prompt frequency E is benchmark coverage — NOT consumer search volume.
 */

export interface OpportunityScoreInputs {
  brandMentionRate: number;
  maxCompetitorMentionRate: number;
  competitorsAboveHalfCount: number;
  totalCompetitors: number;
  businessRelevance: number; // 1..5
  contentCoverageScore?: number | null; // optional [0,1], null => unknown (0.5)
  monitoredResponseCount: number;
  modelsAgreeing: number;
  totalModels: number;
}

export interface OpportunityWeights {
  visibilityGap: number;
  competitorBreadth: number;
  businessRelevance: number;
  contentCoverageGap: number;
  monitoredFrequency: number;
}

export const DEFAULT_OPPORTUNITY_WEIGHTS: OpportunityWeights = {
  visibilityGap: 0.35,
  competitorBreadth: 0.15,
  businessRelevance: 0.25,
  contentCoverageGap: 0.15,
  monitoredFrequency: 0.10,
};

export interface OpportunityScoreResult {
  score: number;
  scoringVersion: number;
  breakdown: {
    G_visibilityGap: { value: number; weight: number; contribution: number };
    C_competitorBreadth: { value: number; weight: number; contribution: number };
    V_businessRelevance: { value: number; weight: number; contribution: number };
    K_contentCoverageGap: { value: number; weight: number; contribution: number; unknown: boolean };
    E_monitoredFrequency: { value: number; weight: number; contribution: number; note: string };
    Q_confidenceMultiplier: number;
    weightedSumBeforeQ: number;
  };
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

export function computeOpportunityScore(
  inputs: OpportunityScoreInputs,
  weights: OpportunityWeights = DEFAULT_OPPORTUNITY_WEIGHTS,
): OpportunityScoreResult {
  const weightSum =
    weights.visibilityGap +
    weights.competitorBreadth +
    weights.businessRelevance +
    weights.contentCoverageGap +
    weights.monitoredFrequency;
  if (Math.abs(weightSum - 1) > 0.001) {
    throw new Error(`Opportunity weights must sum to 1.0 (got ${weightSum})`);
  }

  const G = clamp01(Math.max(0, inputs.maxCompetitorMentionRate - inputs.brandMentionRate));
  const C =
    inputs.totalCompetitors > 0
      ? clamp01(inputs.competitorsAboveHalfCount / inputs.totalCompetitors)
      : 0;
  const V = clamp01((Math.min(5, Math.max(1, inputs.businessRelevance)) - 1) / 4);
  const coverageUnknown = inputs.contentCoverageScore === null || inputs.contentCoverageScore === undefined;
  const K = coverageUnknown ? 0.5 : clamp01(1 - inputs.contentCoverageScore!);
  const E = clamp01(inputs.monitoredResponseCount / 6);

  const modelAgreement =
    inputs.totalModels > 0 ? clamp01(inputs.modelsAgreeing / inputs.totalModels) : 1;
  const Q = 0.5 + 0.5 * clamp01(inputs.monitoredResponseCount / 6) * modelAgreement;

  const cG = G * weights.visibilityGap;
  const cC = C * weights.competitorBreadth;
  const cV = V * weights.businessRelevance;
  const cK = K * weights.contentCoverageGap;
  const cE = E * weights.monitoredFrequency;
  const weightedSum = cG + cC + cV + cK + cE;
  const score = Number((100 * weightedSum * Q).toFixed(2));

  return {
    score,
    scoringVersion: 1,
    breakdown: {
      G_visibilityGap: { value: Number(G.toFixed(4)), weight: weights.visibilityGap, contribution: Number((100 * cG * Q).toFixed(2)) },
      C_competitorBreadth: { value: Number(C.toFixed(4)), weight: weights.competitorBreadth, contribution: Number((100 * cC * Q).toFixed(2)) },
      V_businessRelevance: { value: Number(V.toFixed(4)), weight: weights.businessRelevance, contribution: Number((100 * cV * Q).toFixed(2)) },
      K_contentCoverageGap: {
        value: Number(K.toFixed(4)),
        weight: weights.contentCoverageGap,
        contribution: Number((100 * cK * Q).toFixed(2)),
        unknown: coverageUnknown,
      },
      E_monitoredFrequency: {
        value: Number(E.toFixed(4)),
        weight: weights.monitoredFrequency,
        contribution: Number((100 * cE * Q).toFixed(2)),
        note: 'Benchmark monitoring coverage, not consumer search volume',
      },
      Q_confidenceMultiplier: Number(Q.toFixed(4)),
      weightedSumBeforeQ: Number((100 * weightedSum).toFixed(2)),
    },
  };
}
