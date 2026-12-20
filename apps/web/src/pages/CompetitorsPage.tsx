import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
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
    return <div className="py-10 text-xs text-[#717182]">Loading competitor intelligence…</div>;
  }

  const allRows = data?.matrix ?? [];
  const models = Array.from(new Set(allRows.map((r) => r.servedModel)));
  const activeModel = selectedModel && models.includes(selectedModel) ? selectedModel : models[0];
  const rows = allRows.filter((r) => !activeModel || r.servedModel === activeModel);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Competitor Intelligence</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Prompt-averaged mention rate, share of voice with bootstrap 95% CIs, valid-rank prominence, and mention-level net sentiment. Measured via provider API; not consumer AI apps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EvidenceBadge type="LLM_BENCHMARK" model={activeModel} />
          <SampleSize n={data?.n ?? 0} unit="responses" />
        </div>
      </div>

      {/* Evidence Provenance Strip */}
      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={rows[0]?.promptCount ?? 0}
        fallbackResponseCount={data?.n ?? 0}
        fallbackModels={models}
      />

      {/* Filter & Period Comparison Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#262633] bg-[#121216] p-3.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {models.length > 1 && (
            <label className="inline-flex items-center gap-1.5 text-[#A1A1B0]">
              <span>Served model</span>
              <select
                value={activeModel ?? ''}
                onChange={(e) => setSelectedModel(e.target.value)}
                className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1 font-mono text-xs text-[#F5F5F7]"
              >
                {models.map((m) => (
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
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
            <span>–</span>
            <input
              type="date"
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
              value={compareFrom}
              onChange={(e) => setCompareFrom(e.target.value)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
            />
            <span>–</span>
            <input
              type="date"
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

      {data?.warning && (
        <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-300">
          {data.warning}
        </div>
      )}

      {/* Competitor Matrix — Mention-Level Net Sentiment */}
      <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] px-5 py-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F5F5F7]">
              Visibility &amp; Mention-Level Sentiment Matrix
            </h2>
            <p className="mt-0.5 text-[11px] text-[#717182]">
              Net sentiment is aggregated at the mention level (1 vote per BrandMention) so multi-aspect mentions are never double-counted.
            </p>
          </div>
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
                <th className="px-4 py-2.5 text-right font-medium">Mention Rate (95% CI)</th>
                <th className="px-4 py-2.5 text-right font-medium">Presence SoV (95% CI)</th>
                <th className="px-4 py-2.5 text-right font-medium">Prominence</th>
                <th className="px-4 py-2.5 text-right font-medium">Period Change</th>
                <th className="px-4 py-2.5 text-right font-medium">Mention-Level Net</th>
                <th className="px-5 py-2.5 font-medium">Mention Split (Pos / Mix / Neu / Neg)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262633]">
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
                  <tr key={`${r.brandId}-${r.servedModel}`} className="transition-colors hover:bg-[#18181F]">
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap items-center gap-2">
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
                        {(r.routingMismatchCount ?? 0) > 0 && (
                          <ModelRoutingBadge
                            routing="MISMATCH"
                            requestedModel={r.requestedModels?.[0]}
                            servedModel={r.servedModel}
                          />
                        )}
                      </div>
                      <div className="mt-0.5 font-mono text-[10px] text-[#717182]">
                        {r.provider ? `${r.provider} · ` : ''}
                        {r.servedModel} · {r.promptCount}p / {r.responseCount}r
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#F5F5F7]">
                      <div>{(r.mentionRate * 100).toFixed(1)}%</div>
                      {r.mentionRateCi && (
                        <div className="text-[10px] text-[#717182]">
                          [{(r.mentionRateCi.lower * 100).toFixed(1)}%, {(r.mentionRateCi.upper * 100).toFixed(1)}%]
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#A855F7]">
                      <div>{(r.shareOfVoice * 100).toFixed(1)}%</div>
                      {r.shareOfVoiceCi && (
                        <div className="text-[10px] text-[#717182]">
                          [{(r.shareOfVoiceCi.lower * 100).toFixed(1)}%, {(r.shareOfVoiceCi.upper * 100).toFixed(1)}%]
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular-nums text-[#D4D4DE]">
                      <div>{r.conditionalProminence.toFixed(2)}</div>
                      {typeof r.unconditionalProminence === 'number' && (
                        <div className="text-[10px] text-[#717182]">
                          uncond {r.unconditionalProminence.toFixed(2)}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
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
                        <span className="text-[11px] text-[#717182]">—</span>
                      )}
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
                            {s.positive} / {s.mixed} / {s.neutral} / {s.negative} ({s.total} mentions)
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
                  <td colSpan={7} className="px-5 py-10 text-center text-xs text-[#717182]">
                    No competitor comparison observations yet. Run a benchmark to populate this matrix.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Clearly Separated Aspect-Level Sentiment Breakdown */}
      <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] px-5 py-3">
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Aspect-Level Sentiment Predictions</h2>
              <span className="rounded border border-[#343446] bg-[#18181F] px-2 py-0.5 text-[10px] font-medium text-[#A1A1B0]">
                Aspect-level (separate from mention-level net sentiment)
              </span>
            </div>
            <p className="mt-0.5 text-[11px] text-[#717182]">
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
            <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
              <tr>
                <th className="px-5 py-2.5 font-medium">Aspect</th>
                <th className="px-4 py-2.5 text-right font-medium text-emerald-400">Positive</th>
                <th className="px-4 py-2.5 text-right font-medium text-amber-400">Mixed</th>
                <th className="px-4 py-2.5 text-right font-medium">Neutral</th>
                <th className="px-4 py-2.5 text-right font-medium text-[#FB7185]">Negative</th>
                <th className="px-5 py-2.5 text-right font-medium">Predictions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262633]">
              {(aspectData?.byAspect ?? [])
                .slice()
                .sort((a, b) => b.total - a.total)
                .map((row) => (
                  <tr key={row.aspect} className="hover:bg-[#18181F]">
                    <td className="px-5 py-2.5 font-medium text-[#F5F5F7]">
                      <span>{row.aspect}</span>
                      {row.insufficientData && (
                        <span className="ml-2 rounded border border-amber-500/25 bg-amber-500/10 px-1.5 py-0.5 text-[10px] text-amber-300">
                          low n
                        </span>
                      )}
                    </td>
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
