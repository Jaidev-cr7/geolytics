import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { apiFetch } from '../lib/api';

interface Brief {
  id: string;
  title: string;
  status: string;
  evidencePack: {
    promptText?: string;
    sources?: Array<{ sourceId: string; url: string; title: string; domain: string }>;
  };
  versions: Array<{
    versionNo: number;
    content: Record<string, unknown>;
    generationModel: string | null;
    validationWarnings: string[];
  }>;
}

export function ContentStudioPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();

  const { data } = useQuery({
    queryKey: ['briefs', orgId],
    queryFn: () => apiFetch<{ briefs: Brief[] }>(`/orgs/${orgId}/briefs`),
    enabled: Boolean(orgId),
  });

  const approve = useMutation({
    mutationFn: (id: string) => apiFetch(`/orgs/${orgId}/briefs/${id}/approve`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['briefs', orgId] }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Content Studio</h1>
        <p className="text-sm text-slate-500">
          Evidence-backed content briefs generated via OpenRouter. Unverified URLs outside the evidence pack are automatically stripped.
        </p>
      </div>

      <div className="space-y-4">
        {(data?.briefs ?? []).map((b) => {
          const latest = b.versions[0];
          return (
            <div key={b.id} className="rounded-xl border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-semibold text-slate-900">{b.title}</h3>
                  <p className="text-xs text-slate-500">
                    Status: {b.status} · Model: {latest?.generationModel ?? 'manual'}
                  </p>
                </div>
                {b.status !== 'APPROVED' && (
                  <button
                    type="button"
                    onClick={() => approve.mutate(b.id)}
                    className="rounded-md bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
                  >
                    Approve Brief (Admin)
                  </button>
                )}
              </div>

              {latest?.validationWarnings && latest.validationWarnings.length > 0 && (
                <div className="mt-3 rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900">
                  Validation warnings: {latest.validationWarnings.join('; ')}
                </div>
              )}

              <pre className="mt-3 max-h-64 overflow-auto rounded bg-slate-50 p-3 text-xs text-slate-700">
                {JSON.stringify(latest?.content ?? {}, null, 2)}
              </pre>
            </div>
          );
        })}
        {(data?.briefs ?? []).length === 0 && (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            No briefs yet. Open the Opportunities page and click &ldquo;Create Content Brief&rdquo;.
          </div>
        )}
      </div>
    </div>
  );
}
