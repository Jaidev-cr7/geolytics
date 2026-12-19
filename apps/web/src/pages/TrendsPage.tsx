import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { EvidenceBadge, SampleSize } from '../components/EvidenceBadge';
import { apiFetch } from '../lib/api';

interface TrendResponse {
  evidenceType: 'LLM_BENCHMARK';
  n: number;
  groupBy: 'brand' | 'competitor' | 'content_format';
  granularity: 'day' | 'week';
  models: string[];
  points: Array<{
    bucket: string;
    servedModel: string;
    seriesKey: string;
    seriesLabel: string;
    mentionRate: number;
    promptCount: number;
    responseCount: number;
    insufficientData: boolean;
  }>;
}

const LINE_COLORS = ['#4f46e5', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899'];

export function TrendsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [groupBy, setGroupBy] = useState<'brand' | 'competitor' | 'content_format'>('competitor');
  const [granularity, setGranularity] = useState<'day' | 'week'>('day');

  const { data, isLoading } = useQuery({
    queryKey: ['trends', orgId, groupBy, granularity],
    queryFn: () =>
      apiFetch<TrendResponse>(
        `/orgs/${orgId}/analytics/trends?groupBy=${groupBy}&granularity=${granularity}`,
      ),
    enabled: Boolean(orgId),
  });

  // Pivot points into Recharts rows by bucket (scoped to first model if multiple exist)
  const selectedModel = data?.models[0];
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

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Historical Visibility Trends</h1>
          <p className="text-sm text-slate-500">
            Track brand visibility, competitor visibility, and visibility grouped by answer content format over time.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <EvidenceBadge type="LLM_BENCHMARK" model={selectedModel} />
          <SampleSize n={data?.n ?? 0} unit="responses" />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex rounded-md border border-slate-300 bg-slate-50 p-0.5 text-sm">
          {(
            [
              ['brand', 'Brand over time'],
              ['competitor', 'Brand vs. Competitors'],
              ['content_format', 'By Content Format'],
            ] as const
          ).map(([val, label]) => (
            <button
              key={val}
              type="button"
              onClick={() => setGroupBy(val)}
              className={`rounded px-3 py-1.5 font-medium ${
                groupBy === val ? 'bg-indigo-600 text-white' : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="ml-auto flex rounded-md border border-slate-300 bg-slate-50 p-0.5 text-sm">
          {(['day', 'week'] as const).map((g) => (
            <button
              key={g}
              type="button"
              onClick={() => setGranularity(g)}
              className={`rounded px-3 py-1.5 font-medium ${
                granularity === g ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-200'
              }`}
            >
              {g === 'day' ? 'Daily' : 'Weekly'}
            </button>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        {isLoading ? (
          <div className="py-12 text-center text-sm text-slate-500">Loading trend series…</div>
        ) : chartRows.length > 0 ? (
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartRows}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="bucket" />
                <YAxis unit="%" domain={[0, 100]} />
                <Tooltip />
                <Legend />
                {seriesLabels.map((label, idx) => (
                  <Line
                    key={label}
                    type="monotone"
                    dataKey={label}
                    stroke={LINE_COLORS[idx % LINE_COLORS.length]}
                    strokeWidth={2}
                    dot={{ r: 3 }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="py-12 text-center text-sm text-slate-500">
            No trend observations yet. Execute benchmark runs across dates to visualize historical trends.
          </div>
        )}
      </div>
    </div>
  );
}
