import { parse as parseDomain } from 'tldts';
import { getEnv } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

export interface EntityBrandInput {
  brand_id: string;
  name: string;
  description: string;
  aliases: Array<{
    alias_id?: string;
    alias: string;
    case_sensitive: boolean;
    is_ambiguous: boolean;
    context_keywords: string[];
  }>;
}

export interface ExtractedMention {
  brand_id: string;
  alias_id?: string | null;
  alias: string;
  matched_text: string;
  char_start: number;
  char_end: number;
  match_type: 'EXACT' | 'ALIAS' | 'FUZZY' | 'DISAMBIGUATED';
  confidence: number;
  sentence_text: string;
  context_text: string;
}

export interface SentimentItemInput {
  text: string;
  target_brand: string;
  aspect: string;
}

export interface SentimentItemOutput {
  label: 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED';
  probabilities: Record<string, number>;
  confidence: number;
  model_name: string;
  model_version: string;
}

export interface IntentOutput {
  intent:
    | 'INFORMATIONAL'
    | 'COMMERCIAL_INVESTIGATION'
    | 'TRANSACTIONAL'
    | 'NAVIGATIONAL'
    | 'LOCAL'
    | 'COMPARISON';
  confidence: number;
}

export type CanonicalSentimentLabel = 'POSITIVE' | 'NEGATIVE' | 'NEUTRAL' | 'MIXED';

export interface EvaluationItemInput {
  id: string;
  text: string;
  target_brand: string;
  aspect: string;
  true_label: CanonicalSentimentLabel;
  brand?: string;
  stratum?: string;
}

export interface BaselinePredictionInput {
  id: string;
  predicted_label: CanonicalSentimentLabel;
  probabilities?: Record<string, number>;
  confidence?: number;
}

export interface EvaluateModelRequest {
  items: EvaluationItemInput[];
  model_name?: string;
  model_version?: string;
  model_kind?: 'BASELINE' | 'CUSTOM';
  baseline_predictions?: BaselinePredictionInput[];
  n_bootstrap?: number;
  seed?: number;
}

export interface PerClassMetrics {
  precision: number;
  recall: number;
  f1: number;
  support: number;
}

export interface CalibrationBin {
  bin_low: number;
  bin_high: number;
  count: number;
  avg_confidence: number;
  avg_accuracy: number;
}

export interface SliceErrorMetrics {
  count: number;
  correct: number;
  errors: number;
  accuracy: number;
  macro_f1: number;
}

export interface PairedBaselineComparison {
  custom_macro_f1: number;
  baseline_macro_f1: number;
  mean_diff: number;
  ci_diff_lower: number;
  ci_diff_upper: number;
  n_paired: number;
  n_bootstrap: number;
  significant_improvement: boolean;
}

export interface EvaluateModelPrediction {
  id: string;
  true_label: CanonicalSentimentLabel;
  predicted_label: CanonicalSentimentLabel;
  probabilities: Record<string, number>;
  confidence: number;
  correct: boolean;
  brand?: string;
  aspect?: string;
  stratum?: string;
}

export interface EvaluateModelResponse {
  model: {
    name: string;
    version: string;
    kind: string;
  };
  n_items: number;
  accuracy: number;
  accuracy_ci_95: { lower_95: number; upper_95: number };
  macro_f1: number;
  macro_f1_ci_95: { lower_95: number; upper_95: number };
  per_class: Record<CanonicalSentimentLabel, PerClassMetrics>;
  confusion_matrix: Record<CanonicalSentimentLabel, Record<CanonicalSentimentLabel, number>>;
  brand_errors: Record<string, SliceErrorMetrics>;
  aspect_errors: Record<string, SliceErrorMetrics>;
  calibration: {
    ece: number;
    brier_score: number;
    n_bins: number;
    bins: CalibrationBin[];
  };
  paired_baseline_comparison?: PairedBaselineComparison | null;
  predictions: EvaluateModelPrediction[];
}

/**
 * Extracts registrable domain (e.g. `example.co.uk`) using tldts.
 */
export function extractRegistrableDomain(rawUrl: string): { domain: string; host: string } {
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase();
  const info = parseDomain(host);
  return {
    domain: (info.domain ?? host).toLowerCase(),
    host,
  };
}

/**
 * Internal HTTP client for the Python FastAPI `ml-service`.
 * Supports `ML_MODE=stub` for deterministic offline testing without loading PyTorch weights.
 */
export class MlClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly mode: 'live' | 'stub';

  constructor() {
    const env = getEnv();
    this.baseUrl = env.ML_SERVICE_URL.replace(/\/+$/, '');
    this.token = env.ML_SERVICE_TOKEN;
    this.mode = env.ML_MODE;
  }

  private async post<T>(path: string, body: unknown, timeoutMs = 30000): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Internal-Token': this.token,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(`ML service ${path} failed (${res.status}): ${text.slice(0, 300)}`);
      }
      return (await res.json()) as T;
    } finally {
      clearTimeout(timer);
    }
  }

  async health(): Promise<boolean> {
    if (this.mode === 'stub') return true;
    try {
      const res = await fetch(`${this.baseUrl}/health`, {
        signal: AbortSignal.timeout(4000),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async embed(texts: string[]): Promise<{ model: string; embeddings: number[][] }> {
    if (this.mode === 'stub') {
      return {
        model: 'stub-minilm-384',
        embeddings: texts.map((t) => deterministicStubEmbedding(t)),
      };
    }
    return this.post('/v1/embeddings', { texts });
  }

  async classifyIntent(text: string): Promise<IntentOutput> {
    if (this.mode === 'stub') {
      return heuristicIntentFallback(text);
    }
    try {
      return await this.post<IntentOutput>('/v1/intent/classify', { text });
    } catch (err) {
      logger.warn({ err }, 'ML intent classification failed; falling back to keyword heuristic');
      return heuristicIntentFallback(text);
    }
  }

  async extractEntities(text: string, brands: EntityBrandInput[]): Promise<ExtractedMention[]> {
    if (this.mode === 'stub') {
      return stubExtractEntities(text, brands);
    }
    const res = await this.post<{ mentions: ExtractedMention[] }>('/v1/entities/extract', {
      text,
      brands,
    });
    return res.mentions;
  }

  async detectAspects(text: string): Promise<string[]> {
    if (this.mode === 'stub') {
      return stubDetectAspects(text);
    }
    const res = await this.post<{ aspects: string[] }>('/v1/aspects/detect', { text });
    return res.aspects;
  }

  async predictSentiment(
    items: SentimentItemInput[],
    modelVersion?: string,
  ): Promise<SentimentItemOutput[]> {
    if (items.length === 0) return [];
    if (this.mode === 'stub') {
      return items.map((it) => stubSentiment(it));
    }
    const res = await this.post<{ predictions: SentimentItemOutput[] }>('/v1/sentiment/predict', {
      items,
      model_version: modelVersion,
    });
    return res.predictions;
  }

  async listModels(): Promise<unknown> {
    if (this.mode === 'stub') {
      return {
        active_sentiment: {
          name: 'distilbert-baseline',
          version: 'baseline-v1',
          kind: 'BASELINE',
        },
        models: [],
      };
    }
    const res = await fetch(`${this.baseUrl}/models`, {
      headers: { 'X-Internal-Token': this.token },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) throw new Error(`ML service /models failed (${res.status})`);
    return res.json();
  }

  async activateModel(name: string, version: string): Promise<unknown> {
    if (this.mode === 'stub') {
      return { status: 'activated', name, version };
    }
    return this.post('/v1/models/activate', { name, version });
  }

  async evaluateModel(payload: EvaluateModelRequest): Promise<EvaluateModelResponse> {
    if (this.mode === 'stub') {
      return stubEvaluateModel(payload);
    }
    return this.post<EvaluateModelResponse>('/v1/evaluate', payload, 120000);
  }
}

export const mlClient = new MlClient();

function deterministicStubEmbedding(text: string): number[] {
  const vec = new Array<number>(384).fill(0);
  const normalized = text.toLowerCase();
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    const idx = (code * 31 + i * 7) % 384;
    vec[idx] = (vec[idx] ?? 0) + 1;
  }
  const norm = Math.sqrt(vec.reduce((acc, v) => acc + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export function heuristicIntentFallback(text: string): IntentOutput {
  const lower = text.toLowerCase();
  if (/\b(vs\.?|versus|compare|comparison|alternative|alternatives)\b/.test(lower)) {
    return { intent: 'COMPARISON', confidence: 0.85 };
  }
  if (/\b(best|top|recommended|review|reviews|leading)\b/.test(lower)) {
    return { intent: 'COMMERCIAL_INVESTIGATION', confidence: 0.82 };
  }
  if (/\b(buy|price|pricing|discount|coupon|subscribe|demo|trial)\b/.test(lower)) {
    return { intent: 'TRANSACTIONAL', confidence: 0.8 };
  }
  if (/\b(near me|in [a-z]+ city|local)\b/.test(lower)) {
    return { intent: 'LOCAL', confidence: 0.78 };
  }
  if (/\b(login|website|official site|homepage|support page)\b/.test(lower)) {
    return { intent: 'NAVIGATIONAL', confidence: 0.8 };
  }
  return { intent: 'INFORMATIONAL', confidence: 0.7 };
}

function stubExtractEntities(text: string, brands: EntityBrandInput[]): ExtractedMention[] {
  const mentions: ExtractedMention[] = [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  for (const b of brands) {
    const terms = [
      { alias: b.name, alias_id: null as string | null, case_sensitive: false, isExactName: true },
      ...b.aliases.map((a) => ({
        alias: a.alias,
        alias_id: a.alias_id ?? null,
        case_sensitive: a.case_sensitive,
        isExactName: false,
      })),
    ].sort((a, c) => c.alias.length - a.alias.length);

    for (const term of terms) {
      if (!term.alias.trim()) continue;
      const escaped = term.alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`, term.case_sensitive ? 'g' : 'gi');
      let match: RegExpExecArray | null;
      while ((match = regex.exec(text)) !== null) {
        const start = match.index;
        const end = start + match[0].length;
        const overlaps = mentions.some((m) => !(end <= m.char_start || start >= m.char_end));
        if (overlaps) continue;
        const sentence = sentences.find((s) => s.includes(match![0])) ?? text.slice(Math.max(0, start - 100), end + 100);
        mentions.push({
          brand_id: b.brand_id,
          alias_id: term.alias_id,
          alias: term.alias,
          matched_text: match[0],
          char_start: start,
          char_end: end,
          match_type: term.isExactName ? 'EXACT' : 'ALIAS',
          confidence: term.isExactName ? 0.98 : 0.95,
          sentence_text: sentence.trim(),
          context_text: sentence.trim(),
        });
      }
    }
  }
  return mentions.sort((a, b) => a.char_start - b.char_start);
}

function stubDetectAspects(text: string): string[] {
  const lower = text.toLowerCase();
  const found: string[] = [];
  if (/\b(price|pricing|cost|expensive|cheap|affordable|plan|tier)\b/.test(lower)) found.push('PRICING');
  if (/\b(support|customer service|helpdesk|responsive)\b/.test(lower)) found.push('SUPPORT');
  if (/\b(easy|intuitive|simple|ux|ui|learning curve|usability)\b/.test(lower)) found.push('EASE_OF_USE');
  if (/\b(feature|features|reporting|analytics|workflow|automation)\b/.test(lower)) found.push('FEATURES');
  if (/\b(fast|slow|speed|performance|latency)\b/.test(lower)) found.push('PERFORMANCE');
  if (/\b(security|privacy|gdpr|soc2|compliance|encryption)\b/.test(lower)) found.push('SECURITY_PRIVACY');
  if (/\b(integration|integrations|api|slack|zapier|webhook)\b/.test(lower)) found.push('INTEGRATIONS');
  if (/\b(reliable|reliability|uptime|downtime|outage|bug)\b/.test(lower)) found.push('RELIABILITY');
  return found.length > 0 ? found : ['GENERAL'];
}

function stubSentiment(item: SentimentItemInput): SentimentItemOutput {
  const lower = item.text.toLowerCase();
  const hasPos = /\b(great|excellent|best|strong|intuitive|reliable|affordable|loved|top)\b/.test(lower);
  const hasNeg = /\b(expensive|pricier|poor|slow|limited|clunky|complex|weak|lacks|bad)\b/.test(lower);
  if (hasPos && hasNeg) {
    return {
      label: 'MIXED',
      probabilities: { POSITIVE: 0.35, NEGATIVE: 0.35, NEUTRAL: 0.1, MIXED: 0.2 },
      confidence: 0.7,
      model_name: 'distilbert-baseline-stub',
      model_version: 'baseline-v1',
    };
  }
  if (hasPos) {
    return {
      label: 'POSITIVE',
      probabilities: { POSITIVE: 0.82, NEGATIVE: 0.05, NEUTRAL: 0.1, MIXED: 0.03 },
      confidence: 0.82,
      model_name: 'distilbert-baseline-stub',
      model_version: 'baseline-v1',
    };
  }
  if (hasNeg) {
    return {
      label: 'NEGATIVE',
      probabilities: { POSITIVE: 0.06, NEGATIVE: 0.81, NEUTRAL: 0.1, MIXED: 0.03 },
      confidence: 0.81,
      model_name: 'distilbert-baseline-stub',
      model_version: 'baseline-v1',
    };
  }
  return {
    label: 'NEUTRAL',
    probabilities: { POSITIVE: 0.12, NEGATIVE: 0.1, NEUTRAL: 0.75, MIXED: 0.03 },
    confidence: 0.75,
    model_name: 'distilbert-baseline-stub',
    model_version: 'baseline-v1',
  };
}

const CANONICAL_SENTIMENT_LABELS: readonly CanonicalSentimentLabel[] = [
  'POSITIVE',
  'NEGATIVE',
  'NEUTRAL',
  'MIXED',
];

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

function stubSeededRng(seed: number): () => number {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function computeMacroF1Stub(yTrue: CanonicalSentimentLabel[], yPred: CanonicalSentimentLabel[]): number {
  if (yTrue.length === 0) return 0;
  let f1Sum = 0;
  let presentCount = 0;
  for (const lbl of CANONICAL_SENTIMENT_LABELS) {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    for (let i = 0; i < yTrue.length; i += 1) {
      if (yTrue[i] === lbl && yPred[i] === lbl) tp += 1;
      else if (yTrue[i] !== lbl && yPred[i] === lbl) fp += 1;
      else if (yTrue[i] === lbl && yPred[i] !== lbl) fn += 1;
    }
    if (tp + fp + fn > 0) {
      presentCount += 1;
      const denom = 2 * tp + fp + fn;
      f1Sum += denom > 0 ? (2 * tp) / denom : 0;
    }
  }
  return presentCount > 0 ? f1Sum / presentCount : 0;
}

function percentileStub(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = (p / 100) * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo);
}

function stubEvaluateModel(payload: EvaluateModelRequest): EvaluateModelResponse {
  const items = payload.items ?? [];
  const n = items.length;
  const nBootstrap = Math.min(2000, Math.max(100, payload.n_bootstrap ?? 1000));
  const seed = payload.seed ?? 42;
  const modelName = payload.model_name ?? 'distilbert-baseline-stub';
  const modelVersion = payload.model_version ?? 'baseline-v1';
  const modelKind = payload.model_kind ?? (modelName === 'distilbert-baseline' ? 'BASELINE' : 'CUSTOM');

  const predictions: EvaluateModelPrediction[] = items.map((it) => {
    const pred = stubSentiment({
      text: it.text,
      target_brand: it.target_brand,
      aspect: it.aspect,
    });
    return {
      id: it.id,
      true_label: it.true_label,
      predicted_label: pred.label,
      probabilities: pred.probabilities,
      confidence: pred.confidence,
      correct: pred.label === it.true_label,
      brand: it.brand ?? it.target_brand,
      aspect: it.aspect,
      stratum: it.stratum,
    };
  });

  const yTrue = predictions.map((p) => p.true_label);
  const yPred = predictions.map((p) => p.predicted_label);
  const correctCount = predictions.filter((p) => p.correct).length;
  const accuracy = n > 0 ? correctCount / n : 0;
  const macroF1 = computeMacroF1Stub(yTrue, yPred);

  // Confusion matrix and per-class metrics
  const cm = {} as Record<CanonicalSentimentLabel, Record<CanonicalSentimentLabel, number>>;
  const perClass = {} as Record<CanonicalSentimentLabel, PerClassMetrics>;
  for (const t of CANONICAL_SENTIMENT_LABELS) {
    cm[t] = { POSITIVE: 0, NEGATIVE: 0, NEUTRAL: 0, MIXED: 0 };
  }
  for (let i = 0; i < n; i += 1) {
    cm[yTrue[i]!][yPred[i]!] += 1;
  }
  for (const lbl of CANONICAL_SENTIMENT_LABELS) {
    const tp = cm[lbl][lbl];
    let fp = 0;
    let fn = 0;
    for (const other of CANONICAL_SENTIMENT_LABELS) {
      if (other !== lbl) {
        fp += cm[other][lbl];
        fn += cm[lbl][other];
      }
    }
    const support = tp + fn;
    const precision = tp + fp > 0 ? tp / (tp + fp) : 0;
    const recall = support > 0 ? tp / support : 0;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;
    perClass[lbl] = {
      precision: round4(precision),
      recall: round4(recall),
      f1: round4(f1),
      support,
    };
  }

  // Bootstrap CIs
  const rng = stubSeededRng(seed);
  const accBoots: number[] = [];
  const f1Boots: number[] = [];
  if (n > 0) {
    for (let b = 0; b < nBootstrap; b += 1) {
      const sampleTrue: CanonicalSentimentLabel[] = [];
      const samplePred: CanonicalSentimentLabel[] = [];
      let corr = 0;
      for (let i = 0; i < n; i += 1) {
        const idx = Math.floor(rng() * n);
        const t = yTrue[idx]!;
        const p = yPred[idx]!;
        sampleTrue.push(t);
        samplePred.push(p);
        if (t === p) corr += 1;
      }
      accBoots.push(corr / n);
      f1Boots.push(computeMacroF1Stub(sampleTrue, samplePred));
    }
    accBoots.sort((a, b) => a - b);
    f1Boots.sort((a, b) => a - b);
  }

  // Slice errors: brand_errors & aspect_errors
  const computeSliceErrors = (
    keyFn: (p: EvaluateModelPrediction) => string,
  ): Record<string, SliceErrorMetrics> => {
    const grouped = new Map<string, EvaluateModelPrediction[]>();
    for (const p of predictions) {
      const k = keyFn(p) || 'UNKNOWN';
      const arr = grouped.get(k) ?? [];
      arr.push(p);
      grouped.set(k, arr);
    }
    const out: Record<string, SliceErrorMetrics> = {};
    for (const [k, rows] of Array.from(grouped.entries()).sort(([a], [b]) => a.localeCompare(b))) {
      const c = rows.filter((r) => r.correct).length;
      out[k] = {
        count: rows.length,
        correct: c,
        errors: rows.length - c,
        accuracy: round4(rows.length > 0 ? c / rows.length : 0),
        macro_f1: round4(
          computeMacroF1Stub(
            rows.map((r) => r.true_label),
            rows.map((r) => r.predicted_label),
          ),
        ),
      };
    }
    return out;
  };

  // Calibration (ECE 10 bins + multiclass Brier score)
  const nBins = 10;
  let ece = 0;
  let brierSum = 0;
  const bins: CalibrationBin[] = [];
  for (const p of predictions) {
    for (const lbl of CANONICAL_SENTIMENT_LABELS) {
      const prob = p.probabilities[lbl] ?? 0;
      const target = p.true_label === lbl ? 1 : 0;
      brierSum += (prob - target) ** 2;
    }
  }
  const brierScore = n > 0 ? brierSum / n : 0;

  for (let b = 0; b < nBins; b += 1) {
    const lo = b / nBins;
    const hi = (b + 1) / nBins;
    const inBin = predictions.filter((p) =>
      b === 0 ? p.confidence >= lo && p.confidence <= hi : p.confidence > lo && p.confidence <= hi,
    );
    if (inBin.length === 0) continue;
    const avgConf = inBin.reduce((s, r) => s + r.confidence, 0) / inBin.length;
    const avgAcc = inBin.filter((r) => r.correct).length / inBin.length;
    ece += (inBin.length / (n || 1)) * Math.abs(avgAcc - avgConf);
    bins.push({
      bin_low: round4(lo),
      bin_high: round4(hi),
      count: inBin.length,
      avg_confidence: round4(avgConf),
      avg_accuracy: round4(avgAcc),
    });
  }

  // Optional paired baseline comparison
  let pairedComparison: PairedBaselineComparison | null = null;
  if (payload.baseline_predictions && payload.baseline_predictions.length > 0) {
    const baseById = new Map(payload.baseline_predictions.map((bp) => [bp.id, bp.predicted_label]));
    const pairedTrue: CanonicalSentimentLabel[] = [];
    const pairedCustom: CanonicalSentimentLabel[] = [];
    const pairedBase: CanonicalSentimentLabel[] = [];
    for (const p of predictions) {
      const bLbl = baseById.get(p.id);
      if (bLbl) {
        pairedTrue.push(p.true_label);
        pairedCustom.push(p.predicted_label);
        pairedBase.push(bLbl);
      }
    }
    if (pairedTrue.length > 0) {
      const customF1 = computeMacroF1Stub(pairedTrue, pairedCustom);
      const baseF1 = computeMacroF1Stub(pairedTrue, pairedBase);
      const prng = stubSeededRng(seed + 1337);
      const diffs: number[] = [];
      for (let b = 0; b < nBootstrap; b += 1) {
        const sTrue: CanonicalSentimentLabel[] = [];
        const sCustom: CanonicalSentimentLabel[] = [];
        const sBase: CanonicalSentimentLabel[] = [];
        for (let i = 0; i < pairedTrue.length; i += 1) {
          const idx = Math.floor(prng() * pairedTrue.length);
          sTrue.push(pairedTrue[idx]!);
          sCustom.push(pairedCustom[idx]!);
          sBase.push(pairedBase[idx]!);
        }
        diffs.push(computeMacroF1Stub(sTrue, sCustom) - computeMacroF1Stub(sTrue, sBase));
      }
      diffs.sort((a, b) => a - b);
      const meanDiff = diffs.reduce((s, d) => s + d, 0) / diffs.length;
      const ciLower = percentileStub(diffs, 2.5);
      const ciUpper = percentileStub(diffs, 97.5);
      pairedComparison = {
        custom_macro_f1: round4(customF1),
        baseline_macro_f1: round4(baseF1),
        mean_diff: round4(meanDiff),
        ci_diff_lower: round4(ciLower),
        ci_diff_upper: round4(ciUpper),
        n_paired: pairedTrue.length,
        n_bootstrap: nBootstrap,
        significant_improvement: customF1 > baseF1 && ciLower > 0,
      };
    }
  }

  return {
    model: {
      name: modelName,
      version: modelVersion,
      kind: modelKind,
    },
    n_items: n,
    accuracy: round4(accuracy),
    accuracy_ci_95: {
      lower_95: round4(n > 0 ? percentileStub(accBoots, 2.5) : 0),
      upper_95: round4(n > 0 ? percentileStub(accBoots, 97.5) : 0),
    },
    macro_f1: round4(macroF1),
    macro_f1_ci_95: {
      lower_95: round4(n > 0 ? percentileStub(f1Boots, 2.5) : 0),
      upper_95: round4(n > 0 ? percentileStub(f1Boots, 97.5) : 0),
    },
    per_class: perClass,
    confusion_matrix: cm,
    brand_errors: computeSliceErrors((p) => p.brand ?? 'UNKNOWN'),
    aspect_errors: computeSliceErrors((p) => p.aspect ?? 'GENERAL'),
    calibration: {
      ece: round4(ece),
      brier_score: round4(brierScore),
      n_bins: nBins,
      bins,
    },
    paired_baseline_comparison: pairedComparison,
    predictions,
  };
}
