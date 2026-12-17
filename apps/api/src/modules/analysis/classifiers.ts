import type { AnswerFormat, SourceCategory } from '@geolytics/shared';
import { sha256Hex } from '../../lib/crypto.js';
import { extractRegistrableDomain } from '../ml/client.js';

/**
 * Strips markdown decoration to readable plain text while normalizing Unicode (NFKC).
 */
export function normalizeAnswerText(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/\r\n/g, '\n')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1 ($2)')
    .replace(/[*_`~]/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .trim();
}

/**
 * Rule-based answer content-format classifier.
 */
export function classifyAnswerFormat(raw: string): AnswerFormat {
  const text = raw.trim();
  const lower = text.toLowerCase();

  if (
    text.length < 180 &&
    /\b(i cannot|i can't|as an ai|i don't have access|unable to provide)\b/.test(lower)
  ) {
    return 'REFUSAL_OR_HEDGE';
  }
  if (/\|.+\|\n\|[\s:-]+\|/.test(text)) {
    return 'COMPARISON_TABLE';
  }
  const numberedLines = text.match(/^\s*\d+[.)]\s+/gm) ?? [];
  if (numberedLines.length >= 2) {
    if (/\b(step\s+1|first,|next,|finally,)\b/i.test(text)) {
      return 'STEP_BY_STEP';
    }
    return 'RANKED_LIST';
  }
  const bulletLines = text.match(/^\s*[-*•]\s+/gm) ?? [];
  if (bulletLines.length >= 3) {
    return 'BULLETED_LIST';
  }
  if (text.length < 450 && /\b(is defined as|refers to|means)\b/i.test(text)) {
    return 'DEFINITION';
  }
  return 'PROSE_EXPLANATION';
}

export interface ExtractedUrl {
  url: string;
  domain: string;
  charStart: number;
}

/**
 * Extracts explicit URLs written by the model inside its answer text.
 * Stored as `MODEL_STATED_URL` (unverified).
 */
export function extractModelStatedUrls(text: string): ExtractedUrl[] {
  const regex = /https?:\/\/[^\s)>"'`\]]+/gi;
  const seen = new Set<string>();
  const results: ExtractedUrl[] = [];
  let match: RegExpExecArray | null;

  while ((match = regex.exec(text)) !== null) {
    const cleaned = match[0].replace(/[.,;:!?]+$/, '');
    try {
      const { domain } = extractRegistrableDomain(cleaned);
      if (seen.has(cleaned)) continue;
      seen.add(cleaned);
      results.push({ url: cleaned, domain, charStart: match.index });
    } catch {
      // Ignore malformed URLs
    }
  }
  return results;
}

const TRACKING_PARAMS = new Set([
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
  'gclid',
  'fbclid',
  'mc_cid',
  'mc_eid',
]);

/**
 * Normalizes a web URL (lowercase host, strips fragment & tracking query params).
 */
export function normalizeWebUrl(rawUrl: string): {
  urlNormalized: string;
  urlHash: string;
  domain: string;
  host: string;
} {
  const parsed = new URL(rawUrl);
  parsed.hash = '';
  for (const key of Array.from(parsed.searchParams.keys())) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) {
      parsed.searchParams.delete(key);
    }
  }
  const urlNormalized = parsed.toString();
  const { domain, host } = extractRegistrableDomain(urlNormalized);
  return {
    urlNormalized,
    urlHash: sha256Hex(urlNormalized),
    domain,
    host,
  };
}

const DOMAIN_CATEGORY_MAP: Record<string, SourceCategory> = {
  'g2.com': 'REVIEW_PLATFORM',
  'capterra.com': 'REVIEW_PLATFORM',
  'trustpilot.com': 'REVIEW_PLATFORM',
  'trustradius.com': 'REVIEW_PLATFORM',
  'gartner.com': 'REVIEW_PLATFORM',
  'reddit.com': 'FORUM_COMMUNITY',
  'quora.com': 'FORUM_COMMUNITY',
  'stackoverflow.com': 'FORUM_COMMUNITY',
  'news.ycombinator.com': 'FORUM_COMMUNITY',
  'youtube.com': 'VIDEO_SOCIAL',
  'linkedin.com': 'VIDEO_SOCIAL',
  'x.com': 'VIDEO_SOCIAL',
  'twitter.com': 'VIDEO_SOCIAL',
  'techcrunch.com': 'NEWS_MEDIA',
  'forbes.com': 'NEWS_MEDIA',
  'reuters.com': 'NEWS_MEDIA',
  'bloomberg.com': 'NEWS_MEDIA',
  'theverge.com': 'NEWS_MEDIA',
  'amazon.com': 'MARKETPLACE',
  'producthunt.com': 'MARKETPLACE',
  'github.com': 'DOCUMENTATION',
};

/**
 * Rule-based source categorization for Tavily web search results.
 */
export function classifySourceCategory(url: string, domain: string, title: string): SourceCategory {
  if (DOMAIN_CATEGORY_MAP[domain]) {
    return DOMAIN_CATEGORY_MAP[domain]!;
  }
  if (domain.endsWith('.gov') || domain.endsWith('.edu')) {
    return 'ACADEMIC_GOV';
  }
  const lowerUrl = url.toLowerCase();
  const lowerTitle = title.toLowerCase();

  if (/\/docs\/|\/documentation\/|\/reference\/|\/api\//.test(lowerUrl)) {
    return 'DOCUMENTATION';
  }
  if (/\b(best\s+\d+|top\s+\d+|vs\.?|alternatives|comparison)\b/.test(lowerTitle)) {
    return 'LISTICLE_COMPARISON';
  }
  if (/\/blog\/|\/articles\/|\/guide\//.test(lowerUrl)) {
    return 'BLOG_ARTICLE';
  }
  if (/\/pricing|\/product|\/features/.test(lowerUrl)) {
    return 'VENDOR_PRODUCT_PAGE';
  }
  return 'OTHER';
}
