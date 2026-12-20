import * as cheerio from 'cheerio';
import robotsParser from 'robots-parser';
import type {
  AuditCategory,
  AuditSeverity,
  AuditTargetKind,
  FindingAssertion,
  RenderMode,
} from '@geolytics/shared';
import { getEnv } from '../../config/env.js';
import { sha256Hex } from '../../lib/crypto.js';
import { AppError } from '../../lib/errors.js';
import { pinnedFetch, validateOutboundUrl } from '../../lib/ssrf-guard.js';
import {
  renderPageWithPlaywright,
  type RenderedPageResult,
  type RenderPageOptions,
} from './renderer.js';

export interface SchemaValidationError {
  blockIndex: number;
  type: string | null;
  code: 'INVALID_JSON' | 'MISSING_CONTEXT' | 'MISSING_TYPE' | 'MISSING_REQUIRED_PROPERTY';
  property?: string;
  message: string;
}

export interface PageAuditFinding {
  code: string;
  category: AuditCategory;
  severity: AuditSeverity;
  assertionType: FindingAssertion;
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
  canonicalUrl: string | null;
  h1Count: number;
  headings: Array<{ level: number; text: string }>;
  wordCount: number;
  rawWordCount: number | null;
  rawVsRenderedWordDelta: number | null;
  jsonldTypes: string[];
  schemaErrors: SchemaValidationError[];
  internalLinksOut: number;
  internalLinksIn: number;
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

const SCHEMA_REQUIRED_PROPERTIES: Record<string, readonly string[]> = {
  Organization: ['name', 'url'],
  Product: ['name', 'description'],
  SoftwareApplication: ['name', 'applicationCategory'],
  FAQPage: ['mainEntity'],
  Article: ['headline', 'author', 'datePublished'],
  BlogPosting: ['headline', 'author', 'datePublished'],
  BreadcrumbList: ['itemListElement'],
};

const MAX_REDIRECT_HOPS = 3;

export function normalizeAuditUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  parsed.hash = '';
  parsed.hostname = parsed.hostname.toLowerCase();
  if (
    (parsed.protocol === 'http:' && parsed.port === '80') ||
    (parsed.protocol === 'https:' && parsed.port === '443')
  ) {
    parsed.port = '';
  }
  if (parsed.pathname.length > 1 && parsed.pathname.endsWith('/')) {
    parsed.pathname = parsed.pathname.replace(/\/+$/, '');
  }
  return parsed.toString();
}

export function extractVisibleWordCount(html: string): number {
  const $ = cheerio.load(html);
  $('script, style, noscript').remove();
  const bodyText = $('body').text().replace(/\s+/g, ' ').trim();
  return bodyText ? bodyText.split(' ').filter(Boolean).length : 0;
}

function hasValidJsonLdContext(context: unknown): boolean {
  if (typeof context === 'string') {
    return context.trim().length > 0;
  }
  if (Array.isArray(context)) {
    return context.some((entry) => hasValidJsonLdContext(entry));
  }
  if (context && typeof context === 'object') {
    return Object.keys(context as Record<string, unknown>).length > 0;
  }
  return false;
}

function hasNonEmptyProperty(rec: Record<string, unknown>, prop: string): boolean {
  const val = rec[prop];
  if (val === undefined || val === null) return false;
  if (typeof val === 'string') return val.trim().length > 0;
  if (Array.isArray(val)) return val.length > 0;
  if (typeof val === 'object') return Object.keys(val as Record<string, unknown>).length > 0;
  return true;
}

function validateJsonLdNode(
  rec: Record<string, unknown>,
  blockIndex: number,
  inheritedContext: unknown,
  jsonldTypes: string[],
  schemaErrors: SchemaValidationError[],
  onDateModified: (val: string) => void,
): void {
  const effectiveContext = rec['@context'] ?? inheritedContext;
  const rawType = rec['@type'];
  const types: string[] = [];

  if (typeof rawType === 'string' && rawType.trim()) {
    types.push(rawType.trim());
  } else if (Array.isArray(rawType)) {
    for (const v of rawType) {
      if (typeof v === 'string' && v.trim()) {
        types.push(v.trim());
      }
    }
  }

  for (const t of types) {
    jsonldTypes.push(t);
  }

  if (typeof rec.dateModified === 'string' && rec.dateModified.trim()) {
    onDateModified(rec.dateModified.trim());
  }

  if (!hasValidJsonLdContext(effectiveContext)) {
    schemaErrors.push({
      blockIndex,
      type: types[0] ?? null,
      code: 'MISSING_CONTEXT',
      property: '@context',
      message: 'JSON-LD object is missing "@context" (expected "https://schema.org")',
    });
  }

  if (types.length === 0) {
    schemaErrors.push({
      blockIndex,
      type: null,
      code: 'MISSING_TYPE',
      property: '@type',
      message: 'JSON-LD object is missing "@type"',
    });
    return;
  }

  for (const t of types) {
    const requiredProps = SCHEMA_REQUIRED_PROPERTIES[t];
    if (!requiredProps) continue;
    for (const prop of requiredProps) {
      if (!hasNonEmptyProperty(rec, prop)) {
        schemaErrors.push({
          blockIndex,
          type: t,
          code: 'MISSING_REQUIRED_PROPERTY',
          property: prop,
          message: `JSON-LD "${t}" is missing required property "${prop}"`,
        });
      }
    }
  }
}

/**
 * Pure HTML analyzer for structured website GEO audits.
 * Evaluates metadata, canonical URL alignment, heading hierarchy, word count,
 * static-vs-rendered JS word delta, JSON-LD Schema.org validation, Open Graph,
 * freshness indicators, and internal link extraction.
 * Every finding carries an explicit `assertionType` (OBSERVED | RECOMMENDATION | INFERRED).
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
  rawWordCount?: number | null;
}): AuditedPageData {
  const $ = cheerio.load(params.html);
  const findings: PageAuditFinding[] = [];

  const title = $('title').first().text().trim();
  const metaDescription = $('meta[name="description"]').attr('content')?.trim() ?? '';
  const canonicalRaw = $('link[rel="canonical"]').attr('href')?.trim() ?? '';
  const robotsMeta = $('meta[name="robots"]').attr('content')?.toLowerCase() ?? '';
  const lang = $('html').attr('lang')?.trim() ?? '';
  const ogTitle = $('meta[property="og:title"]').attr('content')?.trim() ?? '';
  const articleModified = $('meta[property="article:modified_time"]').attr('content')?.trim() ?? null;

  // Canonical URL extraction & validation
  let canonicalUrl: string | null = null;
  if (!canonicalRaw) {
    findings.push({
      code: 'MISSING_CANONICAL',
      category: 'TECHNICAL',
      severity: 'LOW',
      assertionType: 'OBSERVED',
      message: 'Missing rel=canonical link tag',
      recommendation: 'Specify a self-referencing canonical URL to avoid duplicate-URL ambiguity.',
      evidence: {},
    });
  } else {
    try {
      const resolvedCanonical = new URL(canonicalRaw, params.url);
      if (resolvedCanonical.protocol !== 'http:' && resolvedCanonical.protocol !== 'https:') {
        throw new Error('Non-HTTP canonical URL');
      }
      canonicalUrl = resolvedCanonical.toString();

      const pageParsed = new URL(params.url);
      const normalizedPage = normalizeAuditUrl(params.url);
      const normalizedCanonical = normalizeAuditUrl(canonicalUrl);

      if (resolvedCanonical.hostname.toLowerCase() !== pageParsed.hostname.toLowerCase()) {
        findings.push({
          code: 'CROSS_DOMAIN_CANONICAL',
          category: 'TECHNICAL',
          severity: 'MEDIUM',
          assertionType: 'OBSERVED',
          message: `Canonical URL points to a different domain (${resolvedCanonical.hostname})`,
          recommendation:
            'Verify whether cross-domain canonicalization is intentional; search and AI crawlers may attribute content to the canonical host instead.',
          evidence: {
            pageUrl: params.url,
            canonicalUrl,
            canonicalHost: resolvedCanonical.hostname.toLowerCase(),
          },
        });
      } else if (normalizedCanonical !== normalizedPage) {
        findings.push({
          code: 'NON_SELF_CANONICAL',
          category: 'TECHNICAL',
          severity: 'LOW',
          assertionType: 'OBSERVED',
          message: `Canonical URL (${canonicalUrl}) differs from the crawled page URL`,
          recommendation:
            'Confirm whether this page is an intentional duplicate or should declare a self-referencing canonical URL.',
          evidence: {
            pageUrl: params.url,
            canonicalUrl,
          },
        });
      }
    } catch {
      canonicalUrl = canonicalRaw;
      findings.push({
        code: 'INVALID_CANONICAL',
        category: 'TECHNICAL',
        severity: 'MEDIUM',
        assertionType: 'OBSERVED',
        message: `Invalid rel=canonical URL "${canonicalRaw}"`,
        recommendation: 'Provide an absolute, valid http(s) canonical URL.',
        evidence: { canonicalRaw },
      });
    }
  }

  // Headings (H1-H6) & hierarchy analysis
  const headings: Array<{ level: number; text: string }> = [];
  $('h1, h2, h3, h4, h5, h6').each((_i, el) => {
    const tag = el.tagName.toLowerCase();
    const level = Number(tag.slice(1));
    const text = $(el).text().trim().slice(0, 200);
    if (text) headings.push({ level, text });
  });
  const h1Count = headings.filter((h) => h.level === 1).length;

  const skippedTransitions: Array<{ from: number; to: number; heading: string }> = [];
  for (let i = 1; i < headings.length; i += 1) {
    const prev = headings[i - 1]!;
    const curr = headings[i]!;
    if (curr.level > prev.level + 1) {
      skippedTransitions.push({ from: prev.level, to: curr.level, heading: curr.text });
    }
  }

  // JSON-LD structured data & Schema.org validation
  const jsonldTypes: string[] = [];
  const schemaErrors: SchemaValidationError[] = [];
  let jsonldModified: string | null = null;
  let invalidJsonLdCount = 0;

  $('script[type="application/ld+json"]').each((blockIndex, el) => {
    const raw = $(el).text().trim();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as unknown;
      const topItems = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of topItems) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) {
          schemaErrors.push({
            blockIndex,
            type: null,
            code: 'MISSING_TYPE',
            message: 'JSON-LD entry must be a JSON object',
          });
          continue;
        }
        const rec = item as Record<string, unknown>;
        if (Array.isArray(rec['@graph'])) {
          const graphContext = rec['@context'];
          for (const node of rec['@graph']) {
            if (node && typeof node === 'object' && !Array.isArray(node)) {
              validateJsonLdNode(
                node as Record<string, unknown>,
                blockIndex,
                graphContext,
                jsonldTypes,
                schemaErrors,
                (val) => {
                  if (!jsonldModified) jsonldModified = val;
                },
              );
            }
          }
        } else {
          validateJsonLdNode(
            rec,
            blockIndex,
            undefined,
            jsonldTypes,
            schemaErrors,
            (val) => {
              if (!jsonldModified) jsonldModified = val;
            },
          );
        }
      }
    } catch {
      invalidJsonLdCount += 1;
      schemaErrors.push({
        blockIndex,
        type: null,
        code: 'INVALID_JSON',
        message: 'Invalid JSON syntax in application/ld+json script block',
      });
    }
  });

  // Extract same-host internal links (basic outbound count + BFS discovery)
  const discoveredLinks: string[] = [];
  const seenLinks = new Set<string>();
  $('a[href]').each((_i, el) => {
    const href = $(el).attr('href')?.trim();
    if (
      !href ||
      href.startsWith('#') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:') ||
      href.startsWith('javascript:')
    ) {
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

  const rawWordCount =
    typeof params.rawWordCount === 'number' && Number.isFinite(params.rawWordCount)
      ? params.rawWordCount
      : null;
  const rawVsRenderedWordDelta = rawWordCount !== null ? wordCount - rawWordCount : null;

  // --- Rule checks ---
  if (params.statusCode >= 400) {
    findings.push({
      code: 'HTTP_ERROR_STATUS',
      category: 'TECHNICAL',
      severity: 'HIGH',
      assertionType: 'OBSERVED',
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
      assertionType: 'OBSERVED',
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
      assertionType: 'OBSERVED',
      message: 'Missing <title> tag',
      recommendation: 'Add a concise, descriptive <title> (10–65 characters).',
      evidence: {},
    });
  } else if (title.length < 10 || title.length > 65) {
    findings.push({
      code: 'TITLE_LENGTH',
      category: 'TECHNICAL',
      severity: 'LOW',
      assertionType: 'RECOMMENDATION',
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
      assertionType: 'OBSERVED',
      message: 'Missing meta description',
      recommendation: 'Add a factual 50–160 character meta description summarizing the page.',
      evidence: {},
    });
  } else if (metaDescription.length < 50 || metaDescription.length > 160) {
    findings.push({
      code: 'META_DESCRIPTION_LENGTH',
      category: 'TECHNICAL',
      severity: 'LOW',
      assertionType: 'RECOMMENDATION',
      message: `Meta description is ${metaDescription.length} characters (recommended 50–160)`,
      recommendation: 'Adjust meta description length to 50–160 characters.',
      evidence: { length: metaDescription.length },
    });
  }

  if (!lang) {
    findings.push({
      code: 'MISSING_HTML_LANG',
      category: 'TECHNICAL',
      severity: 'LOW',
      assertionType: 'OBSERVED',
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
      assertionType: 'OBSERVED',
      message: 'Page has no H1 heading',
      recommendation: 'Include a single clear H1 heading describing the primary topic.',
      evidence: {},
    });
  } else if (h1Count > 1) {
    findings.push({
      code: 'MULTIPLE_H1',
      category: 'CONTENT',
      severity: 'LOW',
      assertionType: 'OBSERVED',
      message: `Page has ${h1Count} H1 headings`,
      recommendation: 'Use a single H1 and structure sub-sections with H2/H3.',
      evidence: { h1Count },
    });
  }

  if (skippedTransitions.length > 0) {
    const first = skippedTransitions[0]!;
    findings.push({
      code: 'SKIPPED_HEADING_LEVEL',
      category: 'CONTENT',
      severity: 'LOW',
      assertionType: 'OBSERVED',
      message: `Heading hierarchy skips levels (e.g. H${first.from} -> H${first.to})`,
      recommendation:
        'Use sequential heading levels (H1 -> H2 -> H3) without skipping levels for clearer semantic structure.',
      evidence: { skippedTransitions: skippedTransitions.slice(0, 10) },
    });
  }

  if (
    rawWordCount !== null &&
    rawVsRenderedWordDelta !== null &&
    ((rawVsRenderedWordDelta >= 100 && wordCount / Math.max(rawWordCount, 1) >= 1.5) ||
      (rawVsRenderedWordDelta >= 50 && rawWordCount < 100))
  ) {
    findings.push({
      code: 'JS_DEPENDENT_CONTENT',
      category: 'TECHNICAL',
      severity: 'MEDIUM',
      assertionType: 'OBSERVED',
      message: `Rendered DOM contains ${rawVsRenderedWordDelta} more words than static HTML (${rawWordCount} static -> ${wordCount} rendered)`,
      recommendation:
        'Server-side render (SSR) or pre-render primary page content so static search and AI crawlers can read it without executing JavaScript.',
      evidence: {
        rawWordCount,
        renderedWordCount: wordCount,
        rawVsRenderedWordDelta,
      },
    });
  }

  if (wordCount < 300) {
    findings.push({
      code: 'THIN_CONTENT',
      category: 'CONTENT',
      severity: 'MEDIUM',
      assertionType: 'INFERRED',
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
      assertionType: 'OBSERVED',
      message: `Found ${invalidJsonLdCount} invalid JSON-LD script block(s)`,
      recommendation: 'Fix JSON syntax errors in application/ld+json blocks.',
      evidence: { invalidJsonLdCount },
    });
  }

  const nonSyntaxSchemaErrors = schemaErrors.filter((e) => e.code !== 'INVALID_JSON');
  if (nonSyntaxSchemaErrors.length > 0) {
    findings.push({
      code: 'SCHEMA_VALIDATION_ERROR',
      category: 'STRUCTURED_DATA',
      severity: 'MEDIUM',
      assertionType: 'OBSERVED',
      message: `Detected ${nonSyntaxSchemaErrors.length} Schema.org JSON-LD validation issue(s): ${nonSyntaxSchemaErrors[0]!.message}`,
      recommendation:
        'Include "@context": "https://schema.org", "@type", and all required Schema.org properties for each structured-data block.',
      evidence: { schemaErrors: nonSyntaxSchemaErrors.slice(0, 20) },
    });
  }

  if (jsonldTypes.length === 0) {
    findings.push({
      code: 'MISSING_STRUCTURED_DATA',
      category: 'STRUCTURED_DATA',
      severity: 'MEDIUM',
      assertionType: 'RECOMMENDATION',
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
      assertionType: 'RECOMMENDATION',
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
      assertionType: 'OBSERVED',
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
      assertionType: 'OBSERVED',
      message:
        'No page modification date signal found (dateModified / article:modified_time / Last-Modified)',
      recommendation:
        'Expose accurate dateModified in JSON-LD or Last-Modified headers for content freshness.',
      evidence: {},
    });
  }

  if (params.brandName && !bodyText.toLowerCase().includes(params.brandName.toLowerCase())) {
    findings.push({
      code: 'BRAND_NAME_ABSENT',
      category: 'CONTENT',
      severity: 'INFO',
      assertionType: 'INFERRED',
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
    canonicalUrl,
    h1Count,
    headings: headings.slice(0, 30),
    wordCount,
    rawWordCount,
    rawVsRenderedWordDelta,
    jsonldTypes: Array.from(new Set(jsonldTypes)),
    schemaErrors,
    internalLinksOut: discoveredLinks.length,
    internalLinksIn: 0,
    lastModified,
    contentHash: sha256Hex(bodyText),
    textExcerpt: bodyText.slice(0, 500),
    discoveredLinks,
    findings,
  };
}

/**
 * Computes internal link in-degree (`internalLinksIn`) across crawled pages and
 * flags orphan pages (depth > 0 with 0 inbound internal links from other crawled pages).
 */
export function computeInternalLinkGraph(pages: AuditedPageData[]): AuditedPageData[] {
  const inDegree = new Map<string, number>();
  const normalizedUrlByPage = new Map<AuditedPageData, string>();

  for (const page of pages) {
    let norm: string;
    try {
      norm = normalizeAuditUrl(page.url);
    } catch {
      norm = page.url;
    }
    normalizedUrlByPage.set(page, norm);
    inDegree.set(norm, 0);
  }

  for (const page of pages) {
    const sourceNorm = normalizedUrlByPage.get(page)!;
    const seenTargets = new Set<string>();
    for (const rawLink of page.discoveredLinks) {
      let targetNorm: string;
      try {
        targetNorm = normalizeAuditUrl(rawLink);
      } catch {
        continue;
      }
      if (targetNorm === sourceNorm || seenTargets.has(targetNorm)) continue;
      seenTargets.add(targetNorm);
      if (inDegree.has(targetNorm)) {
        inDegree.set(targetNorm, (inDegree.get(targetNorm) ?? 0) + 1);
      }
    }
  }

  for (const page of pages) {
    const norm = normalizedUrlByPage.get(page)!;
    page.internalLinksIn = inDegree.get(norm) ?? 0;

    if (pages.length > 1 && page.depth > 0 && page.internalLinksIn === 0) {
      const alreadyFlagged = page.findings.some((f) => f.code === 'ORPHAN_PAGE');
      if (!alreadyFlagged) {
        page.findings.push({
          code: 'ORPHAN_PAGE',
          category: 'LINKING',
          severity: 'MEDIUM',
          assertionType: 'OBSERVED',
          message: 'Page has 0 inbound internal links from other crawled pages',
          recommendation:
            'Add contextual internal links from relevant hub or navigation pages so crawlers can discover and weight this page reliably.',
          evidence: {
            depth: page.depth,
            internalLinksIn: 0,
            crawledPagesCount: pages.length,
          },
        });
      }
    }
  }

  return pages;
}

/**
 * Fetches a single public URL with IP-pinned connections (preventing DNS rebinding),
 * manual redirect validation (max 3 hops), SSRF guard on every hop, content-type
 * allowlist, timeout, and bounded byte stream cap. Never sends cookies or auth headers.
 */
export async function safeFetchText(
  rawUrl: string,
  allowedDomains: readonly string[],
  allowedContentTypes: readonly string[],
): Promise<{ status: number; contentType: string; lastModified: string | null; text: string; finalUrl: string }> {
  const env = getEnv();
  let currentUrl = rawUrl;

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop += 1) {
    const validated = await validateOutboundUrl(currentUrl, allowedDomains);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), env.CRAWLER_TIMEOUT_MS);
    let closeDispatcher: (() => Promise<void>) | null = null;

    try {
      const { res, close } = await pinnedFetch(
        validated,
        {
          method: 'GET',
          headers: {
            'User-Agent': env.CRAWLER_USER_AGENT,
          },
          signal: controller.signal,
        },
        env.CRAWLER_TIMEOUT_MS,
      );
      closeDispatcher = close;

      if (res.status >= 300 && res.status < 400) {
        await res.body?.cancel().catch(() => {});
        const location = res.headers.get('location');
        if (!location) {
          throw new Error('Redirect response missing Location header');
        }
        if (hop === MAX_REDIRECT_HOPS) {
          throw new Error(`Exceeded maximum redirect limit (${MAX_REDIRECT_HOPS})`);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
      if (!allowedContentTypes.some((ct) => contentType.includes(ct))) {
        await res.body?.cancel().catch(() => {});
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
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          totalBytes += value.byteLength;
          if (totalBytes > env.CRAWLER_MAX_BYTES) {
            await reader.cancel().catch(() => {});
            throw new Error(`Response exceeded max size (${env.CRAWLER_MAX_BYTES} bytes)`);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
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
      if (closeDispatcher) {
        await closeDispatcher();
      }
    }
  }

  throw new Error(`Exceeded maximum redirect limit (${MAX_REDIRECT_HOPS})`);
}

export interface CrawlSiteParams {
  rootUrl: string;
  brandName: string;
  allowedDomains: readonly string[];
  maxPages: number;
  targetKind?: AuditTargetKind;
  renderMode?: RenderMode;
  delayMs?: number;
  renderPageFn?: (options: RenderPageOptions) => Promise<RenderedPageResult>;
}

export interface CrawlSiteResult {
  pages: AuditedPageData[];
  skipped: { robots: number; errors: number; renderErrors?: number };
  effectiveMaxPages: number;
  targetKind: AuditTargetKind;
  renderMode: RenderMode;
}

/**
 * Runs a safe, bounded, public-only BFS + sitemap website audit for a registered
 * brand domain (own or competitor). Enforces SSRF/DNS-pinning, robots.txt,
 * polite pacing, stricter competitor caps, internal link graph analysis, and
 * optional isolated Playwright JS rendering.
 */
export async function crawlSiteBasic(params: CrawlSiteParams): Promise<CrawlSiteResult> {
  const env = getEnv();
  const targetKind: AuditTargetKind = params.targetKind ?? 'OWN';
  const renderMode: RenderMode = params.renderMode ?? 'STATIC';

  if (renderMode === 'JS_RENDERED' && !env.AUDIT_JS_RENDER_ENABLED) {
    throw new AppError(
      400,
      'JS_RENDER_DISABLED',
      'JS_RENDERED audit mode is disabled (set AUDIT_JS_RENDER_ENABLED=true to enable isolated Chromium rendering)',
    );
  }

  const maxCap =
    targetKind === 'COMPETITOR'
      ? env.CRAWLER_COMPETITOR_MAX_PAGES
      : env.CRAWLER_MAX_PAGES_DEFAULT;
  const effectiveMaxPages = Math.max(1, Math.min(params.maxPages, maxCap));
  const effectiveDelayMs =
    params.delayMs ?? (targetKind === 'COMPETITOR' ? env.CRAWLER_COMPETITOR_DELAY_MS : 1000);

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

  // Discover URLs from sitemap (up to 2 sitemaps)
  for (const smUrl of sitemapUrls.slice(0, 2)) {
    try {
      const smRes = await safeFetchText(smUrl, params.allowedDomains, ['xml', 'text/plain']);
      if (smRes.status < 400) {
        const locs = Array.from(smRes.text.matchAll(/<loc>([^<]+)<\/loc>/gi)).map((m) => m[1]!.trim());
        for (const loc of locs) {
          if (queue.length >= effectiveMaxPages * 2) break;
          try {
            const u = new URL(loc);
            if (u.hostname.toLowerCase() === rootHost && !queuedSet.has(loc)) {
              queuedSet.add(loc);
              queue.push({ url: loc, depth: 1 });
            }
          } catch {
            // skip invalid sitemap URL
          }
        }
      }
    } catch {
      // sitemap optional
    }
  }

  const pages: AuditedPageData[] = [];
  const skipped: { robots: number; errors: number; renderErrors?: number } = {
    robots: 0,
    errors: 0,
  };
  const renderFn = params.renderPageFn ?? renderPageWithPlaywright;

  while (queue.length > 0 && pages.length < effectiveMaxPages) {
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

      let htmlToAnalyze = fetched.text;
      let finalUrl = fetched.finalUrl;
      let statusCode = fetched.status;
      let rawWordCount: number | null = null;

      if (renderMode === 'JS_RENDERED') {
        rawWordCount = extractVisibleWordCount(fetched.text);
        try {
          const rendered = await renderFn({
            url: fetched.finalUrl,
            allowedDomains: params.allowedDomains,
            timeoutMs: env.CRAWLER_TIMEOUT_MS,
            maxBytes: env.CRAWLER_MAX_BYTES,
            userAgent: env.CRAWLER_USER_AGENT,
          });
          htmlToAnalyze = rendered.html;
          finalUrl = rendered.finalUrl || fetched.finalUrl;
          statusCode = rendered.statusCode || fetched.status;
        } catch {
          skipped.renderErrors = (skipped.renderErrors ?? 0) + 1;
          skipped.errors += 1;
          continue;
        }
      }

      const analyzed = analyzeHtmlPage({
        url: finalUrl,
        statusCode,
        contentType: fetched.contentType,
        depth: next.depth,
        html: htmlToAnalyze,
        lastModifiedHeader: fetched.lastModified,
        brandName: params.brandName,
        allowedHost: rootHost,
        rawWordCount,
      });
      pages.push(analyzed);

      for (const link of analyzed.discoveredLinks) {
        if (!queuedSet.has(link) && queuedSet.size < effectiveMaxPages * 3) {
          queuedSet.add(link);
          queue.push({ url: link, depth: next.depth + 1 });
        }
      }

      // Polite pacing between page fetches (slower for competitor audits)
      if (queue.length > 0 && pages.length < effectiveMaxPages && effectiveDelayMs > 0) {
        await new Promise((r) => setTimeout(r, effectiveDelayMs));
      }
    } catch {
      skipped.errors += 1;
    }
  }

  computeInternalLinkGraph(pages);

  return {
    pages,
    skipped,
    effectiveMaxPages,
    targetKind,
    renderMode,
  };
}
