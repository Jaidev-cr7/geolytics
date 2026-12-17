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
