import { getEnv } from '../../config/env.js';
import { ProviderError } from '../../lib/errors.js';
import {
  classifyModelRouting,
  type LlmProvider,
  type LlmRequest,
  type LlmResult,
  type ProviderCapabilities,
  type ProviderCitation,
} from './types.js';

interface OpenRouterResponseBody {
  id?: string;
  model?: string;
  choices?: Array<{
    finish_reason?: string | null;
    message?: {
      content?: string | null;
      annotations?: Array<{
        type?: string;
        url_citation?: { url?: string; title?: string };
      }>;
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost?: number;
  };
  error?: {
    message?: string;
    code?: number | string;
  };
}

function parseRetryAfterHeader(retryAfterHeader: string | null): number | undefined {
  if (!retryAfterHeader) return undefined;
  const trimmed = retryAfterHeader.trim();
  const numericSec = Number(trimmed);
  if (Number.isFinite(numericSec) && numericSec > 0) {
    return Math.max(1000, Math.round(numericSec * 1000));
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.max(1000, delta);
  }
  return undefined;
}

/**
 * Classifies an OpenRouter HTTP error into a typed `ProviderError`.
 * Exported for deterministic unit testing with mocked HTTP responses.
 */
export function classifyOpenRouterError(
  status: number,
  bodyText: string,
  retryAfterHeader: string | null,
): ProviderError {
  const lower = bodyText.toLowerCase();
  const retryAfterMs = parseRetryAfterHeader(retryAfterHeader);

  if (status === 401 || status === 403) {
    return new ProviderError({
      kind: 'AUTH_FAILED',
      message: 'OpenRouter authentication failed',
      retryable: false,
      httpStatus: status,
    });
  }

  if (
    status === 402 ||
    (status === 429 &&
      (lower.includes('free-models-per-day') ||
        lower.includes('daily') ||
        lower.includes('insufficient')))
  ) {
    return new ProviderError({
      kind: 'QUOTA_EXHAUSTED',
      message: 'OpenRouter daily free quota exhausted',
      retryable: false,
      httpStatus: status,
    });
  }

  if (status === 429) {
    return new ProviderError({
      kind: 'RATE_LIMITED',
      message: 'OpenRouter per-minute rate limit reached',
      retryable: true,
      retryAfterMs: retryAfterMs ?? 15000,
      httpStatus: status,
    });
  }

  if (status === 404 || lower.includes('no endpoints found') || lower.includes('model not found')) {
    return new ProviderError({
      kind: 'MODEL_UNAVAILABLE',
      message: 'Requested OpenRouter model is unavailable',
      retryable: false,
      httpStatus: status,
    });
  }

  if (status === 400) {
    return new ProviderError({
      kind: 'INVALID_REQUEST',
      message: `OpenRouter rejected request: ${bodyText.slice(0, 200)}`,
      retryable: false,
      httpStatus: status,
    });
  }

  return new ProviderError({
    kind: 'UPSTREAM_ERROR',
    message: `OpenRouter upstream error (${status})`,
    retryable: status >= 500,
    retryAfterMs,
    httpStatus: status,
  });
}

export class OpenRouterProvider implements LlmProvider {
  readonly name = 'openrouter';
  readonly capabilities: ProviderCapabilities = {
    provider: 'openrouter',
    surface: 'GENERATED_ANSWER',
    supportsGrounding: false,
    supportsCitations: true,
    supportsSeed: true,
    supportsLocale: false,
    maxRps: 1,
    pricingModel: 'openrouter-api',
  };

  async generate(req: LlmRequest): Promise<LlmResult> {
    const env = getEnv();
    const apiKey = (req.apiKey ?? env.OPENROUTER_API_KEY).trim();
    if (!apiKey) {
      throw new ProviderError({
        kind: 'AUTH_FAILED',
        message: 'OPENROUTER_API_KEY is not configured (neither organization BYOK nor platform key)',
        retryable: false,
      });
    }

    const requestedAt = new Date();
    const started = Date.now();
    const timeoutMs = req.timeoutMs ?? 60000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${env.OPENROUTER_BASE_URL.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'HTTP-Referer': env.OPENROUTER_APP_URL,
          'X-Title': env.OPENROUTER_APP_TITLE,
        },
        body: JSON.stringify({
          model: req.model,
          messages: req.messages,
          temperature: req.temperature,
          max_tokens: req.maxTokens,
          ...(req.seed !== undefined ? { seed: req.seed } : {}),
        }),
        signal: controller.signal,
      });

      const rawText = await res.text();
      if (!res.ok) {
        throw classifyOpenRouterError(res.status, rawText, res.headers.get('retry-after'));
      }

      const respondedAt = new Date();
      const data = JSON.parse(rawText) as OpenRouterResponseBody;
      const choice = data.choices?.[0];
      const content = choice?.message?.content ?? '';
      const finishReason = choice?.finish_reason ?? null;

      if (!content.trim() || finishReason === 'content_filter') {
        throw new ProviderError({
          kind: 'CONTENT_FILTERED',
          message: 'OpenRouter returned empty or content-filtered response',
          retryable: false,
        });
      }

      const providerCitations: ProviderCitation[] = [];
      for (const ann of choice?.message?.annotations ?? []) {
        if (ann.type === 'url_citation' && ann.url_citation?.url) {
          providerCitations.push({
            url: ann.url_citation.url,
            title: ann.url_citation.title,
            evidenceType: 'PROVIDER_CITATION',
          });
        }
      }

      const servedModel = data.model?.trim() || req.model;
      const modelRouting = classifyModelRouting(req.model, data.model);
      const promptTokens = data.usage?.prompt_tokens ?? 0;
      const completionTokens = data.usage?.completion_tokens ?? 0;
      const totalTokens = data.usage?.total_tokens ?? promptTokens + completionTokens;

      return {
        provider: this.name,
        apiVersion: 'v1',
        requestedModel: req.model,
        servedModel,
        modelRouting,
        text: content,
        finishReason,
        usage: {
          promptTokens,
          completionTokens,
          totalTokens,
          costUsd: data.usage?.cost ?? 0,
        },
        providerCitations,
        groundingMetadata: null,
        rawResponse: data as unknown as Record<string, unknown>,
        latencyMs: Date.now() - started,
        requestedAt,
        respondedAt,
        providerRequestId: data.id ?? null,
        effectiveParams: {
          temperature: req.temperature,
          maxTokens: req.maxTokens,
          seed: req.seed ?? null,
          useGrounding: false,
        },
      };
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new ProviderError({
          kind: 'TIMEOUT',
          message: `OpenRouter request timed out after ${timeoutMs}ms`,
          retryable: true,
        });
      }
      throw new ProviderError({
        kind: 'NETWORK',
        message: err instanceof Error ? err.message : 'OpenRouter network failure',
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
