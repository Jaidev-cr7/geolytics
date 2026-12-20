import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { RefreshCw } from 'lucide-react';
import {
  EvidenceBadge,
  EvidenceStrip,
  type EvidenceSummaryData,
} from '../components/EvidenceBadge';
import { apiFetch } from '../lib/api';

interface Opportunity {
  id: string;
  type: string;
  title: string;
  summary: string;
  score: number;
  status: string;
  scoreBreakdown: Record<string, unknown>;
}

export function OpportunitiesPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['opportunities', orgId],
    queryFn: () =>
      apiFetch<{ opportunities: Opportunity[]; evidence?: EvidenceSummaryData | null }>(
        `/orgs/${orgId}/opportunities`,
      ),
    enabled: Boolean(orgId),
  });

  const recompute = useMutation({
    mutationFn: () => apiFetch(`/orgs/${orgId}/opportunities/recompute`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['opportunities', orgId] }),
  });

  const createBrief = useMutation({
    mutationFn: (opp: Opportunity) =>
      apiFetch<{ brief: { id: string } }>(`/orgs/${orgId}/briefs`, {
        method: 'POST',
        body: JSON.stringify({
          opportunityId: opp.id,
          title: `Brief: ${opp.title}`,
          generateImmediately: true,
        }),
      }),
    onSuccess: () => navigate(`/app/${orgId}/content`),
  });

  const opportunities = data?.opportunities ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">GEO Opportunity Explorer</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Prompts where competitors appear in prompt-averaged benchmark answers while your primary brand is absent or under-represented. Measured via provider API; not consumer AI apps.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EvidenceBadge type="DERIVED_ESTIMATE" />
          <EvidenceBadge type="LLM_BENCHMARK" />
          <button
            type="button"
            disabled={recompute.isPending}
            onClick={() => recompute.mutate()}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs font-semibold text-[#F5F5F7] transition-colors hover:bg-[#20202A] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${recompute.isPending ? 'animate-spin' : ''}`} />
            <span>{recompute.isPending ? 'Recomputing…' : 'Recompute Scores'}</span>
          </button>
        </div>
      </div>

      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={opportunities.length}
        fallbackResponseCount={opportunities.length}
      />

      {isLoading ? (
        <div className="py-10 text-xs text-[#717182]">Loading prompt-gap opportunities…</div>
      ) : (
        <div className="space-y-3">
          {opportunities.map((opp) => {
            const bd = opp.scoreBreakdown ?? {};
            const primaryRate =
              typeof bd.primaryMentionRate === 'number' ? bd.primaryMentionRate : null;
            const competitorRate =
              typeof bd.competitorMentionRate === 'number' ? bd.competitorMentionRate : null;
            const repCount =
              typeof bd.responseCount === 'number'
                ? bd.responseCount
                : typeof bd.repetitions === 'number'
                  ? bd.repetitions
                  : null;

            return (
              <div
                key={opp.id}
                className="rounded-xl border border-[#262633] bg-[#121216] p-5 transition-colors hover:border-[#343446]"
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded border border-[#8B5CF6]/35 bg-[#7C3AED]/15 px-2 py-0.5 font-mono text-xs font-semibold text-[#C4B5FD] tabular-nums">
                        Score {opp.score.toFixed(1)}
                      </span>
                      <span className="rounded border border-[#343446] bg-[#18181F] px-2 py-0.5 text-[11px] font-medium text-[#A1A1B0]">
                        {opp.type} · {opp.status}
                      </span>
                      {primaryRate !== null && (
                        <span className="rounded border border-[#262633] bg-[#18181F] px-2 py-0.5 font-mono text-[11px] text-[#A1A1B0] tabular-nums">
                          Own: {(primaryRate * 100).toFixed(0)}%
                        </span>
                      )}
                      {competitorRate !== null && (
                        <span className="rounded border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 font-mono text-[11px] text-amber-300 tabular-nums">
                          Competitors: {(competitorRate * 100).toFixed(0)}%
                        </span>
                      )}
                      {repCount !== null && (
                        <span className="font-mono text-[11px] text-[#717182] tabular-nums">
                          ({repCount} reps averaged)
                        </span>
                      )}
                    </div>
                    <h3 className="mt-2.5 text-sm font-semibold text-[#F5F5F7]">{opp.title}</h3>
                    <p className="mt-1 text-xs leading-relaxed text-[#A1A1B0]">{opp.summary}</p>
                  </div>
                  <button
                    type="button"
                    disabled={createBrief.isPending}
                    onClick={() => createBrief.mutate(opp)}
                    className="shrink-0 rounded-md bg-[#7C3AED] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#6D28D9] disabled:opacity-50"
                  >
                    Create Content Brief →
                  </button>
                </div>
              </div>
            );
          })}
          {opportunities.length === 0 && (
            <div className="rounded-xl border border-[#262633] bg-[#121216] p-8 text-center text-xs text-[#717182]">
              No prompt-gap opportunities detected yet. Run a benchmark with competitors configured, then click Recompute Scores.
            </div>
          )}
        </div>
      )}
    </div>
  );
}
