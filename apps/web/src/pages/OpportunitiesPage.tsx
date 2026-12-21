import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowRight, Lightbulb, RefreshCw } from 'lucide-react';
import {
  EvidenceBadge,
  EvidenceStrip,
  type EvidenceSummaryData,
} from '../components/EvidenceBadge';
import { GlassPanel, LoadingSkeleton, PageHeader } from '../components/ui/Glass';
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
      <PageHeader
        eyebrow="Actionable Visibility Gaps"
        title="GEO Opportunity Explorer"
        subtitle="Prompts where competitors appear in prompt-averaged benchmark answers while your primary brand is absent or under-represented. Measured via provider API; not consumer AI apps."
        actions={
          <>
            <EvidenceBadge type="DERIVED_ESTIMATE" />
            <EvidenceBadge type="LLM_BENCHMARK" />
            <button
              type="button"
              disabled={recompute.isPending}
              onClick={() => recompute.mutate()}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${recompute.isPending ? 'animate-spin' : ''}`} />
              <span>{recompute.isPending ? 'Recomputing…' : 'Recompute Scores'}</span>
            </button>
          </>
        }
      />

      <EvidenceStrip
        evidence={data?.evidence}
        fallbackPromptCount={opportunities.length}
        fallbackResponseCount={opportunities.length}
      />

      {isLoading ? (
        <LoadingSkeleton rows={3} />
      ) : (
        <div className="space-y-3.5">
          {opportunities.map((opp) => {
            const bd = opp.scoreBreakdown ?? {};
            const primaryRate = typeof bd.primaryMentionRate === 'number' ? bd.primaryMentionRate : null;
            const competitorRate = typeof bd.competitorMentionRate === 'number' ? bd.competitorMentionRate : null;
            const repCount =
              typeof bd.responseCount === 'number'
                ? bd.responseCount
                : typeof bd.repetitions === 'number'
                  ? bd.repetitions
                  : null;
            const highPriority = opp.score >= 70;

            return (
              <GlassPanel
                key={opp.id}
                variant={highPriority ? 'elevated' : 'default'}
                interactive
                className={`p-5 sm:p-6 ${highPriority ? 'border-[#DFFF4F]/25' : ''}`}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold tabular-nums ${
                          highPriority
                            ? 'border-[#DFFF4F]/45 bg-[#DFFF4F]/15 text-[#DFFF4F]'
                            : 'border-[#A3339B]/40 bg-[#51245F]/40 text-[#E0B3FF]'
                        }`}
                      >
                        Score {opp.score.toFixed(1)}
                      </span>
                      <span className="rounded-full border border-[rgba(230,210,245,0.16)] bg-[#24142C]/70 px-2.5 py-0.5 text-[11px] font-medium text-[#B0A7B8]">
                        {opp.type} · {opp.status}
                      </span>
                      {primaryRate !== null && (
                        <span className="rounded-full border border-[rgba(230,210,245,0.14)] bg-[#140E1C]/75 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-[#E5DCEB]">
                          Own: {(primaryRate * 100).toFixed(0)}%
                        </span>
                      )}
                      {competitorRate !== null && (
                        <span className="rounded-full border border-amber-400/30 bg-amber-400/12 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-amber-200">
                          Competitors: {(competitorRate * 100).toFixed(0)}%
                        </span>
                      )}
                      {repCount !== null && (
                        <span className="font-mono text-[11px] tabular-nums text-[#81778B]">
                          ({repCount} reps averaged)
                        </span>
                      )}
                    </div>

                    <h3 className="mt-3 font-display text-base font-semibold tracking-tight text-[#F5F1F7]">
                      {opp.title}
                    </h3>
                    <p className="mt-1.5 text-xs leading-relaxed text-[#B0A7B8]">{opp.summary}</p>

                    {primaryRate !== null && competitorRate !== null && (
                      <div className="mt-4 grid max-w-md grid-cols-2 gap-3 text-[11px]">
                        <div>
                          <div className="flex justify-between text-[#81778B]">
                            <span>Your brand</span>
                            <span className="font-mono text-[#DFFF4F]">{Math.round(primaryRate * 100)}%</span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#100D16]">
                            <div
                              className="h-full rounded-full bg-[#DFFF4F]"
                              style={{ width: `${Math.round(primaryRate * 100)}%` }}
                            />
                          </div>
                        </div>
                        <div>
                          <div className="flex justify-between text-[#81778B]">
                            <span>Competitors</span>
                            <span className="font-mono text-[#F09CEB]">{Math.round(competitorRate * 100)}%</span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#100D16]">
                            <div
                              className="h-full rounded-full bg-[#C84BC0]"
                              style={{ width: `${Math.round(competitorRate * 100)}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={createBrief.isPending}
                    onClick={() => createBrief.mutate(opp)}
                    className="btn-lime inline-flex shrink-0 items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs disabled:opacity-50"
                  >
                    <span>Create Content Brief</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </GlassPanel>
            );
          })}
          {opportunities.length === 0 && (
            <GlassPanel className="flex flex-col items-center justify-center p-10 text-center">
              <Lightbulb className="h-7 w-7 text-[#A3339B]" />
              <p className="mt-3 text-sm font-medium text-[#F5F1F7]">No prompt-gap opportunities detected yet</p>
              <p className="mt-1 max-w-md text-xs text-[#81778B]">
                Run a benchmark with competitors configured, then click Recompute Scores to surface evidence-backed visibility gaps.
              </p>
            </GlassPanel>
          )}
        </div>
      )}
    </div>
  );
}
