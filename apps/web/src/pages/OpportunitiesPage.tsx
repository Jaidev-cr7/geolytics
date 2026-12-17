import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { EvidenceBadge } from '../components/EvidenceBadge';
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

  const { data } = useQuery({
    queryKey: ['opportunities', orgId],
    queryFn: () => apiFetch<{ opportunities: Opportunity[] }>(`/orgs/${orgId}/opportunities`),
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

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">GEO Opportunity Explorer</h1>
          <p className="text-sm text-slate-500">
            Prompts where competitors appear in benchmark answers while your brand is absent.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <EvidenceBadge type="DERIVED_ESTIMATE" />
          <button
            type="button"
            onClick={() => recompute.mutate()}
            className="rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white"
          >
            Recompute Scores
          </button>
        </div>
      </div>

      <div className="space-y-3">
        {(data?.opportunities ?? []).map((opp) => (
          <div key={opp.id} className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="rounded bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-800">
                    Score {opp.score.toFixed(1)}
                  </span>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">
                    {opp.type} · {opp.status}
                  </span>
                </div>
                <h3 className="mt-2 font-semibold text-slate-900">{opp.title}</h3>
                <p className="mt-1 text-sm text-slate-600">{opp.summary}</p>
              </div>
              <button
                type="button"
                disabled={createBrief.isPending}
                onClick={() => createBrief.mutate(opp)}
                className="rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                Create Content Brief →
              </button>
            </div>
          </div>
        ))}
        {(data?.opportunities ?? []).length === 0 && (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            No prompt-gap opportunities detected yet. Run a benchmark with competitors configured.
          </div>
        )}
      </div>
    </div>
  );
}
