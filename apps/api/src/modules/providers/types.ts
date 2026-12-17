import type { ProviderErrorKind } from '@geolytics/shared';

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
}

export interface ProviderCitation {
  url: string;
  title?: string;
}

export interface LlmResult {
  text: string;
  servedModel: string;
  finishReason: string | null;
  usage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd: number;
  };
  providerCitations: ProviderCitation[];
  rawResponse: Record<string, unknown>;
  latencyMs: number;
  providerRequestId: string | null;
}

export interface LlmProvider {
  readonly name: string;
  generate(req: LlmRequest): Promise<LlmResult>;
}

export interface SearchRequest {
  query: string;
  country?: string;
  maxResults: number;
  depth: 'basic' | 'advanced';
  timeoutMs?: number;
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
  results: SearchResultItem[];
  raw: Record<string, unknown>;
  latencyMs: number;
  creditsUsed: number;
  cacheHit: boolean;
}

export interface SearchProvider {
  readonly name: string;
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
