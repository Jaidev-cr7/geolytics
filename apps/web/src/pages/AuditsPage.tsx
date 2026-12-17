import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { apiFetch } from '../lib/api';

export function AuditsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();

  const { data: brandsData } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () =>
      apiFetch<{ brands: Array<{ id: string; kind: string; name: string; websiteUrl: string }> }>(
        `/orgs/${orgId}/brands`,
      ),
    enabled: Boolean(orgId),
  });

  const { data: auditsData } = useQuery({
    queryKey: ['audits', orgId],
    queryFn: () =>
      apiFetch<{
        audits: Array<{
          id: string;
          rootUrl: string;
          status: string;
          pagesCrawled: number;
          summaryScores: { overallHeuristicScore?: number; highSeverityFindings?: number };
          createdAt: string;
        }>;
      }>(`/orgs/${orgId}/audits`),
    enabled: Boolean(orgId),
  });

  const primaryBrand = brandsData?.brands.find((b) => b.kind === 'PRIMARY');

  const startAudit = useMutation({
    mutationFn: () =>
      apiFetch(`/orgs/${orgId}/audits`, {
        method: 'POST',
        body: JSON.stringify({ brandId: primaryBrand!.id, maxPages: 25 }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['audits', orgId] }),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Website GEO Audit (Basic Structured)</h1>
          <p className="text-sm text-slate-500">
            SSRF-guarded crawl of your registered primary brand domain (≤ 25 pages, robots.txt respected).
          </p>
        </div>
        {primaryBrand && (
          <button
            type="button"
            disabled={startAudit.isPending}
            onClick={() => startAudit.mutate()}
            className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Audit {primaryBrand.name}
          </button>
        )}
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-100 p-3 text-xs text-slate-700">
        <strong>Disclaimer:</strong> Audit findings reflect content-quality and machine-readability best practices. They do not guarantee inclusion or citations in AI-generated answers.
      </div>

      <div className="space-y-3">
        {(auditsData?.audits ?? []).map((a) => (
          <div key={a.id} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white p-4">
            <div>
              <div className="font-semibold text-slate-900">{a.rootUrl}</div>
              <div className="text-xs text-slate-500">
                Status: {a.status} · Pages crawled: {a.pagesCrawled} · {new Date(a.createdAt).toLocaleString()}
              </div>
            </div>
            <div className="text-right text-sm font-semibold text-indigo-700">
              {a.summaryScores.overallHeuristicScore !== undefined
                ? `Heuristic ${a.summaryScores.overallHeuristicScore}/100`
                : '—'}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
