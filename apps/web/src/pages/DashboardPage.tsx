import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, Radar } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  ChangeStatusBadge,
  EvidenceBadge,
  EvidenceStrip,
  ModelRoutingBadge,
  SampleSize,
  type EvidenceSummaryData,
} from '../components/EvidenceBadge';
import { apiFetch, type PeriodComparisonData, type PeriodComparisonGridPayload } from '../lib/api';

interface CiRange {
  lower: number;
  upper: number;
}

interface OverviewMetric {
  brandId: string;
  brandName: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  provider?: string;
  servedModel: string;
  requestedModels?: string[];
  routingMismatchCount?: number;
  promptCount: number;
  responseCount: number;
  avgRepsPerPrompt?: number;
  minRepsPerPrompt?: number;
  mentionRate: number;
  mentionRateCi?: CiRange | null;
  shareOfVoice: number;
  shareOfVoiceCi?: CiRange | null;
  conditionalProminence: number;
  unconditionalProminence?: number;
  insufficientData: boolean;
  periodComparison?: PeriodComparisonData | null;
}

interface OverviewResponse {
  evidenceType: 'LLM_BENCHMARK';
  disclaimer?: string;
  n: number;
  models: string[];
  primaryBrand: { id: string; name: string } | null;
  evidence?: EvidenceSummaryData | null;
  periodComparison?:
    | PeriodComparisonData
    | PeriodComparisonGridPayload
    | Record<string, PeriodComparisonData>
    | null;
  metrics: OverviewMetric[];
  webSearchSummary: {
    evidenceType: 'WEB_SEARCH';
    n: number;
    totalRuns?: number;
    ownedDomainVisibilityRate: number;
  };
  searchGroundingSummary?: {
    evidenceType: 'SEARCH_GROUNDING';
    n: number;
    citationCount?: number;
  } | null;
  warnings: string[];
}

interface SentimentResponse {
  evidenceType: string;
  n: number;
  mentionLevel?: boolean;
  model: { name: string; version: string; kind: string } | null;
  activeModel?: { name: string; version: string; kind: string } | null;
  warning?: string | null;
  distribution: Array<{ label: string; count: number; share: number }>;
}

const SENTIMENT_COLORS: Record<string, string> = {
  POSITIVE: 'bg-emerald-400',
  NEGATIVE: 'bg-[#FB7185]',
  NEUTRAL: 'bg-[#717182]',
  MIXED: 'bg-amber-400',
};

function formatCiPct(ci?: CiRange | null): string | null {
  if (!ci || typeof ci.lower !== 'number' || typeof ci.upper !== 'number') return null;
  return `95% CI ${(ci.lower * 100).toFixed(1)}%–${(ci.upper * 100).toFixed(1)}%`;
}

function extractComparison(
  pc?: PeriodComparisonData | PeriodComparisonGridPayload | Record<string, PeriodComparisonData> | null,
  brandId?: string,
  servedModel?: string,
): PeriodComparisonData | null {
  if (!pc) return null;
  if ('comparisons' in pc && Array.isArray(pc.comparisons)) {
    return (
      pc.comparisons.find(
        (c) =>
          (!brandId || c.brandId === brandId) &&
          (!servedModel || !c.servedModel || c.servedModel === servedModel),
      ) ?? null
    );
  }
  if ('status' in pc && typeof pc.status === 'string') {
    return pc as PeriodComparisonData;
  }
  if (brandId && brandId in pc) {
    return (pc as Record<string, PeriodComparisonData>)[brandId] ?? null;
  }
  return null;
}

function extractCiBounds(pc: PeriodComparisonData | null): { lower: number | null; upper: number | null } {
  if (!pc) return { lower: null, upper: null };
  if (typeof pc.ciLower === 'number' && typeof pc.ciUpper === 'number') {
    return { lower: pc.ciLower, upper: pc.ciUpper };
  }
  if (Array.isArray(pc.ci) && pc.ci.length === 2) {
    return { lower: pc.ci[0], upper: pc.ci[1] };
  }
  if (pc.ci && !Array.isArray(pc.ci)) {
    return { lower: pc.ci.lower, upper: pc.ci.upper };
  }
  return { lower: null, upper: null };
}

export function DashboardPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const navigate = useNavigate();
  const [quickQuestion, setQuickQuestion] = useState('');
  const [selectedModel, setSelectedModel] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [compareFrom, setCompareFrom] = useState('');
  const [compareTo, setCompareTo] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['overview', orgId, fromDate, toDate, compareFrom, compareTo],
    queryFn: () => {
      const params = new URLSearchParams();
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      if (compareFrom) params.set('compareFrom', compareFrom);
      if (compareTo) params.set('compareTo', compareTo);
      const qs = params.toString();
      return apiFetch<OverviewResponse>(`/orgs/${orgId}/analytics/overview${qs ? `?${qs}` : ''}`);
    },
    enabled: Boolean(orgId),
  });

  const { data: sentiment } = useQuery({
    queryKey: ['sentiment-overview', orgId, fromDate, toDate],
    queryFn: () => {
      const params = new URLSearchParams({ evidenceType: 'LLM_BENCHMARK' });
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      return apiFetch<SentimentResponse>(`/orgs/${orgId}/analytics/sentiment?${params.toString()}`);
    },
    enabled: Boolean(orgId),
  });

  if (isLoading) {
    return <div className="py-10 text-xs text-[#717182]">Loading workspace overview…</div>;
  }

  const availableModels = data?.models ?? [];
  const activeModel =
    selectedModel && availableModels.includes(selectedModel) ? selectedModel : availableModels[0];
  const activeMetrics = (data?.metrics ?? []).filter((m) => !activeModel || m.servedModel === activeModel);
  const primaryMetric = activeMetrics.find((m) => m.kind === 'PRIMARY') ?? null;

  const primaryComparison =
    primaryMetric?.periodComparison ??
    extractComparison(data?.periodComparison, primaryMetric?.brandId, primaryMetric?.servedModel);
  const primaryCompCi = extractCiBounds(primaryComparison);

  const compChartData = activeMetrics.map((m) => ({
    name: m.brandName,
    mentionRatePct: Math.round(m.mentionRate * 100),
    sovPct: Math.round(m.shareOfVoice * 100),
  }));

  const fallbackPromptCount = primaryMetric?.promptCount ?? activeMetrics[0]?.promptCount ?? 0;

  return (
    <div className="space-y-6">
      {/* Header + Primary Action */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Visibility Overview</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Controlled LLM benchmark metrics kept strictly separate from search grounding and independent web search evidence. Measured via provider API; not consumer AI apps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <EvidenceBadge type="LLM_BENCHMARK" model={activeModel} />
          <EvidenceBadge type="WEB_SEARCH" />
          <Link
            to={`/app/${orgId}/live-check`}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#7C3AED] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#6D28D9]"
          >
            <Radar className="h-3.5 w-3.5" />
            <span>Run Live Check</span>
          </Link>
        </div>
      </div>

      {/* Evidence Provenance Strip */}
      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={fallbackPromptCount}
        fallbackResponseCount={data?.n ?? 0}
        fallbackModels={availableModels}
      />

      {/* Filter & Period Comparison Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#262633] bg-[#121216] p-3.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {availableModels.length > 1 && (
            <label className="inline-flex items-center gap-1.5 text-[#A1A1B0]">
              <span>Served model</span>
              <select
                value={activeModel ?? ''}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1 font-mono text-xs text-[#F5F5F7]"
              >
                {availableModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="inline-flex items-center gap-1.5 text-[#717182]">
            <span>Period</span>
            <input
              type="date"
              aria-label="Current period start"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
            <span>–</span>
            <input
              type="date"
              aria-label="Current period end"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 text-[#717182]">
            <span>Compare baseline</span>
            <input
              type="date"
              aria-label="Baseline comparison start"
              value={compareFrom}
              onChange={(e) => setCompareFrom(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
            <span>–</span>
            <input
              type="date"
              aria-label="Baseline comparison end"
              value={compareTo}
              onChange={(e) => setCompareTo(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
          </label>
          {(fromDate || toDate || compareFrom || compareTo) && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
                setCompareFrom('');
                setCompareTo('');
              }}
              className="rounded-md border border-[#262633] px-2 py-1 text-[11px] text-[#A1A1B0] hover:bg-[#18181F] hover:text-[#F5F5F7]"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Quick Live Check Bar */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const q = quickQuestion.trim();
          navigate(q ? `/app/${orgId}/live-check?q=${encodeURIComponent(q)}` : `/app/${orgId}/live-check`);
        }}
        className="flex flex-col gap-2.5 rounded-xl border border-[#262633] bg-[#121216] p-3.5 sm:flex-row sm:items-center"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          <Radar className="h-4 w-4 shrink-0 text-[#8B5CF6]" strokeWidth={1.75} />
          <input
            type="text"
            aria-label="Ask a question for a live brand visibility check"
            value={quickQuestion}
            onChange={(e) => setQuickQuestion(e.target.value)}
            placeholder="Run a single-sample live check: e.g. Which payment gateway has the best developer docs?"
            className="min-w-0 flex-1 border-0 bg-transparent px-1 py-1 text-sm text-[#F5F5F7] placeholder:text-[#717182] focus-visible:outline-none"
          />
        </div>
        <button
          type="submit"
          className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-[#343446] bg-[#18181F] px-3.5 py-2 text-xs font-medium text-[#F5F5F7] transition-colors hover:border-[#8B5CF6]/50 hover:bg-[#20202A]"
        >
          <span>Check Now</span>
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
      </form>

      {data?.warnings?.map((w) => (
        <div
          key={w}
          className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300"
        >
          {w}
        </div>
      ))}

      {/* Compact KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {primaryMetric ? (
          <>
            <div className="rounded-xl border border-[#262633] bg-[#121216] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium uppercase tracking-wider text-[#717182]">
                  Brand Mention Rate
                </span>
                {primaryComparison && (
                  <ChangeStatusBadge
                    status={primaryComparison.status}
                    delta={primaryComparison.delta ?? primaryComparison.pointDelta}
                    ciLower={primaryCompCi.lower}
                    ciUpper={primaryCompCi.upper}
                    pValue={primaryComparison.pValue}
                    adjustedPValue={primaryComparison.adjustedPValue}
                    exploratory={primaryComparison.exploratory}
                  />
                )}
              </div>
              <div className="mt-2 flex items-baseline justify-between gap-2">
                <span className="text-2xl font-semibold tracking-tight text-[#F5F5F7] tabular-nums">
                  {(primaryMetric.mentionRate * 100).toFixed(1)}%
                </span>
                <SampleSize n={primaryMetric.promptCount} unit="prompts" />
              </div>
              {formatCiPct(primaryMetric.mentionRateCi) && (
                <div className="mt-1 font-mono text-[11px] text-[#A1A1B0] tabular-nums">
                  {formatCiPct(primaryMetric.mentionRateCi)} (bootstrap)
                </div>
              )}
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#717182]">
                <span className="truncate">
                  {primaryMetric.brandName} · {primaryMetric.servedModel}
                </span>
                {(primaryMetric.routingMismatchCount ?? 0) > 0 && (
                  <ModelRoutingBadge
                    routing="MISMATCH"
                    requestedModel={primaryMetric.requestedModels?.[0]}
                    servedModel={primaryMetric.servedModel}
                  />
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[#262633] bg-[#121216] p-4">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#717182]">
                Share of Voice
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-[#A855F7] tabular-nums">
                {(primaryMetric.shareOfVoice * 100).toFixed(1)}%
              </div>
              {formatCiPct(primaryMetric.shareOfVoiceCi) ? (
                <div className="mt-1 font-mono text-[11px] text-[#A1A1B0] tabular-nums">
                  {formatCiPct(primaryMetric.shareOfVoiceCi)}
                </div>
              ) : null}
              <div className="mt-1.5 text-[11px] text-[#717182]">Presence-based across tracked brands</div>
            </div>

            <div className="rounded-xl border border-[#262633] bg-[#121216] p-4">
              <div className="text-[11px] font-medium uppercase tracking-wider text-[#717182]">
                Conditional Prominence
              </div>
              <div className="mt-2 text-2xl font-semibold tracking-tight text-[#F5F5F7] tabular-nums">
                {primaryMetric.conditionalProminence.toFixed(2)}
              </div>
              {typeof primaryMetric.unconditionalProminence === 'number' && (
                <div className="mt-1 font-mono text-[11px] text-[#A1A1B0] tabular-nums">
                  Unconditional (macro): {primaryMetric.unconditionalProminence.toFixed(2)}
                </div>
              )}
              <div className="mt-1.5 text-[11px] text-[#717182]">Valid-rank mean 1/rank when mentioned</div>
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-[#262633] bg-[#121216] p-4 text-xs text-[#A1A1B0] sm:col-span-2 lg:col-span-3">
            Configure a primary brand and run a benchmark to populate LLM visibility metrics.
          </div>
        )}

        <div className="rounded-xl border border-[#262633] bg-[#121216] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wider text-[#717182]">
              Owned Web Visibility
            </span>
            <EvidenceBadge type="WEB_SEARCH" />
          </div>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="text-2xl font-semibold tracking-tight text-sky-300 tabular-nums">
              {Math.round((data?.webSearchSummary.ownedDomainVisibilityRate ?? 0) * 100)}%
            </span>
            <SampleSize n={data?.webSearchSummary.n ?? 0} unit="prompts" />
          </div>
          <div className="mt-1.5 text-[11px] text-[#717182]">Independent web search (never pooled with LLMs)</div>
          {data?.searchGroundingSummary && (
            <div className="mt-2 flex items-center gap-1.5 border-t border-[#262633] pt-2">
              <EvidenceBadge type="SEARCH_GROUNDING" />
              <span className="font-mono text-[11px] text-teal-300 tabular-nums">
                n={data.searchGroundingSummary.n}
              </span>
            </div>
          )}
        </div>
      </div>

      {/* Main Analytics Split */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 lg:col-span-8">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Brand vs. Competitor Visibility</h2>
              <p className="mt-0.5 text-xs text-[#717182]">
                {activeModel ? `Served model: ${activeModel}` : 'No model observations yet'} · Prompt-averaged; never pooled across models
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-3 text-[11px] text-[#A1A1B0]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-[#8B5CF6]" aria-hidden="true" />
                  Mention Rate
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-sm bg-[#3F3F52]" aria-hidden="true" />
                  Share of Voice
                </span>
              </div>
              <Link
                to={`/app/${orgId}/analytics/trends`}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#A855F7] hover:text-[#C4B5FD]"
              >
                <span>Trends</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {compChartData.length > 0 ? (
            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={compChartData} barGap={6}>
                  <CartesianGrid stroke="#262633" strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: '#A1A1B0', fontSize: 12 }}
                    axisLine={{ stroke: '#262633' }}
                    tickLine={false}
                  />
                  <YAxis
                    unit="%"
                    domain={[0, 100]}
                    tick={{ fill: '#717182', fontSize: 11 }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(255,255,255,0.03)' }}
                    contentStyle={{
                      backgroundColor: '#18181F',
                      border: '1px solid #343446',
                      borderRadius: '8px',
                      fontSize: '12px',
                      color: '#F5F5F7',
                    }}
                  />
                  <Bar dataKey="mentionRatePct" name="Mention Rate (%)" fill="#8B5CF6" radius={[4, 4, 0, 0]} maxBarSize={38} />
                  <Bar dataKey="sovPct" name="Share of Voice (%)" fill="#3F3F52" radius={[4, 4, 0, 0]} maxBarSize={38} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-[#717182]">
              No benchmark data yet. Launch a run or Live Check to generate observations.
            </div>
          )}
        </div>

        {/* LLM Sentiment Panel */}
        <div className="flex flex-col justify-between rounded-xl border border-[#262633] bg-[#121216] p-5 lg:col-span-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F5F5F7]">LLM Mention Sentiment</h2>
              <SampleSize n={sentiment?.n ?? 0} unit="mentions" />
            </div>
            <p className="mt-1 font-mono text-[11px] text-[#717182]">
              {sentiment?.model ? `${sentiment.model.name} (${sentiment.model.version})` : 'No model scored'} · Mention-level (1 vote/mention)
            </p>

            {sentiment?.warning && (
              <div className="mt-3 rounded-md border border-amber-500/25 bg-amber-500/10 px-2.5 py-2 text-[11px] leading-relaxed text-amber-300">
                {sentiment.warning}
              </div>
            )}

            <div className="mt-4 space-y-3">
              {(sentiment?.distribution ?? []).map((item) => {
                const pct = Math.round(item.share * 100);
                return (
                  <div key={item.label}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#D4D4DE]">{item.label}</span>
                      <span className="font-mono text-[11px] tabular-nums text-[#A1A1B0]">
                        {item.count} ({pct}%)
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[#20202A]">
                      <div
                        className={`h-full rounded-full ${SENTIMENT_COLORS[item.label] ?? 'bg-[#8B5CF6]'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {(!sentiment || sentiment.n === 0) && (
                <p className="py-6 text-xs text-[#717182]">No scored LLM benchmark mentions yet.</p>
              )}
            </div>
          </div>

          <div className="mt-4 border-t border-[#262633] pt-3">
            <Link
              to={`/app/${orgId}/analytics/competitors`}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#A1A1B0] hover:text-[#F5F5F7]"
            >
              <span>Compare brand &amp; aspect sentiment</span>
              <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </div>

      {/* Compact Brand Comparison Table */}
      {activeMetrics.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] px-5 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Brand Comparison Matrix</h2>
              <p className="text-[11px] text-[#717182]">
                Bootstrap 95% confidence intervals resampled at the prompt level.
              </p>
            </div>
            <Link
              to={`/app/${orgId}/analytics/competitors`}
              className="text-xs font-medium text-[#A855F7] hover:text-[#C4B5FD]"
            >
              Full Competitor Breakdown →
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Brand</th>
                  <th className="px-4 py-2.5 font-medium">Provenance</th>
                  <th className="px-4 py-2.5 text-right font-medium">Mention Rate (95% CI)</th>
                  <th className="px-4 py-2.5 text-right font-medium">Share of Voice (95% CI)</th>
                  <th className="px-4 py-2.5 text-right font-medium">Prominence</th>
                  <th className="px-4 py-2.5 text-right font-medium">Change</th>
                  <th className="px-5 py-2.5 text-right font-medium">Prompts / Reps</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#262633]">
                {activeMetrics.map((m) => {
                  const rowComp =
                    m.periodComparison ??
                    extractComparison(data?.periodComparison, m.brandId, m.servedModel);
                  const rowCi = extractCiBounds(rowComp);
                  return (
                    <tr key={`${m.brandId}-${m.servedModel}`} className="transition-colors hover:bg-[#18181F]">
                      <td className="px-5 py-2.5">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[#F5F5F7]">{m.brandName}</span>
                          <span
                            className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              m.kind === 'PRIMARY'
                                ? 'border-[#8B5CF6]/35 bg-[#7C3AED]/15 text-[#C4B5FD]'
                                : 'border-[#343446] bg-[#18181F] text-[#A1A1B0]'
                            }`}
                          >
                            {m.kind}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#A1A1B0]">
                          <span>{m.provider ?? 'api'}</span>
                          <span>·</span>
                          <span className="truncate max-w-[160px]" title={m.servedModel}>
                            {m.servedModel}
                          </span>
                          {(m.routingMismatchCount ?? 0) > 0 && (
                            <ModelRoutingBadge
                              routing="MISMATCH"
                              requestedModel={m.requestedModels?.[0]}
                              servedModel={m.servedModel}
                            />
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#F5F5F7]">
                        <div>{(m.mentionRate * 100).toFixed(1)}%</div>
                        {m.mentionRateCi && (
                          <div className="text-[10px] text-[#717182]">
                            [{(m.mentionRateCi.lower * 100).toFixed(1)}%, {(m.mentionRateCi.upper * 100).toFixed(1)}%]
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#A855F7]">
                        <div>{(m.shareOfVoice * 100).toFixed(1)}%</div>
                        {m.shareOfVoiceCi && (
                          <div className="text-[10px] text-[#717182]">
                            [{(m.shareOfVoiceCi.lower * 100).toFixed(1)}%, {(m.shareOfVoiceCi.upper * 100).toFixed(1)}%]
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#D4D4DE]">
                        {m.conditionalProminence.toFixed(2)}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {rowComp ? (
                          <ChangeStatusBadge
                            status={rowComp.status}
                            delta={rowComp.delta ?? rowComp.pointDelta}
                            ciLower={rowCi.lower}
                            ciUpper={rowCi.upper}
                            pValue={rowComp.pValue}
                            adjustedPValue={rowComp.adjustedPValue}
                            exploratory={rowComp.exploratory}
                          />
                        ) : (
                          <span className="text-[11px] text-[#717182]">—</span>
                        )}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums text-[#717182]">
                        {m.promptCount}p / {m.responseCount}r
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
  );
}
