import { getEnv } from '../../config/env.js';
import { sha256Hex } from '../../lib/crypto.js';
import { ProviderError } from '../../lib/errors.js';
import { logger } from '../../lib/logger.js';
import { getRedis } from '../../lib/redis.js';
import type {
  ProviderCapabilities,
  SearchProvider,
  SearchRequest,
  SearchResult,
  SearchResultItem,
} from './types.js';

interface SearxngRawResult {
  url?: string;
  title?: string;
  content?: string;
  score?: number;
  publishedDate?: string | null;
  engine?: string;
  engines?: string[];
}

interface SearxngResponseBody {
  query?: string;
  number_of_results?: number;
  results?: SearxngRawResult[];
  unresponsive_engines?: Array<[string, string] | string>;
}

const COUNTRY_TO_SEARXNG_LANG: Record<string, string> = {
  IN: 'en-IN',
  US: 'en-US',
  GB: 'en-GB',
  UK: 'en-GB',
  CA: 'en-CA',
  AU: 'en-AU',
  SG: 'en-SG',
  DE: 'de-DE',
  FR: 'fr-FR',
};

export function resolveSearxngLanguage(country?: string, fallback = 'en-IN'): string {
  if (!country) return fallback;
  const code = country.trim().toUpperCase();
  return COUNTRY_TO_SEARXNG_LANG[code] ?? fallback;
}

export function buildSearxngCacheKey(req: SearchRequest): string {
  const env = getEnv();
  const lang = resolveSearxngLanguage(req.country, env.SEARXNG_LANGUAGE);
  const canonical = JSON.stringify([
    'searxng',
    req.query.trim().toLowerCase(),
    lang,
    req.maxResults,
  ]);
  return `searxng:v1:${sha256Hex(canonical)}`;
}

export function classifySearxngError(
  status: number,
  bodyText: string,
  retryAfterHeader?: string | null,
): ProviderError {
  const retryAfterSec = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  const retryAfterMs = Number.isFinite(retryAfterSec)
    ? Math.max(1000, retryAfterSec * 1000)
    : undefined;

  if (status === 429) {
    return new ProviderError({
      kind: 'RATE_LIMITED',
      message: 'SearXNG or upstream search engine rate limited the request',
      retryable: true,
      retryAfterMs: retryAfterMs ?? 15_000,
      httpStatus: 429,
    });
  }
  if (status === 403) {
    return new ProviderError({
      kind: 'INVALID_REQUEST',
      message: 'SearXNG rejected JSON format (ensure search.formats includes json in settings.yml)',
      retryable: false,
      httpStatus: 403,
    });
  }
  if (status === 400) {
    return new ProviderError({
      kind: 'INVALID_REQUEST',
      message: `SearXNG rejected request: ${bodyText.slice(0, 200)}`,
      retryable: false,
      httpStatus: 400,
    });
  }
  return new ProviderError({
    kind: 'UPSTREAM_ERROR',
    message: `SearXNG upstream error (${status})`,
    retryable: status >= 500,
    httpStatus: status,
  });
}

function normalizeDedupUrl(rawUrl: string): { valid: boolean; normalized: string; host: string } {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, normalized: '', host: '' };
    }
    parsed.hash = '';
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const normalized = `${parsed.protocol}//${host}${parsed.pathname.replace(/\/+$/, '') || '/'}${parsed.search}`;
    return { valid: true, normalized, host };
  } catch {
    return { valid: false, normalized: '', host: '' };
  }
}

export interface SearxngFetchOptions {
  baseUrl?: string;
  minDelayMs?: number;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  skipCache?: boolean;
}

let inMemoryLastRequestMs = 0;

/**
 * Polite pacing helper across workers using Redis timestamp (with in-memory fallback).
 * Never attempts to bypass upstream search limits; instead spaces requests politely.
 */
async function enforcePolitePacing(
  minDelayMs: number,
  sleepFn: (ms: number) => Promise<void>,
): Promise<void> {
  if (minDelayMs <= 0) return;

  const now = Date.now();
  let lastMs = inMemoryLastRequestMs;

  if (getEnv().NODE_ENV !== 'test') {
    try {
      const val = await getRedis().get('searxng:last_request_ms');
      if (val) {
        const parsed = Number.parseInt(val, 10);
        if (Number.isFinite(parsed) && parsed > lastMs) lastMs = parsed;
      }
    } catch {
      // Fall back to in-memory timestamp
    }
  }

  const elapsed = now - lastMs;
  if (elapsed < minDelayMs) {
    await sleepFn(minDelayMs - elapsed);
  }

  const stamped = Date.now();
  inMemoryLastRequestMs = stamped;
  if (getEnv().NODE_ENV !== 'test') {
    try {
      await getRedis().set('searxng:last_request_ms', String(stamped), 'EX', 300);
    } catch {
      // Best-effort
    }
  }
}

/**
 * Self-hosted SearXNG independent web-search provider.
 * Strictly separated from LLM answers (`WEB_SEARCH`), with 24h Redis caching,
 * polite pacing, URL deduplication, and `unresponsive_engines` monitoring.
 */
export class SearxngProvider implements SearchProvider {
  readonly name = 'searxng';
  readonly capabilities: ProviderCapabilities = {
    provider: 'searxng',
    surface: 'SEARCH_RESULTS',
    supportsGrounding: false,
    supportsCitations: true,
    supportsSeed: false,
    supportsLocale: true,
    maxRps: 0.67,
    pricingModel: 'self-hosted-free',
  };

  private readonly baseUrlOverride?: string;
  private readonly minDelayMsOverride?: number;
  private readonly timeoutMsOverride?: number;
  private readonly fetchFn: typeof fetch;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly skipCache: boolean;

  constructor(opts: SearxngFetchOptions = {}) {
    this.baseUrlOverride = opts.baseUrl;
    this.minDelayMsOverride = opts.minDelayMs;
    this.timeoutMsOverride = opts.timeoutMs;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.sleepFn = opts.sleepFn ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.skipCache = opts.skipCache ?? false;
  }

  async search(req: SearchRequest): Promise<SearchResult> {
    const env = getEnv();
    const baseUrl = (this.baseUrlOverride ?? env.SEARXNG_BASE_URL).replace(/\/+$/, '');
    const cacheKey = buildSearxngCacheKey(req);

    // 1. Check 24h Redis cache unless explicitly bypassed (e.g. repeated searches)
    if (!req.bypassCache && !this.skipCache && env.NODE_ENV !== 'test') {
      try {
        const cached = await getRedis().get(cacheKey);
        if (cached) {
          const parsed = JSON.parse(cached) as SearchResult;
          return { ...parsed, provider: this.name, cacheHit: true, creditsUsed: 0 };
        }
      } catch {
        // Proceed live on cache read failure
      }
    }

    // 2. Enforce polite pacing before hitting SearXNG / upstream search engines
    const minDelayMs = this.minDelayMsOverride ?? env.SEARXNG_MIN_DELAY_MS;
    await enforcePolitePacing(minDelayMs, this.sleepFn);

    const started = Date.now();
    const timeoutMs = req.timeoutMs ?? this.timeoutMsOverride ?? env.SEARXNG_TIMEOUT_MS;
    const lang = resolveSearxngLanguage(req.country, env.SEARXNG_LANGUAGE);
    const searchUrl = `${baseUrl}/search?q=${encodeURIComponent(req.query.trim())}&format=json&language=${encodeURIComponent(lang)}`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await this.fetchFn(searchUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': env.CRAWLER_USER_AGENT,
        },
        signal: controller.signal,
      });

      const rawText = await res.text();
      if (!res.ok) {
        throw classifySearxngError(res.status, rawText, res.headers.get('retry-after'));
      }

      let data: SearxngResponseBody;
      try {
        data = JSON.parse(rawText) as SearxngResponseBody;
      } catch {
        throw new ProviderError({
          kind: 'UPSTREAM_ERROR',
          message: 'SearXNG returned non-JSON response (verify search.formats includes json)',
          retryable: false,
        });
      }

      const rawResults = Array.isArray(data.results) ? data.results : [];
      const unresponsiveEngines = Array.isArray(data.unresponsive_engines)
        ? data.unresponsive_engines
        : [];

      const seenUrls = new Set<string>();
      const uniqueDomains = new Set<string>();
      const enginesUsed = new Set<string>();
      const results: SearchResultItem[] = [];
      let duplicateUrlsDropped = 0;
      let invalidUrlsDropped = 0;
      let emptySnippetCount = 0;

      for (const item of rawResults) {
        if (results.length >= req.maxResults) break;
        const rawUrl = (item.url ?? '').trim();
        const norm = normalizeDedupUrl(rawUrl);
        if (!norm.valid) {
          invalidUrlsDropped += 1;
          continue;
        }
        if (seenUrls.has(norm.normalized)) {
          duplicateUrlsDropped += 1;
          continue;
        }
        seenUrls.add(norm.normalized);
        uniqueDomains.add(norm.host);

        for (const eng of item.engines ?? (item.engine ? [item.engine] : [])) {
          if (eng) enginesUsed.add(eng);
        }

        const snippet = (item.content ?? '').trim();
        if (!snippet) emptySnippetCount += 1;

        results.push({
          url: rawUrl,
          title: (item.title ?? '').trim(),
          snippet,
          score: typeof item.score === 'number' ? item.score : null,
          rank: results.length + 1,
          publishedDate: item.publishedDate ?? null,
        });
      }

      if (unresponsiveEngines.length > 0) {
        logger.warn(
          {
            provider: 'searxng',
            query: req.query.slice(0, 80),
            returnedCount: results.length,
            unresponsiveEngines,
          },
          'SearXNG reported unresponsive upstream engines',
        );
      }

      // If upstream engines were throttled/CAPTCHA'd and zero results returned, surface an honest retryable error
      if (results.length === 0 && unresponsiveEngines.length > 0) {
        const serialized = JSON.stringify(unresponsiveEngines).toLowerCase();
        const throttled =
          serialized.includes('captcha') ||
          serialized.includes('too many') ||
          serialized.includes('429') ||
          serialized.includes('suspend') ||
          serialized.includes('rate');
        throw new ProviderError({
          kind: throttled ? 'RATE_LIMITED' : 'UPSTREAM_ERROR',
          message: throttled
            ? 'SearXNG upstream engines reported rate limiting or CAPTCHA; retry later without bypassing limits'
            : 'SearXNG returned zero results with unresponsive upstream engines',
          retryable: true,
          retryAfterMs: throttled ? 30_000 : 10_000,
        });
      }

      const result: SearchResult = {
        provider: this.name,
        results,
        raw: {
          provider: this.name,
          query: data.query ?? req.query,
          language: lang,
          enginesUsed: Array.from(enginesUsed),
          unresponsiveEngines,
          diagnostics: {
            rawResultCount: rawResults.length,
            validUrlCount: results.length,
            duplicateUrlsDropped,
            invalidUrlsDropped,
            uniqueDomainCount: uniqueDomains.size,
            emptySnippetCount,
            unresponsiveEngineCount: unresponsiveEngines.length,
          },
        },
        latencyMs: Date.now() - started,
        creditsUsed: 1,
        cacheHit: false,
      };

      // 3. Cache non-empty results in Redis for 24h
      if (results.length > 0 && !this.skipCache && env.NODE_ENV !== 'test') {
        try {
          await getRedis().set(cacheKey, JSON.stringify(result), 'EX', env.SEARXNG_CACHE_TTL_SECONDS);
        } catch {
          // Best-effort cache write
        }
      }

      return result;
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new ProviderError({
          kind: 'TIMEOUT',
          message: `SearXNG search timed out after ${timeoutMs}ms`,
          retryable: true,
        });
      }
      throw new ProviderError({
        kind: 'NETWORK',
        message: err instanceof Error ? err.message : 'SearXNG network failure',
        retryable: true,
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
