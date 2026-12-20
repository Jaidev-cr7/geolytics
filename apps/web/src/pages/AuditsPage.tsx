import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import type { AuditTargetKind, RenderMode } from '@geolytics/shared';
import { AlertTriangle, CheckCircle2, GitCompare, Globe, Layers } from 'lucide-react';
import {
  apiFetch,
  ApiError,
  compareSiteAuditsApi,
  getSiteAuditDetail,
  startSiteAudit,
  type AuditComparisonResult,
  type SiteAuditRecord,
} from '../lib/api';

interface BrandOption {
  id: string;
  kind: 'PRIMARY' | 'COMPETITOR' | string;
  name: string;
  websiteUrl: string;
}

const ASSERTION_STYLES: Record<string, string> = {
  OBSERVED: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  RECOMMENDATION: 'border-[#8B5CF6]/35 bg-[#7C3AED]/15 text-[#C4B5FD]',
  INFERRED: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
};

const SEVERITY_STYLES: Record<string, string> = {
  HIGH: 'border-[#F43F5E]/35 bg-[#F43F5E]/12 text-[#FB7185]',
  MEDIUM: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  LOW: 'border-sky-500/25 bg-sky-500/10 text-sky-300',
  INFO: 'border-[#343446] bg-[#18181F] text-[#A1A1B0]',
};

export function AuditsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();

  const [targetKind, setTargetKind] = useState<AuditTargetKind>('OWN');
  const [selectedBrandId, setSelectedBrandId] = useState<string>('');
  const [renderMode, setRenderMode] = useState<RenderMode>('STATIC');
  const [maxPages, setMaxPages] = useState<number>(25);
  const [selectedAuditId, setSelectedAuditId] = useState<string | null>(null);
  const [baselineCompareId, setBaselineCompareId] = useState<string>('');
  const [targetCompareId, setTargetCompareId] = useState<string>('');
  const [startError, setStartError] = useState<string | null>(null);

  const { data: brandsData } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () => apiFetch<{ brands: BrandOption[] }>(`/orgs/${orgId}/brands`),
    enabled: Boolean(orgId),
  });

  const { data: auditsData } = useQuery({
    queryKey: ['audits', orgId],
    queryFn: () => apiFetch<{ audits: SiteAuditRecord[] }>(`/orgs/${orgId}/audits`),
    enabled: Boolean(orgId),
    refetchInterval: (q) => {
      const active = q.state.data?.audits.some((a) => a.status === 'QUEUED' || a.status === 'RUNNING');
      return active ? 4000 : false;
    },
  });

  const brands = brandsData?.brands ?? [];
  const matchingBrands = brands.filter((b) =>
    targetKind === 'OWN' ? b.kind === 'PRIMARY' : b.kind === 'COMPETITOR',
  );

  useEffect(() => {
    if (matchingBrands.length > 0 && !matchingBrands.some((b) => b.id === selectedBrandId)) {
      setSelectedBrandId(matchingBrands[0].id);
    } else if (matchingBrands.length === 0) {
      setSelectedBrandId('');
    }
  }, [matchingBrands, selectedBrandId]);

  const audits = auditsData?.audits ?? [];
  const completedAudits = audits.filter((a) => a.status === 'COMPLETED');

  useEffect(() => {
    if (!selectedAuditId && audits.length > 0) {
      setSelectedAuditId(audits[0].id);
    }
  }, [audits, selectedAuditId]);

  useEffect(() => {
    if (completedAudits.length >= 2 && !baselineCompareId && !targetCompareId) {
      setBaselineCompareId(completedAudits[1].id);
      setTargetCompareId(completedAudits[0].id);
    }
  }, [completedAudits, baselineCompareId, targetCompareId]);

  const { data: auditDetailData, isLoading: loadingDetail } = useQuery({
    queryKey: ['audit-detail', orgId, selectedAuditId],
    queryFn: () => getSiteAuditDetail(orgId!, selectedAuditId!),
    enabled: Boolean(orgId && selectedAuditId),
  });

  const {
    data: comparisonRaw,
    isFetching: loadingCompare,
    error: compareError,
    refetch: runCompare,
  } = useQuery({
    queryKey: ['audit-compare', orgId, baselineCompareId, targetCompareId],
    queryFn: () => compareSiteAuditsApi(orgId!, baselineCompareId, targetCompareId),
    enabled: Boolean(orgId && baselineCompareId && targetCompareId && baselineCompareId !== targetCompareId),
  });

  const comparison: AuditComparisonResult | null = comparisonRaw
    ? comparisonRaw.comparison ?? comparisonRaw
    : null;

  const startAudit = useMutation({
    mutationFn: () => {
      if (!selectedBrandId) throw new Error('Select a brand to audit.');
      return startSiteAudit(orgId!, {
        brandId: selectedBrandId,
        maxPages: targetKind === 'COMPETITOR' ? Math.min(maxPages, 15) : maxPages,
        targetKind,
        renderMode,
      });
    },
    onSuccess: (res) => {
      setStartError(null);
      if (res.audit?.id) setSelectedAuditId(res.audit.id);
      void qc.invalidateQueries({ queryKey: ['audits', orgId] });
    },
    onError: (err) => {
      setStartError(
        err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Failed to start site audit',
      );
    },
  });

  const activeAudit = auditDetailData?.audit ?? audits.find((a) => a.id === selectedAuditId) ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Website GEO Audit</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            SSRF-hardened, IP-pinned crawl of registered primary or public competitor domains with canonical, heading, JSON-LD schema, and optional JS-rendered DOM checks.
          </p>
        </div>
      </div>

      {/* Audit Launcher Card */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3 text-xs">
            {/* Target Kind */}
            <div className="inline-flex rounded-lg border border-[#262633] bg-[#09090C] p-0.5">
              {(
                [
                  ['OWN', 'Own Brand'],
                  ['COMPETITOR', 'Competitor (Public Only)'],
                ] as const
              ).map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  onClick={() => setTargetKind(kind)}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                    targetKind === kind ? 'bg-[#7C3AED] text-white' : 'text-[#A1A1B0] hover:text-[#F5F5F7]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Brand Selector */}
            <select
              aria-label="Target brand for audit"
              value={selectedBrandId}
              onChange={(e) => setSelectedBrandId(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs text-[#F5F5F7]"
            >
              {matchingBrands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name} ({b.websiteUrl})
                </option>
              ))}
              {matchingBrands.length === 0 && (
                <option value="">
                  No {targetKind === 'OWN' ? 'primary' : 'competitor'} brands configured
                </option>
              )}
            </select>

            {/* Render Mode */}
            <div className="inline-flex rounded-lg border border-[#262633] bg-[#09090C] p-0.5">
              {(
                [
                  ['STATIC', 'Static HTML'],
                  ['JS_RENDERED', 'JS Rendered (Playwright)'],
                ] as const
              ).map(([mode, label]) => (
                <button
                  key={mode}
                  type="button"
                  onClick={() => setRenderMode(mode)}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                    renderMode === mode ? 'bg-[#20202A] text-[#F5F5F7]' : 'text-[#A1A1B0] hover:text-[#F5F5F7]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <label className="inline-flex items-center gap-1.5 text-[#A1A1B0]">
              <span>Max pages</span>
              <input
                type="number"
                min={1}
                max={targetKind === 'COMPETITOR' ? 15 : 25}
                value={maxPages}
                onChange={(e) => setMaxPages(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
                className="w-16 rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 font-mono text-xs text-[#F5F5F7]"
              />
            </label>
          </div>

          <button
            type="button"
            disabled={startAudit.isPending || !selectedBrandId}
            onClick={() => startAudit.mutate()}
            className="rounded-md bg-[#7C3AED] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#6D28D9] disabled:opacity-50"
          >
            {startAudit.isPending ? 'Starting Audit…' : 'Start Website Audit'}
          </button>
        </div>

        <div className="rounded-lg border border-[#262633] bg-[#18181F] px-3.5 py-2.5 text-[11px] text-[#A1A1B0]">
          <strong className="text-[#D4D4DE]">Disclaimer &amp; Scope:</strong> Audit findings distinguish{' '}
          <span className="text-sky-300">OBSERVED</span> page facts,{' '}
          <span className="text-[#C4B5FD]">RECOMMENDATION</span> items, and{' '}
          <span className="text-amber-300">INFERRED</span> opportunities. Competitor audits crawl public allowlisted pages only with polite delays and never send auth headers. Best-practice readiness does not guarantee inclusion in AI answers.
        </div>

        {startError && (
          <div role="alert" className="rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FB7185]">
            {startError}
          </div>
        )}
      </div>

      {/* Recent Audits List */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] overflow-hidden">
        <div className="border-b border-[#262633] px-5 py-3">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">Audit Runs</h2>
        </div>
        <div className="divide-y divide-[#262633]">
          {audits.map((a) => {
            const active = selectedAuditId === a.id;
            return (
              <button
                key={a.id}
                type="button"
                onClick={() => setSelectedAuditId(a.id)}
                className={`flex w-full flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors ${
                  active ? 'bg-[#18181F]' : 'hover:bg-[#18181F]/60'
                }`}
              >
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Globe className="h-3.5 w-3.5 text-[#8B5CF6]" />
                    <span className="text-xs font-semibold text-[#F5F5F7]">{a.rootUrl}</span>
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                        a.targetKind === 'COMPETITOR'
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                          : 'border-[#8B5CF6]/35 bg-[#7C3AED]/15 text-[#C4B5FD]'
                      }`}
                    >
                      {a.targetKind ?? 'OWN'}
                    </span>
                    <span className="rounded border border-[#343446] bg-[#121216] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1B0]">
                      {a.renderMode ?? 'STATIC'}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-[#717182]">
                    Status: <span className="text-[#D4D4DE]">{a.status}</span> · Pages: {a.pagesCrawled} ·{' '}
                    {new Date(a.createdAt).toLocaleString()}
                  </div>
                </div>
                <div className="text-right font-mono text-xs font-semibold text-[#C4B5FD] tabular-nums">
                  {a.summaryScores?.overallHeuristicScore !== undefined
                    ? `Score ${a.summaryScores.overallHeuristicScore}/100`
                    : '—'}
                </div>
              </button>
            );
          })}
          {audits.length === 0 && (
            <div className="px-5 py-8 text-center text-xs text-[#717182]">
              No website audits yet. Select a brand and start an audit above.
            </div>
          )}
        </div>
      </div>

      {/* Selected Audit Inspector: Findings (with Assertion Types) + Pages (Canonical, Schema, JS Word Delta) */}
      {activeAudit && (
        <div className="space-y-4">
          {loadingDetail && (
            <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 text-xs text-[#717182]">
              Loading audit pages and findings…
            </div>
          )}

          {/* Findings */}
          {activeAudit.findings && (
            <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[#F5F5F7]">
                    Audit Findings ({activeAudit.findings.length})
                  </h2>
                  <p className="text-[11px] text-[#717182]">
                    Every finding is explicitly tagged as OBSERVED, RECOMMENDATION, or INFERRED.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[10px]">
                  <span className={`rounded border px-2 py-0.5 ${ASSERTION_STYLES.OBSERVED}`}>OBSERVED</span>
                  <span className={`rounded border px-2 py-0.5 ${ASSERTION_STYLES.RECOMMENDATION}`}>RECOMMENDATION</span>
                  <span className={`rounded border px-2 py-0.5 ${ASSERTION_STYLES.INFERRED}`}>INFERRED</span>
                </div>
              </div>
              <div className="space-y-2">
                {activeAudit.findings.map((f) => (
                  <div
                    key={f.id}
                    className="rounded-lg border border-[#262633] bg-[#18181F] p-3.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                          SEVERITY_STYLES[f.severity] ?? SEVERITY_STYLES.INFO
                        }`}
                      >
                        {f.severity}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                          ASSERTION_STYLES[f.assertionType ?? 'OBSERVED'] ?? ASSERTION_STYLES.OBSERVED
                        }`}
                      >
                        {f.assertionType ?? 'OBSERVED'}
                      </span>
                      <span className="rounded border border-[#343446] bg-[#121216] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1B0]">
                        {f.category} · {f.code}
                      </span>
                      {f.auditPage?.url && (
                        <span className="truncate font-mono text-[10px] text-[#717182]">{f.auditPage.url}</span>
                      )}
                    </div>
                    <p className="mt-2 font-medium text-[#F5F5F7]">{f.message}</p>
                    {f.recommendation && (
                      <p className="mt-1 text-[11px] text-[#A1A1B0]">Action: {f.recommendation}</p>
                    )}
                  </div>
                ))}
                {activeAudit.findings.length === 0 && (
                  <p className="py-4 text-xs text-[#717182]">No findings recorded for this audit.</p>
                )}
              </div>
            </div>
          )}

          {/* Crawled Pages Table */}
          {activeAudit.pages && activeAudit.pages.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
              <div className="flex items-center justify-between border-b border-[#262633] px-5 py-3">
                <div className="flex items-center gap-2">
                  <Layers className="h-4 w-4 text-[#8B5CF6]" />
                  <h2 className="text-sm font-semibold text-[#F5F5F7]">
                    Crawled Pages ({activeAudit.pages.length})
                  </h2>
                </div>
                <span className="text-[11px] text-[#717182]">
                  Canonical URL, JSON-LD schema validation &amp; raw-vs-rendered word delta
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
                    <tr>
                      <th className="px-4 py-2.5 font-medium">URL &amp; Title</th>
                      <th className="px-3 py-2.5 font-medium">Status</th>
                      <th className="px-3 py-2.5 font-medium">Canonical URL</th>
                      <th className="px-3 py-2.5 font-medium">Schema / JSON-LD</th>
                      <th className="px-3 py-2.5 text-right font-medium">Words (Raw → Rendered)</th>
                      <th className="px-4 py-2.5 text-right font-medium">In / Out Links</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#262633]">
                    {activeAudit.pages.map((p) => {
                      const schemaErrs = Array.isArray(p.schemaErrors) ? p.schemaErrors : [];
                      const rawWords = typeof p.rawWordCount === 'number' ? p.rawWordCount : null;
                      const wordDelta = rawWords !== null ? p.wordCount - rawWords : null;
                      const canonicalMatches = p.canonicalUrl
                        ? p.canonicalUrl.replace(/\/$/, '') === p.url.replace(/\/$/, '')
                        : false;

                      return (
                        <tr key={p.id} className="hover:bg-[#18181F]">
                          <td className="max-w-xs px-4 py-2.5">
                            <div className="truncate font-mono text-[11px] text-[#F5F5F7]" title={p.url}>
                              {p.url}
                            </div>
                            <div className="truncate text-[11px] text-[#717182]">{p.title || '(no title)'}</div>
                          </td>
                          <td className="px-3 py-2.5 font-mono tabular-nums text-[#D4D4DE]">{p.statusCode}</td>
                          <td className="px-3 py-2.5">
                            {p.canonicalUrl ? (
                              <span
                                title={p.canonicalUrl}
                                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] ${
                                  canonicalMatches
                                    ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300'
                                    : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                                }`}
                              >
                                {canonicalMatches ? (
                                  <CheckCircle2 className="h-3 w-3" />
                                ) : (
                                  <AlertTriangle className="h-3 w-3" />
                                )}
                                <span>{canonicalMatches ? 'Self-canonical' : 'Diff canonical'}</span>
                              </span>
                            ) : (
                              <span className="rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                                Missing canonical
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="flex flex-wrap items-center gap-1">
                              {(p.jsonldTypes ?? []).map((t) => (
                                <span
                                  key={t}
                                  className="rounded border border-[#343446] bg-[#121216] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1B0]"
                                >
                                  {t}
                                </span>
                              ))}
                              {schemaErrs.length > 0 ? (
                                <span
                                  title={schemaErrs
                                    .map((e) => (typeof e === 'string' ? e : e.message ?? e.code ?? 'Schema error'))
                                    .join('; ')}
                                  className="rounded border border-[#F43F5E]/35 bg-[#F43F5E]/12 px-1.5 py-0.5 text-[10px] font-semibold text-[#FB7185]"
                                >
                                  {schemaErrs.length} schema error{schemaErrs.length === 1 ? '' : 's'}
                                </span>
                              ) : (p.jsonldTypes ?? []).length === 0 ? (
                                <span className="text-[11px] text-[#717182]">None</span>
                              ) : (
                                <span className="text-[10px] text-emerald-300">Valid</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                            <div className="text-[#F5F5F7]">{p.wordCount}</div>
                            {wordDelta !== null && (
                              <div
                                className={`text-[10px] ${
                                  wordDelta > 150 ? 'text-amber-300' : 'text-[#717182]'
                                }`}
                              >
                                raw {rawWords} ({wordDelta >= 0 ? '+' : ''}
                                {wordDelta} JS Δ)
                              </div>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#A1A1B0]">
                            {p.internalLinksIn ?? '—'} / {p.internalLinksOut ?? 0}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Audit Comparison Panel */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262633] pb-3">
          <div className="flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-[#8B5CF6]" />
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Audit Comparison (Historical or Own vs. Competitor)</h2>
              <p className="text-[11px] text-[#717182]">
                Compare two completed audits to track resolved/new findings, score deltas, and structured-data coverage.
              </p>
            </div>
          </div>
          {comparison?.comparisonKind && (
            <span className="rounded border border-[#8B5CF6]/35 bg-[#7C3AED]/15 px-2 py-0.5 text-[11px] font-semibold text-[#C4B5FD]">
              {comparison.comparisonKind}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <label className="inline-flex items-center gap-2 text-[#A1A1B0]">
            <span>Baseline Audit</span>
            <select
              value={baselineCompareId}
              onChange={(e) => setBaselineCompareId(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
            >
              <option value="">Select baseline…</option>
              {completedAudits.map((a) => (
                <option key={a.id} value={a.id}>
                  [{a.targetKind ?? 'OWN'}] {a.rootUrl} ({new Date(a.createdAt).toLocaleDateString()})
                </option>
              ))}
            </select>
          </label>

          <label className="inline-flex items-center gap-2 text-[#A1A1B0]">
            <span>Target Audit</span>
            <select
              value={targetCompareId}
              onChange={(e) => setTargetCompareId(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
            >
              <option value="">Select target…</option>
              {completedAudits.map((a) => (
                <option key={a.id} value={a.id}>
                  [{a.targetKind ?? 'OWN'}] {a.rootUrl} ({new Date(a.createdAt).toLocaleDateString()})
                </option>
              ))}
            </select>
          </label>

          <button
            type="button"
            disabled={!baselineCompareId || !targetCompareId || baselineCompareId === targetCompareId || loadingCompare}
            onClick={() => void runCompare()}
            className="rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs font-semibold text-[#F5F5F7] hover:bg-[#20202A] disabled:opacity-40"
          >
            {loadingCompare ? 'Comparing…' : 'Compare Audits'}
          </button>
        </div>

        {compareError && (
          <div className="rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FB7185]">
            {compareError instanceof Error ? compareError.message : 'Unable to compare selected audits.'}
          </div>
        )}

        {comparison && (() => {
          const scoreDelta = comparison.deltas?.overallScoreDelta ?? comparison.scoreDelta;
          const pageDelta = comparison.deltas?.pagesCrawledDelta ?? comparison.pageCountDelta;
          const sdDelta =
            comparison.deltas?.structuredDataCoverageDelta ??
            comparison.structuredData?.coverageDelta ??
            comparison.structuredDataCoverageDelta;
          return (
          <div className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3.5">
                <div className="text-[10px] uppercase tracking-wider text-[#717182]">Heuristic Score Delta</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[#F5F5F7] tabular-nums">
                  {typeof scoreDelta === 'number'
                    ? `${scoreDelta >= 0 ? '+' : ''}${scoreDelta.toFixed(1)}`
                    : '—'}
                </div>
              </div>
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3.5">
                <div className="text-[10px] uppercase tracking-wider text-[#717182]">Pages Crawled Delta</div>
                <div className="mt-1 font-mono text-lg font-semibold text-[#D4D4DE] tabular-nums">
                  {typeof pageDelta === 'number'
                    ? `${pageDelta >= 0 ? '+' : ''}${pageDelta}`
                    : '—'}
                </div>
              </div>
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3.5">
                <div className="text-[10px] uppercase tracking-wider text-[#717182]">Structured Data Delta</div>
                <div className="mt-1 font-mono text-lg font-semibold text-sky-300 tabular-nums">
                  {typeof sdDelta === 'number'
                    ? `${sdDelta >= 0 ? '+' : ''}${(sdDelta * 100).toFixed(1)} pp`
                    : '—'}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
              <div className="rounded-lg border border-[#F43F5E]/25 bg-[#18181F] p-3.5">
                <h3 className="text-xs font-semibold text-[#FB7185]">
                  New Findings ({comparison.newFindings?.length ?? 0})
                </h3>
                <ul className="mt-2 space-y-1.5 text-[11px] text-[#D4D4DE]">
                  {(comparison.newFindings ?? []).slice(0, 10).map((f, i) => (
                    <li key={`${f.code}-${i}`} className="rounded border border-[#262633] bg-[#121216] p-2">
                      <div className="font-mono text-[10px] text-[#717182]">
                        {f.severity} · {f.code} {f.assertionType ? `· ${f.assertionType}` : ''}
                      </div>
                      <div>{f.message}</div>
                    </li>
                  ))}
                  {(comparison.newFindings ?? []).length === 0 && (
                    <li className="text-[#717182]">No new findings.</li>
                  )}
                </ul>
              </div>

              <div className="rounded-lg border border-emerald-500/25 bg-[#18181F] p-3.5">
                <h3 className="text-xs font-semibold text-emerald-300">
                  Resolved Findings ({comparison.resolvedFindings?.length ?? 0})
                </h3>
                <ul className="mt-2 space-y-1.5 text-[11px] text-[#D4D4DE]">
                  {(comparison.resolvedFindings ?? []).slice(0, 10).map((f, i) => (
                    <li key={`${f.code}-${i}`} className="rounded border border-[#262633] bg-[#121216] p-2">
                      <div className="font-mono text-[10px] text-[#717182]">
                        {f.severity} · {f.code}
                      </div>
                      <div>{f.message}</div>
                    </li>
                  ))}
                  {(comparison.resolvedFindings ?? []).length === 0 && (
                    <li className="text-[#717182]">No resolved findings.</li>
                  )}
                </ul>
              </div>

              <div className="rounded-lg border border-[#343446] bg-[#18181F] p-3.5">
                <h3 className="text-xs font-semibold text-[#A1A1B0]">
                  Persistent Findings ({comparison.persistentFindings?.length ?? 0})
                </h3>
                <ul className="mt-2 space-y-1.5 text-[11px] text-[#D4D4DE]">
                  {(comparison.persistentFindings ?? []).slice(0, 10).map((f, i) => (
                    <li key={`${f.code}-${i}`} className="rounded border border-[#262633] bg-[#121216] p-2">
                      <div className="font-mono text-[10px] text-[#717182]">
                        {f.severity} · {f.code}
                      </div>
                      <div>{f.message}</div>
                    </li>
                  ))}
                  {(comparison.persistentFindings ?? []).length === 0 && (
                    <li className="text-[#717182]">No persistent findings.</li>
                  )}
                </ul>
              </div>
            </div>
          </div>
          );
        })()}
      </div>
    </div>
  );
}
