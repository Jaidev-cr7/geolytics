import {
  AUDIT_CATEGORIES,
  type AuditCategory,
  type AuditSeverity,
  type AuditTargetKind,
  type FindingAssertion,
  type RenderMode,
} from '@geolytics/shared';

export interface ComparableAuditPage {
  id?: string;
  url: string;
  statusCode: number;
  wordCount: number;
  jsonldTypes: string[];
  canonicalUrl?: string | null;
  internalLinksIn?: number | null;
  rawWordCount?: number | null;
  schemaErrors?: unknown;
}

export interface ComparableAuditFinding {
  code: string;
  category: AuditCategory;
  severity: AuditSeverity;
  assertionType?: FindingAssertion;
  message: string;
  recommendation?: string;
  auditPageId?: string | null;
  pageUrl?: string | null;
  auditPage?: { url: string } | null;
}

export interface ComparableSiteAudit {
  id: string;
  brandId: string;
  brandName?: string;
  brand?: { id?: string; name: string; kind?: string; websiteUrl?: string } | null;
  rootUrl: string;
  targetKind?: AuditTargetKind;
  renderMode?: RenderMode;
  status: string;
  pagesCrawled: number;
  summaryScores?: unknown;
  createdAt?: Date | string;
  finishedAt?: Date | string | null;
  pages: ComparableAuditPage[];
  findings: ComparableAuditFinding[];
}

export type AuditComparisonKind = 'HISTORICAL' | 'COMPETITOR';

export interface AuditSummarySnapshot {
  id: string;
  brandId: string;
  brandName: string | null;
  rootUrl: string;
  targetKind: AuditTargetKind;
  renderMode: RenderMode;
  pagesCrawled: number;
  overallScore: number;
  structuredDataCoverage: number;
  totalFindings: number;
  highSeverityFindings: number;
  mediumSeverityFindings: number;
  createdAt: string | null;
  finishedAt: string | null;
}

export interface CategoryScoreDiff {
  category: AuditCategory;
  baselineScore: number;
  targetScore: number;
  delta: number;
  baselineFindings: number;
  targetFindings: number;
}

export interface FindingDiffItem {
  key: string;
  code: string;
  category: AuditCategory;
  severity: AuditSeverity;
  assertionType: FindingAssertion;
  message: string;
  baselineCount: number;
  targetCount: number;
  samplePageUrls: string[];
}

export interface StructuredDataDiff {
  baselineCoverage: number;
  targetCoverage: number;
  coverageDelta: number;
  baselineSchemaTypes: string[];
  targetSchemaTypes: string[];
  addedSchemaTypes: string[];
  removedSchemaTypes: string[];
  baselineSchemaErrorCount: number;
  targetSchemaErrorCount: number;
}

export interface AuditComparisonResult {
  comparisonKind: AuditComparisonKind;
  baseline: AuditSummarySnapshot;
  target: AuditSummarySnapshot;
  deltas: {
    overallScoreDelta: number;
    pagesCrawledDelta: number;
    structuredDataCoverageDelta: number;
    totalFindingsDelta: number;
    highSeverityFindingsDelta: number;
    mediumSeverityFindingsDelta: number;
  };
  categoryScores: Record<AuditCategory, CategoryScoreDiff>;
  newFindings: FindingDiffItem[];
  resolvedFindings: FindingDiffItem[];
  persistentFindings: FindingDiffItem[];
  findingCounts: {
    new: number;
    resolved: number;
    persistent: number;
  };
  structuredData: StructuredDataDiff;
}

const CATEGORY_SEVERITY_WEIGHTS: Record<AuditSeverity, number> = {
  HIGH: 15,
  MEDIUM: 6,
  LOW: 2,
  INFO: 0,
};

function round4(val: number): number {
  return Math.round(val * 10000) / 10000;
}

function toIsoOrNull(d?: Date | string | null): string | null {
  if (!d) return null;
  if (d instanceof Date) return d.toISOString();
  return String(d);
}

function extractOverallScore(audit: ComparableSiteAudit): number {
  if (audit.summaryScores && typeof audit.summaryScores === 'object') {
    const score = (audit.summaryScores as Record<string, unknown>).overallHeuristicScore;
    if (typeof score === 'number' && Number.isFinite(score)) {
      return Math.round(score);
    }
  }
  const pageCount = Math.max(audit.pagesCrawled, audit.pages.length);
  if (pageCount === 0) return 0;
  const highCount = audit.findings.filter((f) => f.severity === 'HIGH').length;
  const medCount = audit.findings.filter((f) => f.severity === 'MEDIUM').length;
  return Math.max(0, Math.round(100 - (highCount * 10 + medCount * 4) / pageCount));
}

function computeStructuredDataCoverage(pages: ComparableAuditPage[]): number {
  if (pages.length === 0) return 0;
  const withSchema = pages.filter((p) => Array.isArray(p.jsonldTypes) && p.jsonldTypes.length > 0).length;
  return round4(withSchema / pages.length);
}

function countSchemaErrors(pages: ComparableAuditPage[]): number {
  return pages.reduce((acc, p) => {
    if (Array.isArray(p.schemaErrors)) return acc + p.schemaErrors.length;
    return acc;
  }, 0);
}

function collectSchemaTypes(pages: ComparableAuditPage[]): string[] {
  const types = new Set<string>();
  for (const p of pages) {
    if (Array.isArray(p.jsonldTypes)) {
      for (const t of p.jsonldTypes) {
        if (t) types.add(t);
      }
    }
  }
  return Array.from(types).sort();
}

function computeCategoryScore(
  findings: ComparableAuditFinding[],
  category: AuditCategory,
  pageCount: number,
): { score: number; count: number } {
  const catFindings = findings.filter((f) => f.category === category);
  if (pageCount === 0) return { score: 0, count: catFindings.length };
  const penalty = catFindings.reduce(
    (sum, f) => sum + (CATEGORY_SEVERITY_WEIGHTS[f.severity] ?? 0),
    0,
  );
  const score = Math.max(0, Math.min(100, Math.round(100 - penalty / pageCount)));
  return { score, count: catFindings.length };
}

function normalizePagePath(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, '') : parsed.pathname;
    return `${path}${parsed.search}`;
  } catch {
    return url;
  }
}

interface GroupedFinding {
  key: string;
  code: string;
  category: AuditCategory;
  severity: AuditSeverity;
  assertionType: FindingAssertion;
  message: string;
  count: number;
  pageUrls: Set<string>;
}

function groupFindings(
  audit: ComparableSiteAudit,
  comparisonKind: AuditComparisonKind,
): Map<string, GroupedFinding> {
  const pageUrlById = new Map<string, string>();
  for (const p of audit.pages) {
    if (p.id) pageUrlById.set(p.id, p.url);
  }

  const grouped = new Map<string, GroupedFinding>();
  for (const f of audit.findings) {
    const resolvedUrl =
      f.pageUrl ?? f.auditPage?.url ?? (f.auditPageId ? pageUrlById.get(f.auditPageId) : undefined) ?? null;

    const key =
      comparisonKind === 'HISTORICAL' && resolvedUrl
        ? `${f.code}::${normalizePagePath(resolvedUrl)}`
        : `${f.code}::${f.category}`;

    const existing = grouped.get(key);
    if (existing) {
      existing.count += 1;
      if (resolvedUrl) existing.pageUrls.add(resolvedUrl);
    } else {
      const pageUrls = new Set<string>();
      if (resolvedUrl) pageUrls.add(resolvedUrl);
      grouped.set(key, {
        key,
        code: f.code,
        category: f.category,
        severity: f.severity,
        assertionType: f.assertionType ?? 'OBSERVED',
        message: f.message,
        count: 1,
        pageUrls,
      });
    }
  }
  return grouped;
}

const SEVERITY_ORDER: Record<AuditSeverity, number> = {
  HIGH: 0,
  MEDIUM: 1,
  LOW: 2,
  INFO: 3,
};

function sortDiffItems(items: FindingDiffItem[]): FindingDiffItem[] {
  return items.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return a.code.localeCompare(b.code);
  });
}

function buildSnapshot(audit: ComparableSiteAudit): AuditSummarySnapshot {
  const pagesCrawled = Math.max(audit.pagesCrawled, audit.pages.length);
  return {
    id: audit.id,
    brandId: audit.brandId,
    brandName: audit.brandName ?? audit.brand?.name ?? null,
    rootUrl: audit.rootUrl,
    targetKind: audit.targetKind ?? 'OWN',
    renderMode: audit.renderMode ?? 'STATIC',
    pagesCrawled,
    overallScore: extractOverallScore(audit),
    structuredDataCoverage: computeStructuredDataCoverage(audit.pages),
    totalFindings: audit.findings.length,
    highSeverityFindings: audit.findings.filter((f) => f.severity === 'HIGH').length,
    mediumSeverityFindings: audit.findings.filter((f) => f.severity === 'MEDIUM').length,
    createdAt: toIsoOrNull(audit.createdAt),
    finishedAt: toIsoOrNull(audit.finishedAt),
  };
}

/**
 * Compares two site audits—either historically (same brand over time) or
 * competitively (own brand vs. competitor brand). Computes score & page-count
 * deltas, per-category scores, structured-data coverage deltas, and new,
 * resolved, and persistent findings.
 */
export function compareSiteAudits(
  baselineAudit: ComparableSiteAudit,
  targetAudit: ComparableSiteAudit,
): AuditComparisonResult {
  const comparisonKind: AuditComparisonKind =
    baselineAudit.brandId === targetAudit.brandId ? 'HISTORICAL' : 'COMPETITOR';

  const baseline = buildSnapshot(baselineAudit);
  const target = buildSnapshot(targetAudit);

  const categoryScores = {} as Record<AuditCategory, CategoryScoreDiff>;
  for (const category of AUDIT_CATEGORIES) {
    const baseCat = computeCategoryScore(baselineAudit.findings, category, baseline.pagesCrawled);
    const targCat = computeCategoryScore(targetAudit.findings, category, target.pagesCrawled);
    categoryScores[category] = {
      category,
      baselineScore: baseCat.score,
      targetScore: targCat.score,
      delta: targCat.score - baseCat.score,
      baselineFindings: baseCat.count,
      targetFindings: targCat.count,
    };
  }

  const baseGrouped = groupFindings(baselineAudit, comparisonKind);
  const targGrouped = groupFindings(targetAudit, comparisonKind);

  const newFindings: FindingDiffItem[] = [];
  const resolvedFindings: FindingDiffItem[] = [];
  const persistentFindings: FindingDiffItem[] = [];

  for (const [key, targ] of targGrouped.entries()) {
    const base = baseGrouped.get(key);
    if (!base) {
      newFindings.push({
        key,
        code: targ.code,
        category: targ.category,
        severity: targ.severity,
        assertionType: targ.assertionType,
        message: targ.message,
        baselineCount: 0,
        targetCount: targ.count,
        samplePageUrls: Array.from(targ.pageUrls).slice(0, 5),
      });
    } else {
      const mergedUrls = new Set([...base.pageUrls, ...targ.pageUrls]);
      persistentFindings.push({
        key,
        code: targ.code,
        category: targ.category,
        severity: targ.severity,
        assertionType: targ.assertionType,
        message: targ.message,
        baselineCount: base.count,
        targetCount: targ.count,
        samplePageUrls: Array.from(mergedUrls).slice(0, 5),
      });
    }
  }

  for (const [key, base] of baseGrouped.entries()) {
    if (!targGrouped.has(key)) {
      resolvedFindings.push({
        key,
        code: base.code,
        category: base.category,
        severity: base.severity,
        assertionType: base.assertionType,
        message: base.message,
        baselineCount: base.count,
        targetCount: 0,
        samplePageUrls: Array.from(base.pageUrls).slice(0, 5),
      });
    }
  }

  sortDiffItems(newFindings);
  sortDiffItems(resolvedFindings);
  sortDiffItems(persistentFindings);

  const baselineSchemaTypes = collectSchemaTypes(baselineAudit.pages);
  const targetSchemaTypes = collectSchemaTypes(targetAudit.pages);
  const baseTypeSet = new Set(baselineSchemaTypes);
  const targTypeSet = new Set(targetSchemaTypes);

  const structuredDataCoverageDelta = round4(
    target.structuredDataCoverage - baseline.structuredDataCoverage,
  );

  return {
    comparisonKind,
    baseline,
    target,
    deltas: {
      overallScoreDelta: target.overallScore - baseline.overallScore,
      pagesCrawledDelta: target.pagesCrawled - baseline.pagesCrawled,
      structuredDataCoverageDelta,
      totalFindingsDelta: target.totalFindings - baseline.totalFindings,
      highSeverityFindingsDelta: target.highSeverityFindings - baseline.highSeverityFindings,
      mediumSeverityFindingsDelta: target.mediumSeverityFindings - baseline.mediumSeverityFindings,
    },
    categoryScores,
    newFindings,
    resolvedFindings,
    persistentFindings,
    findingCounts: {
      new: newFindings.length,
      resolved: resolvedFindings.length,
      persistent: persistentFindings.length,
    },
    structuredData: {
      baselineCoverage: baseline.structuredDataCoverage,
      targetCoverage: target.structuredDataCoverage,
      coverageDelta: structuredDataCoverageDelta,
      baselineSchemaTypes,
      targetSchemaTypes,
      addedSchemaTypes: targetSchemaTypes.filter((t) => !baseTypeSet.has(t)),
      removedSchemaTypes: baselineSchemaTypes.filter((t) => !targTypeSet.has(t)),
      baselineSchemaErrorCount: countSchemaErrors(baselineAudit.pages),
      targetSchemaErrorCount: countSchemaErrors(targetAudit.pages),
    },
  };
}
