import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { EvidenceBadge, SampleSize } from '../components/EvidenceBadge';
import { apiFetch } from '../lib/api';

interface CompetitorMatrixRow {
  brandId: string;
  brandName: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  servedModel: string;
  promptCount: number;
  responseCount: number;
  mentionRate: number;
  mentionRateCi: { lower: number; upper: number };
  shareOfVoice: number;
  rawCountShareOfVoice: number;
  conditionalProminence: number;
  sentiment: {
    positive: number;
    negative: number;
    neutral: number;
    mixed: number;
    netSentiment: number;
    total: number;
  } | null;
}

interface CompetitorsResponse {
  evidenceType: 'LLM_BENCHMARK';
  n: number;
  sentimentModel: { name: string; version: string; kind: string } | null;
  activeSentimentModel?: { name: string; version: string; kind: string } | null;
  warning?: string | null;
  matrix: CompetitorMatrixRow[];
}

interface SentimentResponse {
  n: number;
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

export function CompetitorsPage() {
  const { orgId } = useParams<{ orgId: string }>();

  const { data, isLoading } = useQuery({
    queryKey: ['competitors', orgId],
    queryFn: () => apiFetch<CompetitorsResponse>(`/orgs/${orgId}/analytics/competitors`),
    enabled: Boolean(orgId),
  });

  const { data: aspectData } = useQuery({
    queryKey: ['sentiment-aspects', orgId],
    queryFn: () => apiFetch<SentimentResponse>(`/orgs/${orgId}/analytics/sentiment?evidenceType=LLM_BENCHMARK`),
    enabled: Boolean(orgId),
  });

  if (isLoading) {
    return <div className="py-10 text-xs text-[#717182]">Loading competitor intelligence…</div>;
  }

  const rows = data?.matrix ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Competitor Intelligence</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Side-by-side mention rate, share of voice, prominence, and entity-specific LLM sentiment across tracked competitors.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EvidenceBadge type="LLM_BENCHMARK" model={rows[0]?.servedModel} />
          <SampleSize n={data?.n ?? 0} unit="responses" />
        </div>
      </div>

      {data?.warning && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
          {data.warning}
        </div>
      )}

      {/* Competitor Matrix */}
      <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] px-5 py-3">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">Visibility &amp; Sentiment Matrix</h2>
          {data?.sentimentModel && (
            <span className="font-mono text-[11px] text-[#717182]">
              Sentiment: {data.sentimentModel.name} ({data.sentimentModel.version})
            </span>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
              <tr>
                <th className="px-5 py-2.5 font-medium">Brand</th>
                <th className="px-4 py-2.5 text-right font-medium">Mention Rate</th>
                <th className="px-4 py-2.5 text-right font-medium">Presence SoV</th>
                <th className="px-4 py-2.5 text-right font-medium">Prominence</th>
                <th className="px-4 py-2.5 text-right font-medium">Net Sentiment</th>
                <th className="px-5 py-2.5 font-medium">Sentiment Split (Pos / Mix / Neu / Neg)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262633]">
              {rows.map((r) => {
                const s = r.sentiment;
                return (
                  <tr key={`${r.brandId}-${r.servedModel}`} className="transition-colors hover:bg-[#18181F]">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#F5F5F7]">{r.brandName}</span>
                        <span
                          className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                            r.kind === 'PRIMARY'
                              ? 'border-[#8B5CF6]/35 bg-[#7C3AED]/15 text-[#C4B5FD]'
                              : 'border-[#343446] bg-[#18181F] text-[#A1A1B0]'
                          }`}
                        >
                          {r.kind}
                        </span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#F5F5F7]">
                      {(r.mentionRate * 100).toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#A855F7]">
                      {(r.shareOfVoice * 100).toFixed(1)}%
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#D4D4DE]">
                      {r.conditionalProminence.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums">
                      {s ? (
                        <span
                          className={
                            s.netSentiment > 0.1
                              ? 'text-emerald-400'
                              : s.netSentiment < -0.1
                                ? 'text-[#FB7185]'
                                : 'text-[#A1A1B0]'
                          }
                        >
                          {s.netSentiment >= 0 ? '+' : ''}
                          {(s.netSentiment * 100).toFixed(0)}%
                        </span>
                      ) : (
                        <span className="text-[#717182]">—</span>
                      )}
                    </td>
                    <td className="px-5 py-3">
                      {s && s.total > 0 ? (
                        <div className="space-y-1">
                          <div className="flex h-1.5 w-44 overflow-hidden rounded-full bg-[#20202A]">
                            <div className="bg-emerald-400" style={{ width: `${(s.positive / s.total) * 100}%` }} />
                            <div className="bg-amber-400" style={{ width: `${(s.mixed / s.total) * 100}%` }} />
                            <div className="bg-[#717182]" style={{ width: `${(s.neutral / s.total) * 100}%` }} />
                            <div className="bg-[#FB7185]" style={{ width: `${(s.negative / s.total) * 100}%` }} />
                          </div>
                          <div className="font-mono text-[10px] tabular-nums text-[#717182]">
                            {s.positive} / {s.mixed} / {s.neutral} / {s.negative} (n={s.total})
                          </div>
                        </div>
                      ) : (
                        <span className="text-[#717182]">No scored mentions</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-xs text-[#717182]">
                    No competitor comparison observations yet. Run a Live Check to populate this matrix.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Aspect Breakdown */}
      <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
        <div className="flex items-center justify-between border-b border-[#262633] px-5 py-3">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">Sentiment by Aspect</h2>
          <SampleSize n={aspectData?.n ?? 0} unit="mentions" />
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
              <tr>
                <th className="px-5 py-2.5 font-medium">Aspect</th>
                <th className="px-4 py-2.5 text-right font-medium text-emerald-400">Positive</th>
                <th className="px-4 py-2.5 text-right font-medium text-amber-400">Mixed</th>
                <th className="px-4 py-2.5 text-right font-medium">Neutral</th>
                <th className="px-4 py-2.5 text-right font-medium text-[#FB7185]">Negative</th>
                <th className="px-5 py-2.5 text-right font-medium">Total</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262633]">
              {(aspectData?.byAspect ?? [])
                .slice()
                .sort((a, b) => b.total - a.total)
                .map((row) => (
                  <tr key={row.aspect} className="hover:bg-[#18181F]">
                    <td className="px-5 py-2.5 font-medium text-[#F5F5F7]">{row.aspect}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-300">{row.POSITIVE ?? 0}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-amber-300">{row.MIXED ?? 0}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#A1A1B0]">{row.NEUTRAL ?? 0}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#FB7185]">{row.NEGATIVE ?? 0}</td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-[#F5F5F7]">{row.total}</td>
                  </tr>
                ))}
              {(aspectData?.byAspect ?? []).length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-xs text-[#717182]">
                    No aspect sentiment predictions recorded yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
