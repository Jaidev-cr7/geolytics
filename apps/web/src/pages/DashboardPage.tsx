import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { EvidenceBadge, SampleSize } from '../components/EvidenceBadge';
import { apiFetch } from '../lib/api';

interface OverviewResponse {
  evidenceType: 'LLM_BENCHMARK';
  n: number;
  models: string[];
  primaryBrand: { id: string; name: string } | null;
  metrics: Array<{
    brandId: string;
    brandName: string;
    kind: 'PRIMARY' | 'COMPETITOR';
    servedModel: string;
    promptCount: number;
    responseCount: number;
    mentionRate: number;
    shareOfVoice: number;
    conditionalProminence: number;
    insufficientData: boolean;
  }>;
  webSearchSummary: {
    evidenceType: 'WEB_SEARCH';
    n: number;
    ownedDomainVisibilityRate: number;
  };
  warnings: string[];
}

export function DashboardPage() {
  const { orgId } = useParams<{ orgId: string }>();

  const { data, isLoading } = useQuery({
    queryKey: ['overview', orgId],
    queryFn: () => apiFetch<OverviewResponse>(`/orgs/${orgId}/analytics/overview`),
    enabled: Boolean(orgId),
  });

  if (isLoading) return <div className="text-sm text-slate-500">Loading overview…</div>;

  const primaryMetrics = (data?.metrics ?? []).filter((m) => m.kind === 'PRIMARY');
  const firstModel = data?.models[0];
  const compChartData = (data?.metrics ?? [])
    .filter((m) => !firstModel || m.servedModel === firstModel)
    .map((m) => ({
      name: m.brandName,
      mentionRatePct: Math.round(m.mentionRate * 100),
      sovPct: Math.round(m.shareOfVoice * 100),
    }));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Visibility Overview</h1>
          <p className="text-sm text-slate-500">
            Controlled LLM benchmark observations kept strictly separate from independent Tavily web search.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <EvidenceBadge type="LLM_BENCHMARK" model={firstModel} />
          <SampleSize n={data?.n ?? 0} unit="responses" />
        </div>
      </div>

      {data?.warnings?.map((w) => (
        <div key={w} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          {w}
        </div>
      ))}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-4">
        {primaryMetrics.length > 0 ? (
          primaryMetrics.slice(0, 1).map((pm) => (
            <>
              <div key="mr" className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">Brand Mention Rate ({pm.servedModel})</div>
                <div className="mt-2 text-2xl font-bold text-slate-900">
                  {Math.round(pm.mentionRate * 100)}%
                </div>
                <div className="mt-2">
                  <SampleSize n={pm.promptCount} unit="prompts" />
                </div>
              </div>
              <div key="sov" className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">Share of Voice (Presence)</div>
                <div className="mt-2 text-2xl font-bold text-indigo-700">
                  {Math.round(pm.shareOfVoice * 100)}%
                </div>
                <div className="mt-1 text-xs text-slate-500">Macro-averaged across prompts</div>
              </div>
              <div key="prom" className="rounded-xl border border-slate-200 bg-white p-4">
                <div className="text-xs font-medium text-slate-500">Conditional Prominence</div>
                <div className="mt-2 text-2xl font-bold text-slate-900">
                  {pm.conditionalProminence.toFixed(2)}
                </div>
                <div className="mt-1 text-xs text-slate-500">1/rank when mentioned</div>
              </div>
            </>
          ))
        ) : (
          <div className="col-span-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-600">
            Configure a primary brand, add prompts, and trigger a benchmark run to compute LLM visibility metrics.
          </div>
        )}

        <div className="rounded-xl border border-sky-200 bg-sky-50/40 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-sky-900">Owned-Domain Web Visibility</span>
            <EvidenceBadge type="WEB_SEARCH" />
          </div>
          <div className="mt-2 text-2xl font-bold text-sky-900">
            {Math.round((data?.webSearchSummary.ownedDomainVisibilityRate ?? 0) * 100)}%
          </div>
          <div className="mt-2">
            <SampleSize n={data?.webSearchSummary.n ?? 0} unit="searched prompts" />
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-4 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Brand vs. Competitor Mention Rate</h2>
            <p className="text-xs text-slate-500">
              {firstModel ? `Model: ${firstModel}` : 'No model observations yet'} · Never pooled across models
            </p>
          </div>
          <Link
            to={`/app/${orgId}/analytics/trends`}
            className="text-sm font-medium text-indigo-600 hover:underline"
          >
            View Historical Trends →
          </Link>
        </div>

        {compChartData.length > 0 ? (
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={compChartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="name" />
                <YAxis unit="%" domain={[0, 100]} />
                <Tooltip />
                <Bar dataKey="mentionRatePct" name="Mention Rate (%)" fill="#4f46e5" radius={[4, 4, 0, 0]} />
                <Bar dataKey="sovPct" name="Share of Voice (%)" fill="#0ea5e9" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="py-12 text-center text-sm text-slate-500">
            No benchmark data yet. Run a benchmark from the Prompts or Runs page.
          </div>
        )}
      </div>
    </div>
  );
}
