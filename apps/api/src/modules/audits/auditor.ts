import * as cheerio from 'cheerio';
import robotsParser from 'robots-parser';
import type { AuditCategory, AuditSeverity } from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { sha256Hex } from '../../lib/crypto.js';
import { validateOutboundUrl } from '../../lib/ssrf-guard.js';

export interface PageAuditFinding {
  code: string;
  category: AuditCategory;
  severity: AuditSeverity;
  message: string;
  recommendation: string;
  evidence: Record<string, unknown>;
}

export interface AuditedPageData {
  url: string;
  statusCode: number;
  contentType: string;
  depth: number;
  title: string;
  metaDescription: string;
  h1Count: number;
  headings: Array<{ level: number; text: string }>;
  wordCount: number;
  jsonldTypes: string[];
  internalLinksOut: number;
  lastModified: string | null;
  contentHash: string;
  textExcerpt: string;
  discoveredLinks: string[];
  findings: PageAuditFinding[];
}

const GEO_JSONLD_TYPES = new Set([
  'Organization',
  'Product',
  'SoftwareApplication',
  'FAQPage',
  'HowTo',
  'Article',
  'BlogPosting',
  'Review',
  'BreadcrumbList',
]);

/**
 * Pure HTML analyzer for P0 basic structured website GEO audit.
 * Evaluates metadata, heading hierarchy, word count, JSON-LD structured data,
 * Open Graph, basic freshness indicators, and basic outbound links.
 */
export function analyzeHtmlPage(params: {
  url: string;
  statusCode: number;
  contentType: string;
  depth: number;
  html: string;
  lastModifiedHeader: string | null;
  brandName: string;
  allowedHost: string;
}): AuditedPageData {
  const $ = cheerio.load(params.html);
  const findings: PageAuditFinding[] = [];

  const title = $('title').first().text().trim();
  const metaDescription = $('meta[name="description"]').attr('content')?.trim() ?? '';
  const canonical = $('link[rel="canonical"]').attr('href')?.trim() ?? '';
  const robotsMeta = $('meta[name="robots"]').attr('content')?.toLowerCase() ?? '';
  const lang = $('html').attr('lang')?.trim() ?? '';
  const ogTitle = $('meta[property="og:title"]').attr('content')?.trim() ?? '';
  const articleModified = $('meta[property="article:modified_time"]').attr('content')?.trim() ?? null;

  // Headings
  const headings: Array<{ level: number; text: string }> = [];
  $('h1, h2, h3, h4').each((_i, el) => {
    const tag = el.tagName.toLowerCase();
    const level = Number(tag.slice(1));
    const text = $(el).text().trim().slice(0, 200);
    if (text) headings.push({ level, text });
  });
  const h1Count = headings.filter((h) => h.level === 1).length;

  // JSON-LD structured data
  const jsonldTypes: string[] = [];
  let jsonldModified: string | null = null;
  let invalidJsonLdCount = 0;
  $('script[type="application/ld+json"]').each((_i, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>;
          const t = rec['@type'];
          if (typeof t === 'string') jsonldTypes.push(t);
          else if (Array.isArray(t)) t.forEach((v) => typeof v === 'string' && jsonldTypes.push(v));
          if (typeof rec.dateModified === 'string' && !jsonldModified) {
            jsonldModified = rec.dateModified;
          }
        }
      }
    } catch {
      invalidJsonLdCount += 1;
    }
  });

  // Extract same-host internal links (basic outbound count + BFS discovery)
  const discoveredLinks: string[] = [];
  const seenLinks = new Set<string>();
  $('a[href]').each((_i, el) => {
    const href = $(el).attr('href')?.trim();
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('javascript:')) {
      return;
    }
    try {
      const resolved = new URL(href, params.url);
      resolved.hash = '';
      if (
        (resolved.protocol === 'http:' || resolved.protocol === 'https:') &&
        resolved.hostname.toLowerCase() === params.allowedHost.toLowerCase()
      ) {
        const clean = resolved.toString();
        if (!seenLinks.has(clean)) {
          seenLinks.add(clean);
          discoveredLinks.push(clean);
        }
      }
    } catch {
      // ignore invalid href
    }
  });

  // Visible text & word count
  $('script, style, noscript').remove();
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  const words = bodyText ? bodyText.split(' ').filter(Boolean) : [];
  const wordCount = words.length;
  const lastModified = jsonldModified ?? articleModified ?? params.lastModifiedHeader ?? null;

  // --- Rule checks ---
  if (params.statusCode >= 400) {
    findings.push({
      code: 'HTTP_ERROR_STATUS',
      category: 'TECHNICAL',
      severity: 'HIGH',
      message: `Page returned HTTP ${params.statusCode}`,
      recommendation: 'Resolve broken URLs or return proper 301 redirects to canonical pages.',
      evidence: { statusCode: params.statusCode },
    });
  }

  if (robotsMeta.includes('noindex')) {
    findings.push({
      code: 'META_NOINDEX',
      category: 'TECHNICAL',
      severity: 'HIGH',
      message: 'Page has a noindex directive in meta robots',
      recommendation: 'Remove noindex if this page should be discoverable by search and AI crawlers.',
      evidence: { robotsMeta },
    });
  }

  if (!title) {
    findings.push({
      code: 'MISSING_TITLE',
      category: 'TECHNICAL',
      severity: 'HIGH',
      message: 'Missing <title> tag',
      recommendation: 'Add a concise, descriptive <title> (10–65 characters).',
      evidence: {},
    });
  } else if (title.length < 10 || title.length > 65) {
    findings.push({
      code: 'TITLE_LENGTH',
      category: 'TECHNICAL',
      severity: 'LOW',
      message: `Title length is ${title.length} characters (recommended 10–65)`,
      recommendation: 'Keep titles clear and within 10–65 characters.',
      evidence: { title, length: title.length },
    });
  }

  if (!metaDescription) {
    findings.push({
      code: 'MISSING_META_DESCRIPTION',
      category: 'TECHNICAL',
      severity: 'MEDIUM',
      message: 'Missing meta description',
      recommendation: 'Add a factual 50–160 character meta description summarizing the page.',
      evidence: {},
    });
  } else if (metaDescription.length < 50 || metaDescription.length > 160) {
    findings.push({
      code: 'META_DESCRIPTION_LENGTH',
      category: 'TECHNICAL',
      severity: 'LOW',
      message: `Meta description is ${metaDescription.length} characters (recommended 50–160)`,
      recommendation: 'Adjust meta description length to 50–160 characters.',
      evidence: { length: metaDescription.length },
    });
  }

  if (!canonical) {
    findings.push({
      code: 'MISSING_CANONICAL',
      category: 'TECHNICAL',
      severity: 'LOW',
      message: 'Missing rel=canonical link tag',
      recommendation: 'Specify a self-referencing canonical URL to avoid duplicate-URL ambiguity.',
      evidence: {},
    });
  }

  if (!lang) {
    findings.push({
      code: 'MISSING_HTML_LANG',
      category: 'TECHNICAL',
      severity: 'LOW',
      message: 'Missing lang attribute on <html>',
      recommendation: 'Add a valid BCP-47 lang attribute (e.g., lang="en").',
      evidence: {},
    });
  }

  if (h1Count === 0) {
    findings.push({
      code: 'MISSING_H1',
      category: 'CONTENT',
      severity: 'MEDIUM',
      message: 'Page has no H1 heading',
      recommendation: 'Include a single clear H1 heading describing the primary topic.',
      evidence: {},
    });
  } else if (h1Count > 1) {
    findings.push({
      code: 'MULTIPLE_H1',
      category: 'CONTENT',
      severity: 'LOW',
      message: `Page has ${h1Count} H1 headings`,
      recommendation: 'Use a single H1 and structure sub-sections with H2/H3.',
      evidence: { h1Count },
    });
  }

  if (wordCount < 300) {
    findings.push({
      code: 'THIN_CONTENT',
      category: 'CONTENT',
      severity: 'MEDIUM',
      message: `Low extracted word count (${wordCount} words)`,
      recommendation:
        'Expand factual page content, or verify whether key content requires client-side JavaScript rendering (not executed by static crawlers).',
      evidence: { wordCount },
    });
  }

  if (invalidJsonLdCount > 0) {
    findings.push({
      code: 'INVALID_JSONLD',
      category: 'STRUCTURED_DATA',
      severity: 'HIGH',
      message: `Found ${invalidJsonLdCount} invalid JSON-LD script block(s)`,
      recommendation: 'Fix JSON syntax errors in application/ld+json blocks.',
      evidence: { invalidJsonLdCount },
    });
  }

  if (jsonldTypes.length === 0) {
    findings.push({
      code: 'MISSING_STRUCTURED_DATA',
      category: 'STRUCTURED_DATA',
      severity: 'MEDIUM',
      message: 'No JSON-LD structured data detected',
      recommendation:
        'Add relevant Schema.org JSON-LD (e.g. Organization, Product, FAQPage, Article) to improve machine readability.',
      evidence: {},
    });
  } else if (!jsonldTypes.some((t) => GEO_JSONLD_TYPES.has(t))) {
    findings.push({
      code: 'LIMITED_SCHEMA_TYPES',
      category: 'STRUCTURED_DATA',
      severity: 'INFO',
      message: `Detected JSON-LD types (${jsonldTypes.join(', ')}) without Organization/Product/FAQPage/Article`,
      recommendation: 'Consider adding Organization, Product, or FAQPage schema where accurate.',
      evidence: { jsonldTypes },
    });
  }

  if (!ogTitle) {
    findings.push({
      code: 'MISSING_OPEN_GRAPH',
      category: 'STRUCTURED_DATA',
      severity: 'LOW',
      message: 'Missing Open Graph og:title metadata',
      recommendation: 'Add og:title and og:description tags for consistent link previews.',
      evidence: {},
    });
  }

  if (!lastModified) {
    findings.push({
      code: 'MISSING_FRESHNESS_SIGNAL',
      category: 'FRESHNESS',
      severity: 'LOW',
      message: 'No page modification date signal found (dateModified / article:modified_time / Last-Modified)',
      recommendation: 'Expose accurate dateModified in JSON-LD or Last-Modified headers for content freshness.',
      evidence: {},
    });
  }

  if (params.brandName && !bodyText.toLowerCase().includes(params.brandName.toLowerCase())) {
    findings.push({
      code: 'BRAND_NAME_ABSENT',
      category: 'CONTENT',
      severity: 'INFO',
      message: `Primary brand name "${params.brandName}" not found in visible body text`,
      recommendation: 'Ensure key landing pages clearly state the brand name in plain text.',
      evidence: { brandName: params.brandName },
    });
  }

  return {
    url: params.url,
    statusCode: params.statusCode,
    contentType: params.contentType,
    depth: params.depth,
    title,
    metaDescription,
    h1Count,
    headings: headings.slice(0, 30),
    wordCount,
    jsonldTypes: Array.from(new Set(jsonldTypes)),
    internalLinksOut: discoveredLinks.length,
    lastModified,
    contentHash: sha256Hex(bodyText),
    textExcerpt: bodyText.slice(0, 500),
    discoveredLinks,
    findings,
  };
}

/**
 * Fetches a single URL with manual redirect validation (max 3 hops),
 * SSRF guard on every hop, content-type allow-list, and byte cap.
 */
async function safeFetchText(
  rawUrl: string,
  allowedDomains: readonly string[],
  allowedContentTypes: readonly string[],
): Promise<{ status: number; contentType: string; lastModified: string | null; text: string; finalUrl: string }> {
  const env = getEnv();
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= 3; hop += 1) {
    await validateOutboundUrl(currentUrl, allowedDomains);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), env.CRAWLER_TIMEOUT_MS);
    try {
      const res = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': env.CRAWLER_USER_AGENT },
        signal: controller.signal,
      });

      if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location');
        if (!location) break;
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!allowedContentTypes.some((ct) => contentType.includes(ct))) {
        throw new Error(`Disallowed content-type: ${contentType}`);
      }

      const reader = res.body?.getReader();
      if (!reader) {
        return {
          status: res.status,
          contentType,
          lastModified: res.headers.get('last-modified'),
          text: '',
          finalUrl: currentUrl,
        };
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > env.CRAWLER_MAX_BYTES) {
          await reader.cancel();
          throw new Error(`Response exceeded max size (${env.CRAWLER_MAX_BYTES} bytes)`);
        }
        chunks.push(value);
      }

      const buf = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      return {
        status: res.status,
        contentType,
        lastModified: res.headers.get('last-modified'),
        text: buf.toString('utf8'),
        finalUrl: currentUrl,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Exceeded maximum redirect limit (3)');
}

/**
 * Runs a safe, bounded BFS + sitemap website audit for a registered brand domain.
 */
export async function crawlSiteBasic(params: {
  rootUrl: string;
  brandName: string;
  allowedDomains: readonly string[];
  maxPages: number;
}): Promise<{
  pages: AuditedPageData[];
  skipped: { robots: number; errors: number };
}> {
  const env = getEnv();
  const rootParsed = new URL(params.rootUrl);
  const rootHost = rootParsed.hostname.toLowerCase();
  const robotsUrl = `${rootParsed.protocol}//${rootParsed.host}/robots.txt`;

  let robots: ReturnType<typeof robotsParser> | null = null;
  const sitemapUrls: string[] = [];

  try {
    const robotsRes = await safeFetchText(robotsUrl, params.allowedDomains, ['text/plain']);
    if (robotsRes.status < 400) {
      robots = robotsParser(robotsUrl, robotsRes.text);
      sitemapUrls.push(...robots.getSitemaps());
    }
  } catch {
    // robots.txt optional
  }

  if (sitemapUrls.length === 0) {
    sitemapUrls.push(`${rootParsed.protocol}//${rootParsed.host}/sitemap.xml`);
  }

  const queue: Array<{ url: string; depth: number }> = [{ url: params.rootUrl, depth: 0 }];
  const queuedSet = new Set<string>([params.rootUrl]);

  // Discover URLs from sitemap (up to 2 sitemaps for P0)
  for (const smUrl of sitemapUrls.slice(0, 2)) {
    try {
      const smRes = await safeFetchText(smUrl, params.allowedDomains, ['xml', 'text/plain']);
      if (smRes.status < 400) {
        const locs = Array.from(smRes.text.matchAll(/<loc>([^<]+)<\/loc>/gi)).map((m) => m[1]!.trim());
        for (const loc of locs) {
          if (queue.length >= params.maxPages * 2) break;
          try {
            const u = new URL(loc);
            if (u.hostname.toLowerCase() === rootHost && !queuedSet.has(loc)) {
              queuedSet.add(loc);
              queue.push({ url: loc, depth: 1 });
            }
          } catch {
            // skip
          }
        }
      }
    } catch {
      // sitemap optional
    }
  }

  const pages: AuditedPageData[] = [];
  const skipped = { robots: 0, errors: 0 };

  while (queue.length > 0 && pages.length < params.maxPages) {
    const next = queue.shift()!;
    if (robots && robots.isAllowed(next.url, env.CRAWLER_USER_AGENT) === false) {
      skipped.robots += 1;
      continue;
    }

    try {
      const fetched = await safeFetchText(next.url, params.allowedDomains, [
        'text/html',
        'application/xhtml+xml',
      ]);
      const analyzed = analyzeHtmlPage({
        url: fetched.finalUrl,
        statusCode: fetched.status,
        contentType: fetched.contentType,
        depth: next.depth,
        html: fetched.text,
        lastModifiedHeader: fetched.lastModified,
        brandName: params.brandName,
        allowedHost: rootHost,
      });
      pages.push(analyzed);

      for (const link of analyzed.discoveredLinks) {
        if (!queuedSet.has(link) && queuedSet.size < params.maxPages * 3) {
          queuedSet.add(link);
          queue.push({ url: link, depth: next.depth + 1 });
        }
      }

      // Polite 1 req/s pacing when crawling multiple pages
      if (queue.length > 0 && pages.length < params.maxPages) {
        await new Promise((r) => setTimeout(r, 1000));
      }
    } catch {
      skipped.errors += 1;
    }
  }

  return { pages, skipped };
}
