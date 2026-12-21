import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Calendar, Info, Radar, RotateCcw } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  ChangeStatusBadge,
  EvidenceBadge,
  EvidenceStrip,
  SampleSize,
  type EvidenceSummaryData,
} from '../components/EvidenceBadge';
import {
  CHART_AXIS_LINE,
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  CHART_SERIES_PALETTE,
  CHART_TOOLTIP_STYLE,
  GlassPanel,
  LoadingSkeleton,
  PageHeader,
} from '../components/ui/Glass';
import { apiFetch, type PeriodComparisonData } from '../lib/api';

interface TrendPoint {
  bucket: string;
  servedModel: string;
  provider?: string;
  seriesKey: string;
  seriesLabel: string;
  mentionRate: number;
  mentionRateCi?: { lower: number; upper: number } | null;
  ciLower?: number;
  ciUpper?: number;
  promptCount: number;
  responseCount: number;
  insufficientData: boolean;
}

interface TrendsResponse {
  evidenceType: 'LLM_BENCHMARK';
  disclaimer?: string;
  n: number;
  groupBy: 'brand' | 'competitor' | 'content_format';
  granularity: 'day' | 'week';
  models: string[];
  evidence?: EvidenceSummaryData | null;
  periodComparison?: PeriodComparisonData | null;
  points: TrendPoint[];
}

function getPointCi(pt: TrendPoint): { lower: number; upper: number } | null {
  if (pt.mentionRateCi && typeof pt.mentionRateCi.lower === 'number' && typeof pt.mentionRateCi.upper === 'number') {
    return pt.mentionRateCi;
  }
  if (typeof pt.ciLower === 'number' && typeof pt.ciUpper === 'number') {
    return { lower: pt.ciLower, upper: pt.ciUpper };
  }
  return null;
}

export function TrendsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [groupBy, setGroupBy] = useState<'brand' | 'competitor' | 'content_format'>('competitor');
  const [granularity, setGranularity] = useState<'day' | 'week'>('day');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [chosenModel, setChosenModel] = useState('');

  const { data, isLoading } = useQuery({
    queryKey: ['trends', orgId, groupBy, granularity, fromDate, toDate],
    queryFn: () => {
      const params = new URLSearchParams({ groupBy, granularity });
      if (fromDate) params.set('from', fromDate);
      if (toDate) params.set('to', toDate);
      return apiFetch<TrendsResponse>(`/orgs/${orgId}/analytics/trends?${params.toString()}`);
    },
    enabled: Boolean(orgId),
  });

  const models = data?.models ?? [];
  const selectedModel = chosenModel && models.includes(chosenModel) ? chosenModel : models[0];
  const filteredPoints = (data?.points ?? []).filter(
    (p) => !selectedModel || p.servedModel === selectedModel,
  );
  const seriesLabels = Array.from(new Set(filteredPoints.map((p) => p.seriesLabel)));
  const bucketMap = new Map<string, Record<string, string | number>>();

  for (const pt of filteredPoints) {
    const row = bucketMap.get(pt.bucket) ?? { bucket: pt.bucket };
    row[pt.seriesLabel] = Math.round(pt.mentionRate * 100);
    bucketMap.set(pt.bucket, row);
  }
  const chartRows = Array.from(bucketMap.values());
  const isSingleBucket = chartRows.length === 1;

  const snapshotData = isSingleBucket
    ? filteredPoints.map((pt) => ({
        name: pt.seriesLabel,
        mentionRatePct: Math.round(pt.mentionRate * 100),
        promptCount: pt.promptCount,
        responseCount: pt.responseCount,
      }))
    : [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Historical Analytics"
        title="Visibility Trends"
        subtitle="Track genuine mention-rate movements across reporting dates with prompt-level 95% bootstrap confidence intervals. Measured via provider API; not consumer AI apps."
        actions={
          <>
            <EvidenceBadge type="LLM_BENCHMARK" model={selectedModel} />
            <SampleSize n={data?.n ?? 0} unit="responses" />
            {data?.periodComparison && (
              <ChangeStatusBadge
                status={data.periodComparison.status}
                delta={data.periodComparison.delta ?? data.periodComparison.pointDelta}
                ciLower={data.periodComparison.ciLower}
                ciUpper={data.periodComparison.ciUpper}
                pValue={data.periodComparison.pValue}
                adjustedPValue={data.periodComparison.adjustedPValue}
                exploratory={data.periodComparison.exploratory}
              />
            )}
          </>
        }
      />

      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={filteredPoints[0]?.promptCount ?? 0}
        fallbackResponseCount={data?.n ?? 0}
        fallbackModels={models}
      />

      {/* Controls Toolbar */}
      <GlassPanel className="flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="glass-subtle inline-flex rounded-xl p-1 text-xs">
            {(
              [
                ['competitor', 'Brand vs. Competitors'],
                ['brand', 'Primary Brand'],
                ['content_format', 'By Answer Format'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                onClick={() => setGroupBy(val)}
                className={`rounded-lg px-3 py-1.5 font-medium transition-all ${
                  groupBy === val
                    ? 'bg-[#DFFF4F] font-semibold text-[#09080E]'
                    : 'text-[#B0A7B8] hover:text-[#F5F1F7]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="glass-subtle inline-flex rounded-xl p-1 text-xs">
            {(
              [
                ['day', 'Daily'],
                ['week', 'Weekly'],
              ] as const
            ).map(([g, label]) => (
              <button
                key={g}
                type="button"
                onClick={() => setGranularity(g)}
                className={`rounded-lg px-3 py-1.5 font-medium transition-all ${
                  granularity === g
                    ? 'bg-[#51245F]/75 text-[#F5F1F7]'
                    : 'text-[#B0A7B8] hover:text-[#F5F1F7]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {models.length > 1 && (
            <select
              aria-label="Served model filter"
              value={selectedModel ?? ''}
              onChange={(e) => setChosenModel(e.target.value)}
              className="glass-input rounded-xl px-3 py-1.5 font-mono text-xs text-[#F5F1F7]"
            >
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="inline-flex items-center gap-1.5 text-[#81778B]">
            <Calendar className="h-3.5 w-3.5 text-[#A3339B]" />
            <span>From</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="glass-input rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 text-[#81778B]">
            <span>To</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="glass-input rounded-xl px-2.5 py-1 text-xs text-[#F5F1F7]"
            />
          </label>
          {(fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              className="btn-glass inline-flex items-center gap-1 rounded-xl px-2.5 py-1 text-[11px]"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </GlassPanel>

      {/* Single-Date Honest Notice */}
      {!isLoading && isSingleBucket && (
        <div className="glass-subtle flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-400/25 px-4 py-3 text-xs text-amber-200">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <div>
              <span className="font-semibold">Single observation date ({String(chartRows[0]?.bucket)}):</span>{' '}
              Historical trend lines require benchmark runs across at least 2 distinct dates. Showing the genuine single-date snapshot below without synthetic backfill.
            </div>
          </div>
          <Link
            to={`/app/${orgId}/runs`}
            className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold hover:border-[#DFFF4F]/45 hover:text-[#DFFF4F]"
          >
            <Radar className="h-3.5 w-3.5 text-[#DFFF4F]" />
            <span>Launch Benchmark Run</span>
          </Link>
        </div>
      )}

      {/* Main Chart Container */}
      <GlassPanel variant="elevated" className="p-5 sm:p-6">
        {isLoading ? (
          <LoadingSkeleton rows={1} />
        ) : chartRows.length === 0 ? (
          <div className="py-16 text-center text-xs text-[#81778B]">
            No benchmark observations match the selected date range.
          </div>
        ) : isSingleBucket ? (
          <div>
            <div className="mb-5 flex items-center justify-between">
              <div>
                <h2 className="font-display text-base font-semibold text-[#F5F1F7]">
                  Snapshot Comparison — {String(chartRows[0]?.bucket)}
                </h2>
                <p className="mt-0.5 text-xs text-[#81778B]">
                  {selectedModel} · Mention rate across {filteredPoints[0]?.promptCount ?? 0} evaluated prompts
                </p>
              </div>
            </div>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={snapshotData}>
                  <defs>
                    <linearGradient id="trendSnapshotLime" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="#DFFF4F" stopOpacity={1} />
                      <stop offset="100%" stopColor="#A3339B" stopOpacity={0.85} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: '#E5DCEB', fontSize: 12 }} axisLine={CHART_AXIS_LINE} tickLine={false} />
                  <YAxis unit="%" domain={[0, 100]} tick={CHART_AXIS_TICK} axisLine={false} tickLine={false} />
                  <Tooltip cursor={{ fill: 'rgba(223, 255, 79, 0.04)' }} contentStyle={CHART_TOOLTIP_STYLE} />
                  <Bar dataKey="mentionRatePct" name="Mention Rate (%)" fill="url(#trendSnapshotLime)" radius={[6, 6, 0, 0]} maxBarSize={52} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        ) : (
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartRows}>
                <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="bucket" tick={CHART_AXIS_TICK} axisLine={CHART_AXIS_LINE} tickLine={false} />
                <YAxis unit="%" domain={[0, 100]} tick={CHART_AXIS_TICK} axisLine={false} tickLine={false} />
                <Tooltip contentStyle={CHART_TOOLTIP_STYLE} />
                <Legend wrapperStyle={{ fontSize: '12px', color: '#B0A7B8' }} />
                {seriesLabels.map((label, idx) => (
                  <Line
                    key={label}
                    type="monotone"
                    dataKey={label}
                    stroke={CHART_SERIES_PALETTE[idx % CHART_SERIES_PALETTE.length]}
                    strokeWidth={idx === 0 ? 2.5 : 2}
                    dot={{ r: 3.5, strokeWidth: 1.5 }}
                    activeDot={{ r: 5.5 }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </GlassPanel>

      {/* Bucket-Level Bootstrap CI Table */}
      {filteredPoints.length > 0 && (
        <GlassPanel className="overflow-hidden">
          <div className="border-b border-[rgba(230,210,245,0.11)] px-5 py-4">
            <h2 className="font-display text-base font-semibold text-[#F5F1F7]">
              Bucket-Level Bootstrap Confidence Intervals
            </h2>
            <p className="mt-0.5 text-[11px] text-[#81778B]">
              Per-bucket mention rates with prompt-level 95% bootstrap CIs and sample sufficiency checks.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="glass-table-head text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="px-5 py-3 font-semibold">Bucket</th>
                  <th className="px-4 py-3 font-semibold">Series</th>
                  <th className="px-4 py-3 text-right font-semibold">Mention Rate</th>
                  <th className="px-4 py-3 text-right font-semibold">95% Bootstrap CI</th>
                  <th className="px-5 py-3 text-right font-semibold">Sample Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[rgba(230,210,245,0.08)]">
                {filteredPoints.slice(-30).map((pt) => {
                  const ci = getPointCi(pt);
                  return (
                    <tr key={`${pt.bucket}-${pt.seriesKey}-${pt.servedModel}`} className="glass-row">
                      <td className="px-5 py-2.5 font-mono text-[#B0A7B8]">{pt.bucket}</td>
                      <td className="px-4 py-2.5 font-medium text-[#F5F1F7]">{pt.seriesLabel}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold tabular-nums text-[#DFFF4F]">
                        {(pt.mentionRate * 100).toFixed(1)}%
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#B0A7B8]">
                        {ci ? `[${(ci.lower * 100).toFixed(1)}%, ${(ci.upper * 100).toFixed(1)}%]` : '—'}
                      </td>
                      <td className="px-5 py-2.5 text-right">
                        <SampleSize n={pt.promptCount} unit="prompts" />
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
