import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { Calendar, RotateCcw } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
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
  PageHeader,
  SentimentScopeNotice,
} from '../components/ui/Glass';
import { apiFetch, type PeriodComparisonData, type PeriodComparisonGridPayload } from '../lib/api';

interface CiRange {
  lower: number;
  upper: number;
}

interface CompetitorMatrixRow {
  brandId: string;
  brandName: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  provider?: string;
  servedModel: string;
  requestedModels?: string[];
  routingMismatchCount?: number;
  promptCount: number;
  responseCount: number;
  mentionRate: number;
  mentionRateCi?: CiRange | null;
  shareOfVoice: number;
  shareOfVoiceCi?: CiRange | null;
  rawCountShareOfVoice: number;
  conditionalProminence: number;
  unconditionalProminence?: number;
  periodComparison?: PeriodComparisonData | null;
  sentiment: {
    positive: number;
    negative: number;
    neutral: number;
    mixed: number;
    netSentiment: number;
    total: number;
    aggregationUnit?: string;
  } | null;
}

interface CompetitorsResponse {
  evidenceType: 'LLM_BENCHMARK';
  disclaimer?: string;
  n: number;
  evidence?: EvidenceSummaryData | null;
  sentimentModel: { name: string; version: string; kind: string } | null;
  activeSentimentModel?: { name: string; version: string; kind: string } | null;
  warning?: string | null;
  periodComparison?: PeriodComparisonGridPayload | Record<string, PeriodComparisonData> | null;
  matrix: CompetitorMatrixRow[];
}

interface SentimentResponse {
  n: number;
  mentionCount?: number;
  aspectPredictionCount?: number;
  byAspect: Array<{
    aspect: string;
    POSITIVE: number;
    NEGATIVE: number;
    NEUTRAL: number;
    MIXED: number;
    total: number;
    insufficientData: boolean;
  }>;
}

function getCiBounds(pc?: PeriodComparisonData | null): { lower: number | null; upper: number | null } {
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

export function CompetitorsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [selectedModel, setSelectedModel] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [compareFrom, setCompareFrom] = useState('');
  const [compareTo, setCompareTo] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['competitors', orgId, fromDate, toDate, compareFrom, compareTo],
    queryFn: () => {
      const params = new URLSearchParams();
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      if (compareFrom) params.set('compareFrom', compareFrom);
      if (compareTo) params.set('compareTo', compareTo);
      const qs = params.toString();
      return apiFetch<CompetitorsResponse>(`/orgs/${orgId}/analytics/competitors${qs ? `?${qs}` : ''}`);
    },
    enabled: Boolean(orgId),
  });

  const { data: brandsData } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () => apiFetch<{ brands: Array<{ kind: string; industry: string }> }>(`/orgs/${orgId}/brands`),
    enabled: Boolean(orgId),
  });

  const { data: aspectData } = useQuery({
    queryKey: ['sentiment-aspects', orgId, fromDate, toDate],
    queryFn: () => {
      const params = new URLSearchParams({ evidenceType: 'LLM_BENCHMARK' });
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      return apiFetch<SentimentResponse>(`/orgs/${orgId}/analytics/sentiment?${params.toString()}`);
    },
    enabled: Boolean(orgId),
  });

  if (isLoading) {
    return <LoadingSkeleton rows={3} />;
  }

  const allRows = data?.matrix ?? [];
  const models = Array.from(new Set(allRows.map((r) => r.servedModel)));
  const activeModel = selectedModel && models.includes(selectedModel) ? selectedModel : models[0];
  const rows = allRows.filter((r) => !activeModel || r.servedModel === activeModel);

  const sentimentChartData = rows
    .filter((r) => r.sentiment && r.sentiment.total > 0)
    .map((r) => {
      const s = r.sentiment!;
      return {
        brand: r.brandName,
        POSITIVE: Math.round((s.positive / s.total) * 100),
        MIXED: Math.round((s.mixed / s.total) * 100),
        NEUTRAL: Math.round((s.neutral / s.total) * 100),
        NEGATIVE: Math.round((s.negative / s.total) * 100),
      };
    });

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Competitive & Sentiment Intelligence"
        title="Competitors & Sentiment"
        subtitle="Prompt-averaged mention rate, share of voice with bootstrap 95% CIs, valid-rank prominence, mention-level 4-class sentiment, and aspect breakdowns. Measured via provider API; not consumer AI apps."
        actions={
          <>
            <EvidenceBadge type="LLM_BENCHMARK" model={activeModel} />
            <SampleSize n={data?.n ?? 0} unit="responses" />
          </>
        }
      />

      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={rows[0]?.promptCount ?? 0}
        fallbackResponseCount={data?.n ?? 0}
        fallbackModels={models}
      />

      {/* Filter & Period Comparison Bar */}
      <GlassPanel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {models.length > 1 && (
            <label className="inline-flex items-center gap-2 text-[#B0A7B8]">
              <span className="text-[11px] text-[#81778B]">Served model</span>
              <select
                value={activeModel ?? ''}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="glass-input rounded-xl px-2.5 py-1.5 font-mono text-xs text-[#F5F1F7]"
              >
                {models.map((m) => (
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
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="glass-input max-w-full rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
            />
            <span>–</span>
            <input
              type="date"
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
              value={compareFrom}
              onChange={(e) => setCompareFrom(e.target.value)}
              className="glass-input max-w-full rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
            />
            <span>–</span>
            <input
              type="date"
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

      {data?.warning && (
        <div className="rounded-2xl border border-amber-400/30 bg-amber-400/10 px-4 py-3 text-xs text-amber-200">
          {data.warning}
        </div>
      )}

      <SentimentScopeNotice
        model={data?.sentimentModel ?? data?.activeSentimentModel}
        industry={brandsData?.brands.find((b) => b.kind === 'PRIMARY')?.industry}
      />

      {/* Visual Stacked 4-Class Sentiment Composition by Brand */}
      {sentimentChartData.length > 0 && (
        <GlassPanel variant="elevated" className="p-5 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F1F7]">
                Four-Class Sentiment Composition by Brand
              </h2>
              <p className="mt-0.5 text-xs text-[#81778B]">
                Share of mention-level sentiment predictions (Positive, Mixed, Neutral, Negative) per tracked brand.
              </p>
            </div>
            {data?.sentimentModel && (
              <span className="glass-subtle rounded-full px-3 py-1 font-mono text-[11px] text-[#E0B3FF]">
                {data.sentimentModel.name} ({data.sentimentModel.version})
              </span>
            )}
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={sentimentChartData} layout="vertical" margin={{ left: 16, right: 16 }}>
                <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 3" horizontal={false} />
                <XAxis type="number" domain={[0, 100]} unit="%" tick={CHART_AXIS_TICK} axisLine={CHART_AXIS_LINE} tickLine={false} />
                <YAxis type="category" dataKey="brand" width={96} tick={{ fill: '#E5DCEB', fontSize: 12 }} axisLine={false} tickLine={false} />
                <Tooltip cursor={{ fill: 'rgba(223, 255, 79, 0.04)' }} contentStyle={CHART_TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: '11px', color: '#B0A7B8' }} />
                <Bar dataKey="POSITIVE" stackId="s" fill={CHART_COLORS.positive} name="Positive (%)" barSize={22} />
                <Bar dataKey="MIXED" stackId="s" fill={CHART_COLORS.mixed} name="Mixed (%)" barSize={22} />
                <Bar dataKey="NEUTRAL" stackId="s" fill={CHART_COLORS.neutral} name="Neutral (%)" barSize={22} />
                <Bar dataKey="NEGATIVE" stackId="s" fill={CHART_COLORS.negative} name="Negative (%)" radius={[0, 6, 6, 0]} barSize={22} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </GlassPanel>
      )}

      {/* Competitor Matrix — Mention-Level Net Sentiment */}
      <GlassPanel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(230,210,245,0.11)] px-5 py-4">
          <div>
            <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F1F7]">
              Visibility &amp; Mention-Level Sentiment Matrix
            </h2>
            <p className="mt-0.5 text-[11px] text-[#81778B]">
              Net sentiment is aggregated at the mention level (1 vote per BrandMention) so multi-aspect mentions are never double-counted.
            </p>
          </div>
          {data?.sentimentModel && (
            <span className="font-mono text-[11px] text-[#81778B]">
              Sentiment: {data.sentimentModel.name} ({data.sentimentModel.version})
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="glass-table-head text-[11px] uppercase tracking-wider">
              <tr>
                <th className="px-5 py-3 font-semibold">Brand</th>
                <th className="px-4 py-3 text-right font-semibold">Mention Rate (95% CI)</th>
                <th className="px-4 py-3 text-right font-semibold">Presence SoV (95% CI)</th>
                <th className="px-4 py-3 text-right font-semibold">Prominence</th>
                <th className="px-4 py-3 text-right font-semibold">Period Change</th>
                <th className="px-4 py-3 text-right font-semibold">Mention-Level Net</th>
                <th className="px-5 py-3 font-semibold">Split (Pos / Mix / Neu / Neg)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(230,210,245,0.08)]">
              {rows.map((r) => {
                const s = r.sentiment;
                const pc =
                  r.periodComparison ??
                  (data?.periodComparison && 'comparisons' in data.periodComparison && Array.isArray(data.periodComparison.comparisons)
                    ? data.periodComparison.comparisons.find(
                        (c) => c.brandId === r.brandId && (!c.servedModel || c.servedModel === r.servedModel),
                      ) ?? null
                    : (data?.periodComparison as Record<string, PeriodComparisonData> | null)?.[r.brandId] ?? null);
                const pcCi = getCiBounds(pc);
                return (
                  <tr key={`${r.brandId}-${r.servedModel}`} className="glass-row">
                    <td className="px-5 py-3.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[#F5F1F7]">{r.brandName}</span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                            r.kind === 'PRIMARY'
                              ? 'border-[#DFFF4F]/35 bg-[#DFFF4F]/12 text-[#DFFF4F]'
                              : 'border-[rgba(230,210,245,0.16)] bg-[#24142C]/70 text-[#B0A7B8]'
                          }`}
                        >
                          {r.kind}
                        </span>
                        {(r.routingMismatchCount ?? 0) > 0 && (
                          <ModelRoutingBadge
                            routing="MISMATCH"
                            requestedModel={r.requestedModels?.[0]}
                            servedModel={r.servedModel}
                          />
                        )}
                      </div>
                      <div className="mt-1 font-mono text-[10px] text-[#81778B]">
                        {r.provider ? `${r.provider} · ` : ''}
                        {r.servedModel} · {r.promptCount}p / {r.responseCount}r
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[#F5F1F7]">
                      <div className={r.kind === 'PRIMARY' ? 'font-semibold text-[#DFFF4F]' : ''}>
                        {(r.mentionRate * 100).toFixed(1)}%
                      </div>
                      {r.mentionRateCi && (
                        <div className="text-[10px] text-[#81778B]">
                          [{(r.mentionRateCi.lower * 100).toFixed(1)}%, {(r.mentionRateCi.upper * 100).toFixed(1)}%]
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[#E0B3FF]">
                      <div>{(r.shareOfVoice * 100).toFixed(1)}%</div>
                      {r.shareOfVoiceCi && (
                        <div className="text-[10px] text-[#81778B]">
                          [{(r.shareOfVoiceCi.lower * 100).toFixed(1)}%, {(r.shareOfVoiceCi.upper * 100).toFixed(1)}%]
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums text-[#E5DCEB]">
                      <div>{r.conditionalProminence.toFixed(2)}</div>
                      {typeof r.unconditionalProminence === 'number' && (
                        <div className="text-[10px] text-[#81778B]">
                          uncond {r.unconditionalProminence.toFixed(2)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      {pc ? (
                        <ChangeStatusBadge
                          status={pc.status}
                          delta={pc.delta ?? pc.pointDelta}
                          ciLower={pcCi.lower}
                          ciUpper={pcCi.upper}
                          pValue={pc.pValue}
                          adjustedPValue={pc.adjustedPValue}
                          exploratory={pc.exploratory}
                        />
                      ) : (
                        <span className="text-[11px] text-[#81778B]">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono tabular-nums">
                      {s ? (
                        <span
                          className={
                            s.netSentiment > 0.1
                              ? 'font-semibold text-[#C8F560]'
                              : s.netSentiment < -0.1
                                ? 'font-semibold text-[#FF6B81]'
                                : 'text-[#B0A7B8]'
                          }
                        >
                          {s.netSentiment >= 0 ? '+' : ''}
                          {(s.netSentiment * 100).toFixed(0)}%
                        </span>
                      ) : (
                        <span className="text-[#81778B]">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3.5">
                      {s && s.total > 0 ? (
                        <div className="space-y-1.5">
                          <div className="flex h-2 w-44 overflow-hidden rounded-full bg-[#100D16] ring-1 ring-[rgba(230,210,245,0.08)]">
                            <div className="bg-[#C8F560]" style={{ width: `${(s.positive / s.total) * 100}%` }} />
                            <div className="bg-[#C084FC]" style={{ width: `${(s.mixed / s.total) * 100}%` }} />
                            <div className="bg-[#9E93AD]" style={{ width: `${(s.neutral / s.total) * 100}%` }} />
                            <div className="bg-[#FF6B81]" style={{ width: `${(s.negative / s.total) * 100}%` }} />
                          </div>
                          <div className="font-mono text-[10px] tabular-nums text-[#81778B]">
                            {s.positive} / {s.mixed} / {s.neutral} / {s.negative} ({s.total} mentions)
                          </div>
                        </div>
                      ) : (
                        <span className="text-[#81778B]">No scored mentions</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-5 py-10 text-center text-xs text-[#81778B]">
                    No competitor comparison observations yet. Run a benchmark to populate this matrix.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </GlassPanel>

      {/* Aspect-Level Sentiment Predictions */}
      <GlassPanel className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(230,210,245,0.11)] px-5 py-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-base font-semibold tracking-tight text-[#F5F1F7]">
                Aspect-Level Sentiment Predictions
              </h2>
              <span className="rounded-full border border-[#A3339B]/35 bg-[#51245F]/35 px-2.5 py-0.5 text-[10px] font-medium text-[#E0B3FF]">
                Aspect-level (separate from mention-level net)
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-[#81778B]">
              A single brand mention can discuss multiple aspects (e.g., PRICING and PERFORMANCE); counts below reflect individual aspect predictions.
            </p>
          </div>
          <SampleSize
            n={aspectData?.aspectPredictionCount ?? aspectData?.n ?? 0}
            unit="aspect predictions"
          />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="glass-table-head text-[11px] uppercase tracking-wider">
              <tr>
                <th className="px-5 py-3 font-semibold">Aspect</th>
                <th className="px-4 py-3 text-right font-semibold text-[#C8F560]">Positive</th>
                <th className="px-4 py-3 text-right font-semibold text-[#C084FC]">Mixed</th>
                <th className="px-4 py-3 text-right font-semibold text-[#B0A7B8]">Neutral</th>
                <th className="px-4 py-3 text-right font-semibold text-[#FF6B81]">Negative</th>
                <th className="px-5 py-3 text-right font-semibold">Predictions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[rgba(230,210,245,0.08)]">
              {(aspectData?.byAspect ?? [])
                .slice()
                .sort((a, b) => b.total - a.total)
                .map((row) => (
                  <tr key={row.aspect} className="glass-row">
                    <td className="px-5 py-3 font-medium text-[#F5F1F7]">
                      <span>{row.aspect}</span>
                      {row.insufficientData && (
                        <span className="ml-2 rounded-full border border-amber-400/30 bg-amber-400/12 px-2 py-0.5 text-[10px] text-amber-200">
                          low n
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#D9FA84]">{row.POSITIVE ?? 0}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#E0B3FF]">{row.MIXED ?? 0}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#B0A7B8]">{row.NEUTRAL ?? 0}</td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#FF8FA0]">{row.NEGATIVE ?? 0}</td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-[#F5F1F7]">{row.total}</td>
                  </tr>
                ))}
              {(aspectData?.byAspect ?? []).length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-xs text-[#81778B]">
                    No aspect sentiment predictions recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </GlassPanel>
    </div>
  );
}
