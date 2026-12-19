import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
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
    totalRuns?: number;
    ownedDomainVisibilityRate: number;
  };
  warnings: string[];
}

interface SentimentResponse {
  evidenceType: string;
  n: number;
  model: { name: string; version: string; kind: string } | null;
  activeModel?: { name: string; version: string; kind: string } | null;
  warning?: string | null;
  distribution: Array<{ label: string; count: number; share: number }>;
}

const SENTIMENT_COLORS: Record<string, string> = {
  POSITIVE: 'bg-emerald-400',
  NEGATIVE: 'bg-red-400',
  NEUTRAL: 'bg-zinc-400',
  MIXED: 'bg-amber-400',
};

export function DashboardPage() {
  const { orgId } = useParams<{ orgId: string }>();

  const { data, isLoading } = useQuery({
    queryKey: ['overview', orgId],
    queryFn: () => apiFetch<OverviewResponse>(`/orgs/${orgId}/analytics/overview`),
    enabled: Boolean(orgId),
  });

  const { data: sentiment } = useQuery({
    queryKey: ['sentiment-overview', orgId],
    queryFn: () => apiFetch<SentimentResponse>(`/orgs/${orgId}/analytics/sentiment?evidenceType=LLM_BENCHMARK`),
    enabled: Boolean(orgId),
  });

  if (isLoading) {
    return <div className="py-10 text-xs text-[#71717A]">Loading workspace telemetry…</div>;
  }

  const primaryMetric = (data?.metrics ?? []).find((m) => m.kind === 'PRIMARY') ?? null;
  const firstModel = data?.models[0];
  const activeMetrics = (data?.metrics ?? []).filter((m) => !firstModel || m.servedModel === firstModel);
  const compChartData = activeMetrics.map((m) => ({
    name: m.brandName,
    mentionRatePct: Math.round(m.mentionRate * 100),
    sovPct: Math.round(m.shareOfVoice * 100),
  }));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#232329] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F4F4F6]">Visibility Overview</h1>
          <p className="mt-1 text-xs text-[#A1A1AA]">
            Controlled LLM benchmark observations kept strictly separate from independent Tavily web search.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EvidenceBadge type="LLM_BENCHMARK" model={firstModel} />
          <SampleSize n={data?.n ?? 0} unit="responses" />
        </div>
      </div>

      {data?.warnings?.map((w) => (
        <div
          key={w}
          className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300"
        >
          {w}
        </div>
      ))}

      {/* Compact KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {primaryMetric ? (
          <>
            <div className="rounded-lg border border-[#232329] bg-[#111114] p-4">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                Brand Mention Rate
              </div>
              <div className="mt-2 flex items-baseline justify-between">
                <span className="text-2xl font-semibold tracking-tight text-[#F4F4F6] tabular-nums">
                  {Math.round(primaryMetric.mentionRate * 100)}%
                </span>
                <SampleSize n={primaryMetric.promptCount} unit="prompts" />
              </div>
              <div className="mt-1.5 truncate font-mono text-[11px] text-[#71717A]">
                {primaryMetric.brandName} · {primaryMetric.servedModel}
              </div>
            </div>

            <div className="rounded-lg border border-[#232329] bg-[#111114] p-4">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                Share of Voice (Presence)
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-[#A78BFA] tabular-nums">
                {Math.round(primaryMetric.shareOfVoice * 100)}%
              </div>
              <div className="mt-1.5 text-[11px] text-[#71717A]">Macro-averaged across prompts</div>
            </div>

            <div className="rounded-lg border border-[#232329] bg-[#111114] p-4">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
                Conditional Prominence
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-[#F4F4F6] tabular-nums">
                {primaryMetric.conditionalProminence.toFixed(2)}
              </div>
              <div className="mt-1.5 text-[11px] text-[#71717A]">Mean 1/rank when mentioned</div>
            </div>
          </>
        ) : (
          <div className="rounded-lg border border-[#232329] bg-[#111114] p-4 text-xs text-[#A1A1AA] sm:col-span-2 lg:col-span-3">
            Configure a primary brand, add prompts, and trigger a benchmark run to compute LLM visibility metrics.
          </div>
        )}

        <div className="rounded-lg border border-[#232329] bg-[#111114] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#71717A]">
              Owned Web Visibility
            </span>
            <EvidenceBadge type="WEB_SEARCH" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-semibold tracking-tight text-sky-300 tabular-nums">
              {Math.round((data?.webSearchSummary.ownedDomainVisibilityRate ?? 0) * 100)}%
            </span>
            <SampleSize n={data?.webSearchSummary.n ?? 0} unit="prompts" />
          </div>
          <div className="mt-1.5 text-[11px] text-[#71717A]">
            Independent Tavily web search evidence
          </div>
        </div>
      </div>

      {/* Main Analytics Split: Chart + Sentiment Breakdown */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-lg border border-[#232329] bg-[#111114] p-5 lg:col-span-2">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#F4F4F6]">Brand vs. Competitor Visibility</h2>
              <p className="mt-0.5 text-xs text-[#71717A]">
                {firstModel ? `Model: ${firstModel}` : 'No model observations yet'} · Never pooled across models
              </p>
            </div>
            <div className="flex items-center gap-4">
              <div className="flex items-center gap-3 text-[11px] text-[#A1A1AA]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-[#8B5CF6]" aria-hidden="true" />
                  Mention Rate
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-[#3F3F46]" aria-hidden="true" />
                  Share of Voice
                </span>
              </div>
              <Link
                to={`/app/${orgId}/analytics/trends`}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#A78BFA] hover:text-[#C4B5FD]"
              >
                <span>Historical Trends</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {compChartData.length > 0 ? (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={compChartData} barGap={6}>
                  <CartesianGrid stroke="#232329" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: '#A1A1AA', fontSize: 12 }}
                    axisLine={{ stroke: '#232329' }}
                    tickLine={false}
                  />
                  <YAxis
                    unit="%"
                    domain={[0, 100]}
                    tick={{ fill: '#71717A', fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(255,255,255,0.03)' }}
                    contentStyle={{
                      backgroundColor: '#18181C',
                      border: '1px solid #27272E',
                      borderRadius: '6px',
                      fontSize: '12px',
                      color: '#F4F4F6',
                    }}
                  />
                  <Bar dataKey="mentionRatePct" name="Mention Rate (%)" fill="#8B5CF6" radius={[3, 3, 0, 0]} maxBarSize={36} />
                  <Bar dataKey="sovPct" name="Share of Voice (%)" fill="#3F3F46" radius={[3, 3, 0, 0]} maxBarSize={36} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-[#71717A]">
              No benchmark data yet. Run a benchmark from the Prompts or Runs page.
            </div>
          )}
        </div>

        {/* Sentiment Distribution Panel */}
        <div className="rounded-lg border border-[#232329] bg-[#111114] p-5 flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F4F4F6]">LLM Mention Sentiment</h2>
              <SampleSize n={sentiment?.n ?? 0} unit="mentions" />
            </div>
            <p className="mt-1 font-mono text-[11px] text-[#71717A]">
              {sentiment?.model ? `${sentiment.model.name} (${sentiment.model.version})` : 'No model scored'}
            </p>

            {sentiment?.warning && (
              <div className="mt-3 rounded border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-300">
                {sentiment.warning}
              </div>
            )}

            <div className="mt-4 space-y-3">
              {(sentiment?.distribution ?? []).map((item) => {
                const pct = Math.round(item.share * 100);
                return (
                  <div key={item.label}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#D4D4D8]">{item.label}</span>
                      <span className="font-mono text-[11px] text-[#A1A1AA] tabular-nums">
                        {item.count} ({pct}%)
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#1C1C22]">
                      <div
                        className={`h-full rounded-full ${SENTIMENT_COLORS[item.label] ?? 'bg-[#8B5CF6]'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {(!sentiment || sentiment.n === 0) && (
                <p className="py-6 text-xs text-[#71717A]">No scored LLM benchmark mentions yet.</p>
              )}
            </div>
          </div>

          <div className="mt-4 border-t border-[#232329] pt-3">
            <Link
              to={`/app/${orgId}/settings/ml`}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#A1A1AA] hover:text-[#F4F4F6]"
            >
              <span>Inspect ML model registry</span>
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </div>

      {/* Compact Brand Comparison Table */}
      {activeMetrics.length > 0 && (
        <div className="overflow-hidden rounded-lg border border-[#232329] bg-[#111114]">
          <div className="border-b border-[#232329] px-5 py-3">
            <h2 className="text-sm font-semibold text-[#F4F4F6]">Brand Comparison Matrix</h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#232329] bg-[#141418] text-[11px] uppercase tracking-wider text-[#71717A]">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Brand</th>
                  <th className="px-4 py-2.5 font-medium">Role</th>
                  <th className="px-4 py-2.5 font-medium text-right">Mention Rate</th>
                  <th className="px-4 py-2.5 font-medium text-right">Share of Voice</th>
                  <th className="px-4 py-2.5 font-medium text-right">Prominence</th>
                  <th className="px-5 py-2.5 font-medium text-right">Prompts</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#232329]">
                {activeMetrics.map((m) => (
                  <tr key={`${m.brandId}-${m.servedModel}`} className="transition-colors hover:bg-[#18181C]">
                    <td className="px-5 py-2.5 font-medium text-[#F4F4F6]">{m.brandName}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          m.kind === 'PRIMARY'
                            ? 'border-[#8B5CF6]/30 bg-[#8B5CF6]/12 text-[#C4B5FD]'
                            : 'border-[#27272E] bg-[#18181C] text-[#A1A1AA]'
                        }`}
                      >
                        {m.kind}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#F4F4F6]">
                      {(m.mentionRate * 100).toFixed(1)}%
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#A78BFA]">
                      {(m.shareOfVoice * 100).toFixed(1)}%
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#D4D4D8]">
                      {m.conditionalProminence.toFixed(2)}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-[#71717A]">
                      {m.promptCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
