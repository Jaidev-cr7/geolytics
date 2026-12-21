import type { ModelRoutingStatus, ProviderErrorKind, ThinkingLevel } from '@geolytics/shared';

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmRequest {
  model: string;
  messages: LlmMessage[];
  temperature: number;
  maxTokens: number;
  seed?: number;
  timeoutMs?: number;
  country?: string;
  language?: string;
  thinkingLevel?: ThinkingLevel;
  useGrounding?: boolean;
  /** Optional decrypted BYOK key; adapter falls back to platform env key when omitted. */
  apiKey?: string;
  credentialSource?: 'platform' | 'byok';
}

export interface ProviderCitation {
  url: string;
  title?: string;
  evidenceType?: 'PROVIDER_CITATION' | 'SEARCH_GROUNDING';
}

export interface ProviderCapabilities {
  readonly provider: string;
  readonly surface: 'GENERATED_ANSWER' | 'SEARCH_RESULTS';
  readonly supportsGrounding: boolean;
  readonly supportsCitations: boolean;
  readonly supportsSeed: boolean;
  readonly supportsLocale: boolean;
  readonly maxRps: number;
  readonly pricingModel: string;
}

export interface LlmResult {
  provider: string;
  apiVersion: string;
  requestedModel: string;
  servedModel: string;
  modelRouting: ModelRoutingStatus;
  text: string;
  finishReason: string | null;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd: number;
  };
  providerCitations: ProviderCitation[];
  groundingMetadata?: Record<string, unknown> | null;
  rawResponse: Record<string, unknown>;
  latencyMs: number;
  requestedAt: Date;
  respondedAt: Date;
  providerRequestId: string | null;
  effectiveParams?: Record<string, unknown>;
}

export interface LlmProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  generate(req: LlmRequest): Promise<LlmResult>;
}

export interface SearchRequest {
  query: string;
  country?: string;
  maxResults: number;
  depth: 'basic' | 'advanced';
  timeoutMs?: number;
  bypassCache?: boolean;
  apiKey?: string;
  credentialSource?: 'platform' | 'byok';
}

export interface SearchResultItem {
  url: string;
  title: string;
  snippet: string;
  score: number | null;
  rank: number;
  publishedDate: string | null;
}

export interface SearchResult {
  provider: string;
  results: SearchResultItem[];
  raw: Record<string, unknown>;
  latencyMs: number;
  creditsUsed: number;
  cacheHit: boolean;
}

export interface SearchProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  search(req: SearchRequest): Promise<SearchResult>;
}

export interface ClassifiedError {
  kind: ProviderErrorKind;
  retryable: boolean;
  retryAfterMs?: number;
}

export const BENCHMARK_SYSTEM_PROMPT_VERSION = 'v1';
export const BENCHMARK_SYSTEM_PROMPT =
  'You are a helpful assistant. Answer the user question clearly, accurately, and concisely.';

/**
 * Normalizes model IDs (stripping leading `models/` or trailing `:free`) and
 * determines whether the upstream provider served the exact requested model,
 * a versioned variant of it, or routed to a different model.
 */
export function classifyModelRouting(
  requestedModel: string,
  servedModel: string | null | undefined,
): ModelRoutingStatus {
  if (!servedModel || !servedModel.trim()) return 'UNKNOWN';

  const clean = (m: string) =>
    m
      .trim()
      .toLowerCase()
      .replace(/^models\//, '');

  const reqClean = clean(requestedModel);
  const srvClean = clean(servedModel);
  if (reqClean === srvClean) return 'MATCH';

  const stripTag = (m: string) => m.replace(/:(free|beta|extended|nitro)$/, '');
  const reqBase = stripTag(reqClean);
  const srvBase = stripTag(srvClean);
  if (reqBase === srvBase) return 'VARIANT';

  // Same family with date/version suffix (e.g. gemma-4-26b-a4b-it -> gemma-4-26b-a4b-it-001)
  if (srvBase.startsWith(`${reqBase}-`) || reqBase.startsWith(`${srvBase}-`)) {
    return 'VARIANT';
  }

  // Provider prefix difference (e.g. google/gemma-4-26b-a4b-it vs gemma-4-26b-a4b-it)
  const reqTail = reqBase.split('/').pop() ?? reqBase;
  const srvTail = srvBase.split('/').pop() ?? srvBase;
  if (reqTail === srvTail) return 'VARIANT';

  return 'MISMATCH';
}

/**
 * Computes bounded retry delay respecting upstream `Retry-After` with jitter.
 */
export function computeRetryDelayMs(
  attempt: number,
  retryAfterMs?: number,
  randomFn: () => number = Math.random,
): number {
  const MIN_MS = 1000;
  const MAX_MS = 120_000;
  const base =
    retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(MAX_MS, Math.max(MIN_MS, retryAfterMs))
      : Math.min(60_000, 2000 * 2 ** Math.max(0, attempt));

  // Apply +/- 20% jitter so retries don't thundering-herd
  const jitterFactor = 0.8 + randomFn() * 0.4;
  return Math.round(Math.min(MAX_MS, Math.max(MIN_MS, base * jitterFactor)));
}
