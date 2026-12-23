import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, Building2, Calendar, Radar, RotateCcw, Sparkles } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  ChangeStatusBadge,
  EvidenceBadge,
  EvidenceStrip,
  ModelRoutingBadge,
  SampleSize,
  type EvidenceSummaryData,
} from '../components/EvidenceBadge';
import {
  CHART_AXIS_LINE,
  CHART_AXIS_TICK,
  CHART_COLORS,
  CHART_GRID_STROKE,
  CHART_TOOLTIP_STYLE,
  GlassPanel,
  LoadingSkeleton,
  MetricCard,
  PageHeader,
  SENTIMENT_BAR_CLASS,
  SentimentScopeNotice,
} from '../components/ui/Glass';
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

  const { data: brandsData } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () =>
      apiFetch<{
        brands: Array<{
          id: string;
          kind: 'PRIMARY' | 'COMPETITOR';
          name: string;
          industry: string;
          productsServices?: string[];
          monitoringActive?: boolean;
        }>;
      }>(`/orgs/${orgId}/brands`),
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
    return <LoadingSkeleton rows={2} />;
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

  const workspaceBrands = brandsData?.brands ?? [];
  const workspacePrimary = workspaceBrands.find((b) => b.kind === 'PRIMARY') ?? null;
  const workspaceCompetitorCount = workspaceBrands.filter((b) => b.kind === 'COMPETITOR').length;
  const quickPlaceholder = workspacePrimary
    ? `Run an instant live visibility check for ${workspacePrimary.name}: e.g. Compare ${workspacePrimary.name} with top ${workspacePrimary.industry || 'industry'} alternatives`
    : 'Run an instant live visibility check: e.g. Compare top platforms in your industry on reliability and pricing';

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="AI Search Visibility Intelligence"
        title="Visibility Overview"
        subtitle="Controlled LLM benchmark metrics kept strictly separate from search grounding and independent web search evidence. Measured via provider API; not consumer AI apps."
        actions={
          <>
            <EvidenceBadge type="LLM_BENCHMARK" model={activeModel} />
            <EvidenceBadge type="WEB_SEARCH" />
            <Link
              to={`/app/${orgId}/live-check`}
              className="btn-lime inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
            >
              <Radar className="h-3.5 w-3.5" />
              <span>Run Live Check</span>
            </Link>
          </>
        }
      />

      {/* Active Brand Context / Onboarding Strip */}
      {workspacePrimary ? (
        <GlassPanel variant="subtle" className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-[#DFFF4F]/30 bg-[#DFFF4F]/12 text-[#DFFF4F]">
              <Building2 className="h-3.5 w-3.5" />
            </span>
            <span className="font-display font-semibold text-[#F5F1F7]">{workspacePrimary.name}</span>
            {workspacePrimary.industry && (
              <span className="rounded-full border border-[#A3339B]/35 bg-[#51245F]/35 px-2.5 py-0.5 text-[11px] text-[#E0B3FF]">
                {workspacePrimary.industry}
              </span>
            )}
            <span className="font-mono text-[11px] text-[#81778B]">
              {workspaceCompetitorCount} tracked competitor{workspaceCompetitorCount === 1 ? '' : 's'}
              {(workspacePrimary.productsServices?.length ?? 0) > 0
                ? ` · ${workspacePrimary.productsServices!.length} products/services`
                : ''}
            </span>
          </div>
          <Link
            to={`/app/${orgId}/brand`}
            className="text-[11px] font-semibold text-[#DFFF4F] hover:underline"
          >
            Manage Brand Profile →
          </Link>
        </GlassPanel>
      ) : (
        <GlassPanel variant="elevated" className="flex flex-wrap items-center justify-between gap-4 border-[#DFFF4F]/28 px-5 py-4">
          <div className="min-w-0">
            <div className="text-xs font-semibold uppercase tracking-[0.09em] text-[#DFFF4F]">
              Workspace Onboarding
            </div>
            <p className="mt-1 text-xs text-[#B0A7B8]">
              Register your primary brand, industry metadata, and competitors to track AI benchmark visibility across any sector.
            </p>
          </div>
          <Link
            to={`/app/${orgId}/brand`}
            className="btn-lime inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
          >
            <Building2 className="h-3.5 w-3.5" />
            <span>Configure Brand Profile</span>
          </Link>
        </GlassPanel>
      )}

      {/* Evidence Provenance Strip */}
      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={fallbackPromptCount}
        fallbackResponseCount={data?.n ?? 0}
        fallbackModels={availableModels}
      />

      {/* Quick Live Check Command Stage */}
      <GlassPanel variant="elevated" className="p-3.5 sm:p-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const q = quickQuestion.trim();
            navigate(q ? `/app/${orgId}/live-check?q=${encodeURIComponent(q)}` : `/app/${orgId}/live-check`);
          }}
          className="flex flex-col gap-3 sm:flex-row sm:items-center"
        >
          <div className="flex min-w-0 flex-1 items-center gap-3 px-1">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[#DFFF4F]/30 bg-[#DFFF4F]/12 text-[#DFFF4F]">
              <Sparkles className="h-4 w-4" />
            </span>
            <input
              type="text"
              aria-label="Ask a question for a live brand visibility check"
              value={quickQuestion}
              onChange={(e) => setQuickQuestion(e.target.value)}
              placeholder={quickPlaceholder}
              className="min-w-0 flex-1 border-0 bg-transparent px-1 py-1 text-sm text-[#F5F1F7] placeholder:text-[#81778B] focus:shadow-none"
            />
          </div>
          <button
            type="submit"
            className="btn-glass inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold hover:border-[#DFFF4F]/45 hover:text-[#DFFF4F]"
          >
            <span>Check Now</span>
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </form>
      </GlassPanel>

      {/* Filter & Period Comparison Bar */}
      <GlassPanel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {availableModels.length > 1 && (
            <label className="inline-flex items-center gap-2 text-[#B0A7B8]">
              <span className="text-[11px] font-medium text-[#81778B]">Served model</span>
              <select
                value={activeModel ?? ''}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="glass-input rounded-xl px-2.5 py-1.5 font-mono text-xs text-[#F5F1F7]"
              >
                {availableModels.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="flex flex-wrap items-center gap-2 text-[#81778B]">
            <Calendar className="h-3.5 w-3.5 text-[#A3339B]" />
            <span>Period</span>
            <input
              type="date"
              aria-label="Current period start"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="glass-input max-w-full rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
            />
            <span>–</span>
            <input
              type="date"
              aria-label="Current period end"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="glass-input max-w-full rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="flex flex-wrap items-center gap-2 text-[#81778B]">
            <span>Compare baseline</span>
            <input
              type="date"
              aria-label="Baseline comparison start"
              value={compareFrom}
              onChange={(e) => setCompareFrom(e.target.value)}
              className="glass-input max-w-full rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
            />
            <span>–</span>
            <input
              type="date"
              aria-label="Baseline comparison end"
              value={compareTo}
              onChange={(e) => setCompareTo(e.target.value)}
              className="glass-input max-w-full rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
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
              className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1.5 text-[11px]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </GlassPanel>

      {data?.warnings?.map((w) => (
        <div
          key={w}
          className="rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs text-amber-200 backdrop-blur-md"
        >
          {w}
        </div>
      ))}

      {/* Tiered KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {primaryMetric ? (
          <>
            <MetricCard
              label="Brand Mention Rate"
              accent="lime"
              value={`${(primaryMetric.mentionRate * 100).toFixed(1)}%`}
              badge={
                primaryComparison ? (
                  <ChangeStatusBadge
                    status={primaryComparison.status}
                    delta={primaryComparison.delta ?? primaryComparison.pointDelta}
                    ciLower={primaryCompCi.lower}
                    ciUpper={primaryCompCi.upper}
                    pValue={primaryComparison.pValue}
                    adjustedPValue={primaryComparison.adjustedPValue}
                    exploratory={primaryComparison.exploratory}
                  />
                ) : (
                  <SampleSize n={primaryMetric.promptCount} unit="prompts" />
                )
              }
              subtitle={
                formatCiPct(primaryMetric.mentionRateCi)
                  ? `${formatCiPct(primaryMetric.mentionRateCi)} (bootstrap)`
                  : `n=${primaryMetric.promptCount} prompts · ${primaryMetric.responseCount} reps`
              }
              meta={
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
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
              }
            />

            <MetricCard
              label="Share of Voice"
              accent="purple"
              value={`${(primaryMetric.shareOfVoice * 100).toFixed(1)}%`}
              subtitle={formatCiPct(primaryMetric.shareOfVoiceCi) ?? 'Presence-based share'}
              meta="Presence-based across tracked brands"
            />

            <MetricCard
              label="Conditional Prominence"
              accent="default"
              value={primaryMetric.conditionalProminence.toFixed(2)}
              subtitle={
                typeof primaryMetric.unconditionalProminence === 'number'
                  ? `Unconditional (macro): ${primaryMetric.unconditionalProminence.toFixed(2)}`
                  : undefined
              }
              meta="Valid-rank mean 1/rank when mentioned"
            />
          </>
        ) : (
          <GlassPanel className="flex items-center p-5 text-xs text-[#B0A7B8] sm:col-span-2 lg:col-span-3">
            Configure a primary brand and run a benchmark to populate LLM visibility metrics.
          </GlassPanel>
        )}

        <MetricCard
          label="Owned Web Visibility"
          accent="cyan"
          value={`${Math.round((data?.webSearchSummary.ownedDomainVisibilityRate ?? 0) * 100)}%`}
          badge={<EvidenceBadge type="WEB_SEARCH" />}
          subtitle={<SampleSize n={data?.webSearchSummary.n ?? 0} unit="prompts" />}
          meta={
            <div>
              <div>Independent web search (never pooled with LLMs)</div>
              {data?.searchGroundingSummary && (
                <div className="mt-2 flex items-center gap-1.5 border-t border-[rgba(230,210,245,0.1)] pt-2">
                  <EvidenceBadge type="SEARCH_GROUNDING" />
                  <span className="font-mono text-[11px] text-teal-200 tabular-nums">
                    n={data.searchGroundingSummary.n}
                  </span>
                </div>
              )}
            </div>
          }
        />
      </div>

      {/* Main Analytics Split */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        <GlassPanel className="p-5 sm:p-6 lg:col-span-8">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F1F7]">
                Brand vs. Competitor Visibility
              </h2>
              <p className="mt-0.5 text-xs text-[#81778B]">
                {activeModel ? `Served model: ${activeModel}` : 'No model observations yet'} · Prompt-averaged; never pooled across models
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4">
              <div className="flex items-center gap-3 text-[11px] text-[#B0A7B8]">
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#DFFF4F]" aria-hidden="true" />
                  Mention Rate
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm bg-[#A3339B]" aria-hidden="true" />
                  Share of Voice
                </span>
              </div>
              <Link
                to={`/app/${orgId}/analytics/trends`}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#DFFF4F] hover:underline"
              >
                <span>Trends</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          {compChartData.length > 0 ? (
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={compChartData} barGap={8}>
                  <defs>
                    <linearGradient id="geoLimeBar" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#DFFF4F" stopOpacity={1} />
                      <stop offset="100%" stopColor="#A6CC28" stopOpacity={0.85} />
                    </linearGradient>
                    <linearGradient id="geoMagentaBar" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#C84BC0" stopOpacity={0.95} />
                      <stop offset="100%" stopColor="#783A91" stopOpacity={0.78} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 3" vertical={false} />
                  <XAxis
                    dataKey="name"
                    tick={{ fill: '#C8BDD3', fontSize: 12 }}
                    axisLine={CHART_AXIS_LINE}
                    tickLine={false}
                  />
                  <YAxis
                    unit="%"
                    domain={[0, 100]}
                    tick={CHART_AXIS_TICK}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(223, 255, 79, 0.04)' }}
                    contentStyle={CHART_TOOLTIP_STYLE}
                  />
                  <Bar
                    dataKey="mentionRatePct"
                    name="Mention Rate (%)"
                    fill="url(#geoLimeBar)"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={42}
                  />
                  <Bar
                    dataKey="sovPct"
                    name="Share of Voice (%)"
                    fill="url(#geoMagentaBar)"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={42}
                  />
                </BarChart>
              </ResponsiveContainer>
            </div>
          ) : (
            <div className="glass-subtle rounded-xl py-16 text-center text-xs text-[#81778B]">
              No benchmark data yet. Launch a run or Live Check to generate observations.
            </div>
          )}
        </GlassPanel>

        {/* Sentiment Intelligence Panel */}
        <GlassPanel variant="elevated" className="flex flex-col justify-between p-5 sm:p-6 lg:col-span-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F1F7]">
                Sentiment Intelligence
              </h2>
              <SampleSize n={sentiment?.n ?? 0} unit="mentions" />
            </div>
            <p className="mt-1 font-mono text-[11px] text-[#81778B]">
              {sentiment?.model ? `${sentiment.model.name} (${sentiment.model.version})` : 'No model scored'} · 1 vote/mention
            </p>

            {sentiment?.warning && (
              <div className="mt-3 rounded-xl border border-amber-400/30 bg-amber-400/10 px-3 py-2 text-[11px] leading-relaxed text-amber-200">
                {sentiment.warning}
              </div>
            )}

            <div className="mt-5 space-y-3.5">
              {(sentiment?.distribution ?? []).map((item) => {
                const pct = Math.round(item.share * 100);
                return (
                  <div key={item.label}>
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#E5DCEB]">{item.label}</span>
                      <span className="font-mono text-[11px] tabular-nums text-[#B0A7B8]">
                        {item.count} ({pct}%)
                      </span>
                    </div>
                    <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[#100D16]/90 ring-1 ring-[rgba(230,210,245,0.08)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${
                          SENTIMENT_BAR_CLASS[item.label] ?? 'bg-[#A3339B]'
                        }`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
              {(!sentiment || sentiment.n === 0) && (
                <p className="py-8 text-xs text-[#81778B]">No scored LLM benchmark mentions yet.</p>
              )}
            </div>

            <SentimentScopeNotice
              model={sentiment?.model ?? sentiment?.activeModel}
              industry={workspacePrimary?.industry}
              className="mt-4"
            />
          </div>

          <div className="mt-5 border-t border-[rgba(230,210,245,0.11)] pt-3.5">
            <Link
              to={`/app/${orgId}/analytics/competitors`}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#DFFF4F] hover:underline"
            >
              <span>Inspect brand &amp; aspect sentiment</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
        </GlassPanel>
      </div>

      {/* Brand Comparison Matrix */}
      {activeMetrics.length > 0 && (
        <GlassPanel className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(230,210,245,0.11)] px-5 py-4">
            <div>
              <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F1F7]">
                Brand Comparison Matrix
              </h2>
              <p className="text-[11px] text-[#81778B]">
                Prompt-level bootstrap 95% confidence intervals and statistical period changes.
              </p>
            </div>
            <Link
              to={`/app/${orgId}/analytics/competitors`}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#DFFF4F] hover:underline"
            >
              <span>Full Competitor Breakdown</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="glass-table-head text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="px-5 py-3 font-semibold">Brand</th>
                  <th className="px-4 py-3 font-semibold">Provenance</th>
                  <th className="px-4 py-3 text-right font-semibold">Mention Rate (95% CI)</th>
                  <th className="px-4 py-3 text-right font-semibold">Share of Voice (95% CI)</th>
                  <th className="px-4 py-3 text-right font-semibold">Prominence</th>
                  <th className="px-4 py-3 text-right font-semibold">Change</th>
                  <th className="px-5 py-3 text-right font-semibold">Prompts / Reps</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(230,210,245,0.08)]">
                {activeMetrics.map((m) => {
                  const rowComp =
                    m.periodComparison ??
                    extractComparison(data?.periodComparison, m.brandId, m.servedModel);
                  const rowCi = extractCiBounds(rowComp);
                  return (
                    <tr key={`${m.brandId}-${m.servedModel}`} className="glass-row">
                      <td className="px-5 py-3">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[#F5F1F7]">{m.brandName}</span>
                          <span
                            className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                              m.kind === 'PRIMARY'
                                ? 'border-[#DFFF4F]/35 bg-[#DFFF4F]/12 text-[#DFFF4F]'
                                : 'border-[rgba(230,210,245,0.16)] bg-[#24142C]/65 text-[#B0A7B8]'
                            }`}
                          >
                            {m.kind}
                          </span>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-[#B0A7B8]">
                          <span>{m.provider ?? 'api'}</span>
                          <span>·</span>
                          <span className="max-w-[160px] truncate" title={m.servedModel}>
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
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#F5F1F7]">
                        <div className={m.kind === 'PRIMARY' ? 'font-semibold text-[#DFFF4F]' : ''}>
                          {(m.mentionRate * 100).toFixed(1)}%
                        </div>
                        {m.mentionRateCi && (
                          <div className="text-[10px] text-[#81778B]">
                            [{(m.mentionRateCi.lower * 100).toFixed(1)}%, {(m.mentionRateCi.upper * 100).toFixed(1)}%]
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#E0B3FF]">
                        <div>{(m.shareOfVoice * 100).toFixed(1)}%</div>
                        {m.shareOfVoiceCi && (
                          <div className="text-[10px] text-[#81778B]">
                            [{(m.shareOfVoiceCi.lower * 100).toFixed(1)}%, {(m.shareOfVoiceCi.upper * 100).toFixed(1)}%]
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-[#E5DCEB]">
                        {m.conditionalProminence.toFixed(2)}
                      </td>
                      <td className="px-4 py-3 text-right">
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
                          <span className="text-[11px] text-[#81778B]">—</span>
                        )}
                      </td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums text-[#81778B]">
                        {m.promptCount}p / {m.responseCount}r
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </GlassPanel>
      )}
    </div>
  );
}
