import { getEnv } from '../../config/env.js';
import { sha256Hex } from '../../lib/crypto.js';
import { ProviderError } from '../../lib/errors.js';
import { getRedis } from '../../lib/redis.js';
import type { ProviderCapabilities, SearchProvider, SearchRequest, SearchResult } from './types.js';

interface TavilyApiResult {
  url?: string;
  title?: string;
  content?: string;
  score?: number;
  published_date?: string | null;
}

interface TavilyApiResponse {
  results?: TavilyApiResult[];
}

export function classifyTavilyError(status: number, bodyText: string, retryAfterHeader?: string | null): ProviderError {
  const lower = bodyText.toLowerCase();
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  const retryAfterMs =
    Number.isFinite(retryAfterSec) && retryAfterSec > 0
      ? Math.max(1000, Math.round(retryAfterSec * 1000))
      : undefined;

  if (status === 401 || status === 403) {
    return new ProviderError({
      kind: 'AUTH_FAILED',
      message: 'Tavily authentication failed',
      retryable: false,
      httpStatus: status,
    });
  }
  if (status === 432 || status === 402 || lower.includes('credit') || lower.includes('plan limit')) {
    return new ProviderError({
      kind: 'QUOTA_EXHAUSTED',
      message: 'Tavily monthly credit limit exhausted',
      retryable: false,
      httpStatus: status,
    });
  }
  if (status === 429) {
    return new ProviderError({
      kind: 'RATE_LIMITED',
      message: 'Tavily rate limit reached',
      retryable: true,
      retryAfterMs: retryAfterMs ?? 10000,
      httpStatus: status,
    });
  }
  return new ProviderError({
    kind: 'UPSTREAM_ERROR',
    message: `Tavily upstream error (${status})`,
    retryable: status >= 500,
    retryAfterMs,
    httpStatus: status,
  });
}

const ISO_TO_TAVILY_COUNTRY: Record<string, string> = {
  US: 'united states',
  IN: 'india',
  GB: 'united kingdom',
  UK: 'united kingdom',
  CA: 'canada',
  AU: 'australia',
  SG: 'singapore',
  DE: 'germany',
  FR: 'france',
  JP: 'japan',
  AE: 'united arab emirates',
};

function resolveTavilyCountry(country?: string): string | undefined {
  if (!country) return undefined;
  const trimmed = country.trim();
  if (!trimmed) return undefined;
  const upper = trimmed.toUpperCase();
  if (ISO_TO_TAVILY_COUNTRY[upper]) return ISO_TO_TAVILY_COUNTRY[upper];
  if (trimmed.length > 2) return trimmed.toLowerCase();
  return undefined;
}

export function buildTavilyCacheKey(req: SearchRequest): string {
  const normalized = [
    req.query.trim().toLowerCase().replace(/\s+/g, ' '),
    (req.country ?? '').toUpperCase(),
    req.depth,
    String(req.maxResults),
  ].join('|');
  return `tavily:v1:${sha256Hex(normalized)}`;
}

export class TavilyProvider implements SearchProvider {
  readonly name = 'tavily';
  readonly capabilities: ProviderCapabilities = {
    provider: 'tavily',
    surface: 'SEARCH_RESULTS',
    supportsGrounding: false,
    supportsCitations: false,
    supportsSeed: false,
    supportsLocale: true,
    maxRps: 2,
    pricingModel: 'tavily-credits',
  };

  async search(req: SearchRequest): Promise<SearchResult> {
    const env = getEnv();
    const cacheKey = buildTavilyCacheKey(req);

    // 1. Check 24h Redis cache first unless bypassCache is explicitly requested (e.g., search repetitions > 0)
    if (!req.bypassCache) {
      try {
        const redis = getRedis();
        const cached = await redis.get(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached) as SearchResult;
          return {
            ...parsed,
            provider: parsed.provider || this.name,
            cacheHit: true,
            creditsUsed: 0,
          };
        }
      } catch {
        // Cache unavailable — proceed to live call
      }
    }

    const apiKey = (req.apiKey ?? env.TAVILY_API_KEY).trim();
    if (!apiKey) {
      throw new ProviderError({
        kind: 'AUTH_FAILED',
        message: 'TAVILY_API_KEY is not configured (neither organization BYOK nor platform key)',
        retryable: false,
      });
    }

    const started = Date.now();
    const timeoutMs = req.timeoutMs ?? 20000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(`${env.TAVILY_BASE_URL.replace(/\/+$/, '')}/search`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: req.query,
          search_depth: req.depth,
          max_results: req.maxResults,
          topic: 'general',
          ...(resolveTavilyCountry(req.country) ? { country: resolveTavilyCountry(req.country) } : {}),
          include_answer: false,
          include_raw_content: false,
          include_images: false,
        }),
        signal: controller.signal,
      });

      const rawText = await res.text();
      if (!res.ok) {
        throw classifyTavilyError(res.status, rawText, res.headers.get('retry-after'));
      }

      const data = JSON.parse(rawText) as TavilyApiResponse;
      const results = (data.results ?? [])
        .filter((r): r is TavilyApiResult & { url: string } => typeof r.url === 'string' && r.url.length > 0)
        .map((r, idx) => ({
          url: r.url,
          title: r.title ?? '',
          snippet: r.content ?? '',
          score: typeof r.score === 'number' ? r.score : null,
          rank: idx + 1,
          publishedDate: r.published_date ?? null,
        }));

      const creditsUsed = req.depth === 'advanced' ? 2 : 1;
      const result: SearchResult = {
        provider: this.name,
        results,
        raw: data as unknown as Record<string, unknown>,
        latencyMs: Date.now() - started,
        creditsUsed,
        cacheHit: false,
      };

      if (!req.bypassCache) {
        try {
          const redis = getRedis();
          await redis.set(cacheKey, JSON.stringify(result), 'EX', env.TAVILY_CACHE_TTL_SECONDS);
        } catch {
          // Ignore cache write errors
        }
      }

      return result;
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new ProviderError({
          kind: 'TIMEOUT',
          message: `Tavily request timed out after ${timeoutMs}ms`,
          retryable: true,
        });
      }
      throw new ProviderError({
        kind: 'NETWORK',
        message: err instanceof Error ? err.message : 'Tavily network failure',
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
