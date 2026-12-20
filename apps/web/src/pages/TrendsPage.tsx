import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { Info, Radar } from 'lucide-react';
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

const SERIES_COLORS = ['#8B5CF6', '#34D399', '#FBBF24', '#38BDF8', '#FB7185', '#C084FC'];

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
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Historical Visibility Trends</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Track genuine mention-rate changes across dates with prompt-level 95% bootstrap confidence intervals. Measured via provider API; not consumer AI apps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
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
        </div>
      </div>

      {/* Evidence Provenance Strip */}
      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={filteredPoints[0]?.promptCount ?? 0}
        fallbackResponseCount={data?.n ?? 0}
        fallbackModels={models}
      />

      {/* Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#262633] bg-[#121216] p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-[#262633] bg-[#09090C] p-0.5 text-xs">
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
                className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                  groupBy === val ? 'bg-[#7C3AED] text-white' : 'text-[#A1A1B0] hover:text-[#F5F5F7]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-lg border border-[#262633] bg-[#09090C] p-0.5 text-xs">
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
                className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
                  granularity === g ? 'bg-[#20202A] text-[#F5F5F7]' : 'text-[#A1A1B0] hover:text-[#F5F5F7]'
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
              className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 font-mono text-xs text-[#F5F5F7]"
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
          <label className="inline-flex items-center gap-1.5 text-[#717182]">
            <span>From</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
          </label>
          <label className="inline-flex items-center gap-1.5 text-[#717182]">
            <span>To</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
          </label>
          {(fromDate || toDate) && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              className="rounded-md border border-[#262633] px-2 py-1 text-[11px] text-[#A1A1B0] hover:bg-[#18181F] hover:text-[#F5F5F7]"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Single-Date Honest Notice */}
      {!isLoading && isSingleBucket && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
          <div className="flex items-start gap-2.5">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <div>
              <span className="font-semibold">Single observation date ({String(chartRows[0]?.bucket)}):</span>{' '}
              Historical trend lines require benchmark runs across at least 2 distinct dates. Showing the genuine single-date snapshot below without synthetic backfill.
            </div>
          </div>
          <Link
            to={`/app/${orgId}/runs`}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-amber-400/30 bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#F5F5F7] hover:bg-[#20202A]"
          >
            <Radar className="h-3.5 w-3.5 text-[#8B5CF6]" />
            <span>Launch Benchmark Run</span>
          </Link>
        </div>
      )}

      {/* Visualization Card */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
        {isLoading ? (
          <div className="py-16 text-center text-xs text-[#717182]">Loading historical visibility data…</div>
        ) : chartRows.length === 0 ? (
          <div className="py-16 text-center text-xs text-[#717182]">
            No benchmark observations match the selected date range.
          </div>
        ) : isSingleBucket ? (
          <div>
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-[#F5F5F7]">
                  Snapshot Comparison — {String(chartRows[0]?.bucket)}
                </h2>
                <p className="mt-0.5 text-xs text-[#717182]">
                  {selectedModel} · Mention rate across {filteredPoints[0]?.promptCount ?? 0} evaluated prompts
                </p>
              </div>
            </div>
            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={snapshotData}>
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
                  <Bar dataKey="mentionRatePct" name="Mention Rate (%)" fill="#8B5CF6" radius={[4, 4, 0, 0]} maxBarSize={48} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        ) : (
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartRows}>
                <CartesianGrid stroke="#262633" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="bucket"
                  tick={{ fill: '#A1A1B0', fontSize: 11 }}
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
                  contentStyle={{
                    backgroundColor: '#18181F',
                    border: '1px solid #343446',
                    borderRadius: '8px',
                    fontSize: '12px',
                    color: '#F5F5F7',
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '12px', color: '#A1A1B0' }} />
                {seriesLabels.map((label, idx) => (
                  <Line
                    key={label}
                    type="monotone"
                    dataKey={label}
                    stroke={SERIES_COLORS[idx % SERIES_COLORS.length]}
                    strokeWidth={2}
                    dot={{ r: 3.5 }}
                    activeDot={{ r: 5 }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Bucket Confidence Interval Breakdown */}
      {filteredPoints.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
          <div className="flex items-center justify-between border-b border-[#262633] px-5 py-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Bucket-Level Bootstrap Confidence Intervals</h2>
              <p className="text-[11px] text-[#717182]">
                Per-bucket mention rates with prompt-level 95% bootstrap CIs and sample sufficiency checks.
              </p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
                <tr>
                  <th className="px-5 py-2.5 font-medium">Bucket</th>
                  <th className="px-4 py-2.5 font-medium">Series</th>
                  <th className="px-4 py-2.5 text-right font-medium">Mention Rate</th>
                  <th className="px-4 py-2.5 text-right font-medium">95% Bootstrap CI</th>
                  <th className="px-5 py-2.5 text-right font-medium">Sample Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#262633]">
                {filteredPoints.slice(-30).map((pt) => {
                  const ci = getPointCi(pt);
                  return (
                    <tr key={`${pt.bucket}-${pt.seriesKey}-${pt.servedModel}`} className="hover:bg-[#18181F]">
                      <td className="px-5 py-2 font-mono text-[#A1A1B0]">{pt.bucket}</td>
                      <td className="px-4 py-2 font-medium text-[#F5F5F7]">{pt.seriesLabel}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums text-[#F5F5F7]">
                        {(pt.mentionRate * 100).toFixed(1)}%
                      </td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums text-[#A1A1B0]">
                        {ci ? `[${(ci.lower * 100).toFixed(1)}%, ${(ci.upper * 100).toFixed(1)}%]` : '—'}
                      </td>
                      <td className="px-5 py-2 text-right">
                        <SampleSize n={pt.promptCount} unit="prompts" />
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
