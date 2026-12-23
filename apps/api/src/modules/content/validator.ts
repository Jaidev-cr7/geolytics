/**
 * Strict post-generation validator for Content Studio briefs.
 * Strips any URL not present in the deterministic evidence pack so the LLM
 * can never fabricate supporting references.
 */

export interface EvidenceSourceItem {
  sourceId: string; // e.g. "S1"
  url: string;
  title: string;
  domain: string;
  evidenceType: 'WEB_SEARCH' | 'PROVIDER_CITATION';
}

export interface EvidencePack {
  promptText: string;
  brandName: string;
  brandMetadata?: {
    brandId?: string;
    industry?: string;
    websiteUrl?: string;
    description?: string;
    productsServices?: string[];
    targetAudience?: string;
    targetCountries?: string[];
  };
  competitorsMentioned: string[];
  benchmarkExcerpts: Array<{ responseId: string; model: string; excerpt: string }>;
  sources: EvidenceSourceItem[];
}

export interface SanitizedBriefOutput {
  content: Record<string, unknown>;
  validationWarnings: string[];
}

const URL_REGEX = /https?:\/\/[^\s)>"'`\]]+/gi;

/**
 * Recursively walks generated JSON content, stripping any URL not in `allowedUrls`
 * and recording a warning for each removed URL.
 */
export function sanitizeBriefContent(
  rawContent: Record<string, unknown>,
  evidencePack: EvidencePack,
): SanitizedBriefOutput {
  const allowedUrls = new Set(evidencePack.sources.map((s) => s.url));
  const warnings: string[] = [];

  function walk(value: unknown, path: string): unknown {
    if (typeof value === 'string') {
      return value.replace(URL_REGEX, (found) => {
        const cleaned = found.replace(/[.,;:!?]+$/, '');
        if (allowedUrls.has(cleaned)) return found;
        warnings.push(`Stripped unverified URL not in evidence pack at ${path}: ${cleaned}`);
        return '[removed unverified URL]';
      });
    }
    if (Array.isArray(value)) {
      return value.map((item, idx) => walk(item, `${path}[${idx}]`));
    }
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = walk(v, path ? `${path}.${k}` : k);
      }
      return out;
    }
    return value;
  }

  const sanitized = walk(rawContent, '') as Record<string, unknown>;

  // Resolve referencedSourceIds strictly against evidencePack.sources
  const sourceById = new Map(evidencePack.sources.map((s) => [s.sourceId, s]));
  const refIds = Array.isArray(sanitized.referencedSourceIds)
    ? (sanitized.referencedSourceIds as unknown[]).filter((x): x is string => typeof x === 'string')
    : [];

  const resolvedReferences: EvidenceSourceItem[] = [];
  for (const id of refIds) {
    const found = sourceById.get(id);
    if (found) {
      resolvedReferences.push(found);
    } else {
      warnings.push(`Ignored unknown source reference ID: ${id}`);
    }
  }
  sanitized.resolvedReferences = resolvedReferences;

  return { content: sanitized, validationWarnings: warnings };
}
