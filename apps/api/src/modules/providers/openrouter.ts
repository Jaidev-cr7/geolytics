import { getEnv } from '../../config/env.js';
import { ProviderError } from '../../lib/errors.js';
import type { LlmProvider, LlmRequest, LlmResult, ProviderCitation } from './types.js';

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
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  const retryAfterMs = Number.isFinite(retryAfterSec) ? Math.max(1000, retryAfterSec * 1000) : undefined;

  if (status === 401 || status === 403) {
    return new ProviderError({
      kind: 'AUTH_FAILED',
      message: 'OpenRouter authentication failed',
      retryable: false,
      httpStatus: status,
    });
  }

  if (status === 402 || (status === 429 && (lower.includes('free-models-per-day') || lower.includes('daily') || lower.includes('insufficient')))) {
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
    httpStatus: status,
  });
}

export class OpenRouterProvider implements LlmProvider {
  readonly name = 'openrouter';

  async generate(req: LlmRequest): Promise<LlmResult> {
    const env = getEnv();
    if (!env.OPENROUTER_API_KEY) {
      throw new ProviderError({
        kind: 'AUTH_FAILED',
        message: 'OPENROUTER_API_KEY is not configured',
        retryable: false,
      });
    }

    const started = Date.now();
    const timeoutMs = req.timeoutMs ?? 60000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${env.OPENROUTER_BASE_URL.replace(/\/+$/, '')}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.OPENROUTER_API_KEY}`,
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
          });
        }
      }

      return {
        text: content,
        servedModel: data.model ?? req.model,
        finishReason,
        usage: {
          promptTokens: data.usage?.prompt_tokens ?? 0,
          completionTokens: data.usage?.completion_tokens ?? 0,
          totalTokens: data.usage?.total_tokens ?? 0,
          costUsd: data.usage?.cost ?? 0,
        },
        providerCitations,
        rawResponse: data as unknown as Record<string, unknown>,
        latencyMs: Date.now() - started,
        providerRequestId: data.id ?? null,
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
