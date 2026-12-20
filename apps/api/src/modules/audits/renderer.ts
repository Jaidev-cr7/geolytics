import ipaddr from 'ipaddr.js';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { getEnv } from '../../config/env.js';
import { AppError } from '../../lib/errors.js';
import { pinnedFetch, validateOutboundUrl } from '../../lib/ssrf-guard.js';

export interface RendererPolicyDecision {
  allow: boolean;
  reason?: string;
}

export interface RenderPageOptions {
  url: string;
  allowedDomains: readonly string[];
  timeoutMs?: number;
  maxBytes?: number;
  maxRequests?: number;
  userAgent?: string;
}

export interface RenderedPageResult {
  html: string;
  finalUrl: string;
  statusCode: number;
  requestsMade: number;
  requestsBlocked: number;
  bytesTransferred: number;
}

const ALLOWED_RESOURCE_TYPES = new Set(['document', 'script', 'xhr', 'fetch', 'stylesheet']);

const BLOCKED_RESOURCE_TYPES = new Set([
  'websocket',
  'eventsource',
  'media',
  'download',
  'font',
  'image',
  'manifest',
  'ping',
  'beacon',
  'object',
  'texttrack',
  'cspviolationreport',
  'other',
]);

const BLOCKED_DOWNLOAD_EXTENSIONS = /\.(zip|tar|gz|tgz|bz2|7z|rar|exe|msi|dmg|pkg|deb|rpm|iso|bin|pdf|mp4|mov|avi|mkv|webm|mp3|wav|flac|ogg)$/i;

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailers',
  'transfer-encoding',
  'upgrade',
  'content-encoding',
  'content-length',
  'set-cookie',
]);

export const RENDERER_DEFAULT_MAX_REQUESTS = 50;

/**
 * Pure request-policy evaluator for the isolated headless browser renderer.
 * Checks scheme, resource type, credentials, port, IP literals, local/internal hosts,
 * download extensions, and registered domain allowlist without launching Chromium.
 */
export function evaluateRendererRequestPolicy(
  rawUrl: string,
  resourceType: string,
  allowedDomains: readonly string[],
): RendererPolicyDecision {
  const normalizedType = resourceType.trim().toLowerCase();

  if (normalizedType === 'websocket' || normalizedType === 'eventsource') {
    return { allow: false, reason: `Blocked real-time transport resource type: ${normalizedType}` };
  }

  if (normalizedType === 'media' || normalizedType === 'download') {
    return { allow: false, reason: `Blocked media/download resource type: ${normalizedType}` };
  }

  if (!ALLOWED_RESOURCE_TYPES.has(normalizedType) || BLOCKED_RESOURCE_TYPES.has(normalizedType)) {
    return { allow: false, reason: `Disallowed resource type: ${normalizedType || 'unknown'}` };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allow: false, reason: 'Malformed URL' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allow: false, reason: `Disallowed URL scheme: ${parsed.protocol}` };
  }

  if (parsed.username || parsed.password) {
    return { allow: false, reason: 'Credentials in URL are not permitted' };
  }

  if (parsed.port && parsed.port !== '80' && parsed.port !== '443') {
    return { allow: false, reason: `Disallowed port: ${parsed.port}` };
  }

  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  if (ipaddr.isValid(hostname) || /^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    return { allow: false, reason: 'Direct IP addresses are not permitted' };
  }

  if (
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    return { allow: false, reason: 'Local/internal hostnames are not permitted' };
  }

  const domainAllowed = allowedDomains.some((d) => {
    const clean = d.trim().toLowerCase();
    return clean.length > 0 && (hostname === clean || hostname.endsWith(`.${clean}`));
  });
  if (!domainAllowed) {
    return { allow: false, reason: `Host "${hostname}" is not in allowed domains` };
  }

  if (BLOCKED_DOWNLOAD_EXTENSIONS.test(parsed.pathname)) {
    return { allow: false, reason: `Blocked media/download URL path: ${parsed.pathname}` };
  }

  return { allow: true };
}

async function readBoundedResponseBuffer(
  body: ReadableStream<Uint8Array> | null,
  remainingBytes: number,
): Promise<Buffer> {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > remainingBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`Renderer exceeded total byte cap (${remainingBytes} bytes remaining)`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

async function renderViaRemoteService(
  serviceUrl: string,
  options: Required<RenderPageOptions>,
): Promise<RenderedPageResult> {
  const endpoint = `${serviceUrl.replace(/\/$/, '')}/render`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs + 3000);

  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url: options.url,
        allowedDomains: options.allowedDomains,
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxBytes,
        maxRequests: options.maxRequests,
        userAgent: options.userAgent,
      }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new AppError(
        502,
        'RENDERER_SERVICE_ERROR',
        `Remote renderer service failed with HTTP ${res.status}: ${body.slice(0, 200)}`,
      );
    }

    const payload = (await res.json()) as Partial<RenderedPageResult>;
    if (typeof payload.html !== 'string') {
      throw new AppError(502, 'RENDERER_SERVICE_ERROR', 'Remote renderer returned invalid payload');
    }

    return {
      html: payload.html,
      finalUrl: typeof payload.finalUrl === 'string' ? payload.finalUrl : options.url,
      statusCode: typeof payload.statusCode === 'number' ? payload.statusCode : 200,
      requestsMade: typeof payload.requestsMade === 'number' ? payload.requestsMade : 1,
      requestsBlocked: typeof payload.requestsBlocked === 'number' ? payload.requestsBlocked : 0,
      bytesTransferred:
        typeof payload.bytesTransferred === 'number'
          ? payload.bytesTransferred
          : Buffer.byteLength(payload.html, 'utf8'),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Renders a public webpage in an isolated headless Chromium context with strict
 * request interception, SSRF/DNS-pinning enforcement, request/byte caps, blocked
 * service workers, disabled downloads, and cleared cookies/storage.
 */
export async function renderPageWithPlaywright(
  options: RenderPageOptions,
): Promise<RenderedPageResult> {
  const env = getEnv();
  if (!env.AUDIT_JS_RENDER_ENABLED) {
    throw new AppError(
      400,
      'JS_RENDER_DISABLED',
      'JavaScript rendering is disabled (set AUDIT_JS_RENDER_ENABLED=true to enable JS_RENDERED audits)',
    );
  }

  // Validate initial target URL before starting a browser or delegating
  await validateOutboundUrl(options.url, options.allowedDomains);

  const resolvedOptions: Required<RenderPageOptions> = {
    url: options.url,
    allowedDomains: options.allowedDomains,
    timeoutMs: options.timeoutMs ?? env.CRAWLER_TIMEOUT_MS,
    maxBytes: options.maxBytes ?? env.CRAWLER_MAX_BYTES,
    maxRequests: options.maxRequests ?? RENDERER_DEFAULT_MAX_REQUESTS,
    userAgent: options.userAgent ?? env.CRAWLER_USER_AGENT,
  };

  const remoteServiceUrl = env.RENDERER_SERVICE_URL.trim();
  if (
    remoteServiceUrl.startsWith('http://') ||
    remoteServiceUrl.startsWith('https://')
  ) {
    return renderViaRemoteService(remoteServiceUrl, resolvedOptions);
  }

  const { chromium } = await import('playwright-core');
  let browser: Browser | null = null;
  let context: BrowserContext | null = null;
  let page: Page | null = null;

  let requestsMade = 0;
  let requestsBlocked = 0;
  let bytesTransferred = 0;

  try {
    browser =
      remoteServiceUrl.startsWith('ws://') || remoteServiceUrl.startsWith('wss://')
        ? await chromium.connect(remoteServiceUrl, {
            timeout: resolvedOptions.timeoutMs,
          })
        : await chromium.launch({
            headless: true,
            args: [
              '--no-sandbox',
              '--disable-setuid-sandbox',
              '--disable-dev-shm-usage',
              '--disable-gpu',
              '--disable-extensions',
              '--disable-background-networking',
              '--disable-sync',
            ],
          });

    context = await browser.newContext({
      userAgent: resolvedOptions.userAgent,
      javaScriptEnabled: true,
      acceptDownloads: false,
      serviceWorkers: 'block',
      ignoreHTTPSErrors: false,
      bypassCSP: false,
    });
    await context.clearCookies();

    page = await context.newPage();
    page.setDefaultTimeout(resolvedOptions.timeoutMs);
    page.setDefaultNavigationTimeout(resolvedOptions.timeoutMs);

    await page.route('**/*', async (route: Route) => {
      const req = route.request();
      const reqUrl = req.url();
      const reqType = req.resourceType();

      if (requestsMade >= resolvedOptions.maxRequests) {
        requestsBlocked += 1;
        await route.abort('failed');
        return;
      }

      if (bytesTransferred >= resolvedOptions.maxBytes) {
        requestsBlocked += 1;
        await route.abort('failed');
        return;
      }

      const policy = evaluateRendererRequestPolicy(
        reqUrl,
        reqType,
        resolvedOptions.allowedDomains,
      );
      if (!policy.allow) {
        requestsBlocked += 1;
        await route.abort('blockedbyclient');
        return;
      }

      let validated;
      try {
        validated = await validateOutboundUrl(reqUrl, resolvedOptions.allowedDomains);
      } catch {
        requestsBlocked += 1;
        await route.abort('blockedbyclient');
        return;
      }

      requestsMade += 1;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), resolvedOptions.timeoutMs);
      let closeDispatcher: (() => Promise<void>) | null = null;

      try {
        // Strictly public request: never forward cookies or authorization headers
        const method = req.method().toUpperCase();
        if (method !== 'GET' && method !== 'HEAD') {
          requestsBlocked += 1;
          await route.abort('blockedbyclient');
          return;
        }

        const { res, close } = await pinnedFetch(
          validated,
          {
            method,
            headers: {
              'User-Agent': resolvedOptions.userAgent,
              Accept: req.headers().accept ?? '*/*',
            },
            signal: controller.signal,
          },
          resolvedOptions.timeoutMs,
        );
        closeDispatcher = close;

        const remainingBytes = Math.max(0, resolvedOptions.maxBytes - bytesTransferred);
        const bodyBuf = await readBoundedResponseBuffer(
          res.body as ReadableStream<Uint8Array> | null,
          remainingBytes,
        );
        bytesTransferred += bodyBuf.byteLength;

        const safeHeaders: Record<string, string> = {};
        res.headers.forEach((value, key) => {
          if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase())) {
            safeHeaders[key] = value;
          }
        });

        await route.fulfill({
          status: res.status,
          headers: safeHeaders,
          body: bodyBuf,
        });
      } catch {
        requestsBlocked += 1;
        await route.abort('failed').catch(() => {});
      } finally {
        clearTimeout(timer);
        if (closeDispatcher) {
          await closeDispatcher();
        }
      }
    });

    const navResponse = await page.goto(resolvedOptions.url, {
      waitUntil: 'domcontentloaded',
      timeout: resolvedOptions.timeoutMs,
    });

    // Allow client-side hydration to settle briefly within the timeout budget
    await page
      .waitForLoadState('networkidle', {
        timeout: Math.min(3000, Math.max(500, Math.floor(resolvedOptions.timeoutMs / 3))),
      })
      .catch(() => {});

    // Clear any client-side storage created during render
    await page
      .evaluate(() => {
        try {
          const g = globalThis as unknown as {
            localStorage?: { clear(): void };
            sessionStorage?: { clear(): void };
          };
          g.localStorage?.clear();
          g.sessionStorage?.clear();
        } catch {
          // ignore storage access errors
        }
      })
      .catch(() => {});
    await context.clearCookies().catch(() => {});

    const html = await page.content();
    const finalUrl = page.url();
    const statusCode = navResponse?.status() ?? 200;

    return {
      html,
      finalUrl,
      statusCode,
      requestsMade,
      requestsBlocked,
      bytesTransferred,
    };
  } finally {
    if (page) await page.close().catch(() => {});
    if (context) await context.close().catch(() => {});
    if (browser) await browser.close().catch(() => {});
  }
}
