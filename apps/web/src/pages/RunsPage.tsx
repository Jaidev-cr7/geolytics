import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Play, RotateCcw } from 'lucide-react';
import { EvidenceBadge, ModelRoutingBadge } from '../components/EvidenceBadge';
import { apiFetch, ApiError, resumeRunBatch } from '../lib/api';

interface RunBatchCounts {
  llmTotal?: number;
  llmSucceeded?: number;
  llmFailed?: number;
  llmSkippedBudget?: number;
  llmSkippedUnavailable?: number;
  searchTotal?: number;
  searchSucceeded?: number;
  searchFailed?: number;
  searchSkippedBudget?: number;
  searchCacheHits?: number;
}

interface RunBatch {
  id: string;
  status: string;
  trigger: string;
  counts: RunBatchCounts;
  config?: {
    repetitions?: number;
    includeSearch?: boolean;
    useGrounding?: boolean;
  };
  createdAt: string;
}

interface PromptItem {
  id: string;
  text: string;
  isActive?: boolean;
}

interface ModelItem {
  id: string;
  provider?: string;
  modelIdentifier: string;
  displayName: string;
  enabled?: boolean;
}

const STATUS_BADGE: Record<string, string> = {
  COMPLETED: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  SUCCEEDED: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  RUNNING: 'border-sky-500/30 bg-sky-500/10 text-sky-300',
  QUEUED: 'border-[#343446] bg-[#18181F] text-[#A1A1B0]',
  PENDING: 'border-[#343446] bg-[#18181F] text-[#A1A1B0]',
  PARTIAL: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  FAILED: 'border-[#F43F5E]/30 bg-[#F43F5E]/10 text-[#FB7185]',
  SKIPPED_BUDGET: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
  SKIPPED_PROVIDER_UNAVAILABLE: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
};

function statusClass(status: string): string {
  return STATUS_BADGE[status] ?? 'border-[#343446] bg-[#18181F] text-[#A1A1B0]';
}

export function RunsListPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [showLauncher, setShowLauncher] = useState(false);
  const [selectedPromptIds, setSelectedPromptIds] = useState<string[]>([]);
  const [selectedModelIds, setSelectedModelIds] = useState<string[]>([]);
  const [repetitions, setRepetitions] = useState<number>(3);
  const [includeSearch, setIncludeSearch] = useState<boolean>(true);
  const [useGrounding, setUseGrounding] = useState<boolean>(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [resumeNotice, setResumeNotice] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ['runs', orgId],
    queryFn: () => apiFetch<{ batches: RunBatch[] }>(`/orgs/${orgId}/runs`),
    enabled: Boolean(orgId),
  });

  const { data: promptsData } = useQuery({
    queryKey: ['prompts', orgId],
    queryFn: () => apiFetch<{ prompts: PromptItem[] }>(`/orgs/${orgId}/prompts`),
    enabled: Boolean(orgId && showLauncher),
  });

  const { data: modelsData } = useQuery({
    queryKey: ['models', orgId],
    queryFn: () => apiFetch<{ models: ModelItem[] }>(`/orgs/${orgId}/models`),
    enabled: Boolean(orgId && showLauncher),
  });

  useEffect(() => {
    if (showLauncher && selectedModelIds.length === 0 && modelsData?.models?.length) {
      setSelectedModelIds([modelsData.models[0].id]);
    }
  }, [showLauncher, modelsData, selectedModelIds.length]);

  useEffect(() => {
    if (showLauncher && selectedPromptIds.length === 0 && promptsData?.prompts?.length) {
      setSelectedPromptIds(promptsData.prompts.slice(0, 10).map((p) => p.id));
    }
  }, [showLauncher, promptsData, selectedPromptIds.length]);

  const launchRun = useMutation({
    mutationFn: () =>
      apiFetch<{ batch: { id: string } }>(`/orgs/${orgId}/runs`, {
        method: 'POST',
        body: JSON.stringify({
          promptIds: selectedPromptIds,
          modelIds: selectedModelIds,
          repetitions,
          includeSearch,
          useGrounding,
        }),
      }),
    onSuccess: (res) => {
      setLaunchError(null);
      setShowLauncher(false);
      void qc.invalidateQueries({ queryKey: ['runs', orgId] });
      navigate(`/app/${orgId}/runs/${res.batch.id}`);
    },
    onError: (err) => {
      setLaunchError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Failed to launch run');
    },
  });

  const resumeBatch = useMutation({
    mutationFn: (batchId: string) => resumeRunBatch(orgId!, batchId),
    onSuccess: (res, batchId) => {
      const llmCount = res.resumedLlmRuns ?? res.requeuedLlm ?? res.requeuedProviderRuns ?? 0;
      const searchCount = res.resumedSearchRuns ?? res.requeuedSearch ?? res.requeuedSearchRuns ?? 0;
      setResumeNotice(
        res.message ??
          `Resumed batch ${batchId.slice(0, 8)}: re-queued ${llmCount} LLM and ${searchCount} search runs.`,
      );
      void qc.invalidateQueries({ queryKey: ['runs', orgId] });
    },
    onError: (err) => {
      setResumeNotice(err instanceof ApiError ? err.message : 'Failed to resume batch');
    },
  });

  const togglePrompt = (id: string) =>
    setSelectedPromptIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const toggleModel = (id: string) =>
    setSelectedModelIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Benchmark Runs</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Multi-repetition LLM executions (uncached) and independent web searches execute and fail independently. Measured via provider API; not consumer AI apps.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowLauncher((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-md bg-[#7C3AED] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#6D28D9]"
        >
          <Play className="h-3.5 w-3.5" />
          <span>{showLauncher ? 'Close Run Launcher' : 'New Benchmark Run'}</span>
        </button>
      </div>

      {resumeNotice && (
        <div role="status" className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {resumeNotice}
        </div>
      )}

      {showLauncher && (
        <div className="rounded-xl border border-[#343446] bg-[#121216] p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] pb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Launch Benchmark Batch</h2>
              <p className="text-[11px] text-[#717182]">
                Default 3 repetitions per prompt (configurable 1–5) for statistically valid prompt-level averaging and bootstrap CIs.
              </p>
            </div>
            <span className="font-mono text-xs text-[#A1A1B0] tabular-nums">
              {selectedPromptIds.length} prompts × {selectedModelIds.length} models × {repetitions} reps ={' '}
              {selectedPromptIds.length * selectedModelIds.length * repetitions} LLM calls
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Models */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#D4D4DE]">Select Models</div>
              <div className="max-h-44 space-y-1.5 overflow-y-auto rounded-lg border border-[#262633] bg-[#09090C] p-2.5">
                {(modelsData?.models ?? []).map((m) => (
                  <label
                    key={m.id}
                    className="flex cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-xs hover:bg-[#18181F]"
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={selectedModelIds.includes(m.id)}
                        onChange={() => toggleModel(m.id)}
                        className="accent-[#7C3AED]"
                      />
                      <span className="font-medium text-[#F5F5F7]">{m.displayName || m.modelIdentifier}</span>
                    </span>
                    <span className="font-mono text-[10px] text-[#717182]">
                      {m.provider ?? 'api'} · {m.modelIdentifier}
                    </span>
                  </label>
                ))}
              </div>
            </div>

            {/* Prompts */}
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#D4D4DE]">
                  Select Prompts ({selectedPromptIds.length} selected)
                </span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedPromptIds((promptsData?.prompts ?? []).map((p) => p.id))}
                    className="text-[11px] text-[#A855F7] hover:underline"
                  >
                    Select all
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedPromptIds([])}
                    className="text-[11px] text-[#717182] hover:text-[#F5F5F7]"
                  >
                    Clear
                  </button>
                </div>
              </div>
              <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-[#262633] bg-[#09090C] p-2.5">
                {(promptsData?.prompts ?? []).map((p) => (
                  <label
                    key={p.id}
                    className="flex cursor-pointer items-start gap-2 rounded px-2 py-1 text-xs hover:bg-[#18181F]"
                  >
                    <input
                      type="checkbox"
                      checked={selectedPromptIds.includes(p.id)}
                      onChange={() => togglePrompt(p.id)}
                      className="mt-0.5 accent-[#7C3AED]"
                    />
                    <span className="line-clamp-1 text-[#D4D4DE]">{p.text}</span>
                  </label>
                ))}
                {(promptsData?.prompts ?? []).length === 0 && (
                  <p className="py-4 text-center text-xs text-[#717182]">No prompts found in workspace.</p>
                )}
              </div>
            </div>
          </div>

          {/* Repetitions & Options */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[#262633] pt-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-[#D4D4DE]">
                <span>Repetitions (1–5)</span>
                <select
                  aria-label="Repetitions per prompt"
                  value={repetitions}
                  onChange={(e) => setRepetitions(Number(e.target.value))}
                  className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1 font-mono text-xs text-[#F5F5F7]"
                >
                  {[1, 2, 3, 4, 5].map((r) => (
                    <option key={r} value={r}>
                      {r} {r === 3 ? '(recommended default)' : ''}
                    </option>
                  ))}
                </select>
              </label>

              <label className="inline-flex items-center gap-2 text-[#D4D4DE]">
                <input
                  type="checkbox"
                  checked={includeSearch}
                  onChange={(e) => setIncludeSearch(e.target.checked)}
                  className="accent-[#7C3AED]"
                />
                <span>Include Independent Web Search</span>
              </label>

              <label className="inline-flex items-center gap-2 text-[#D4D4DE]">
                <input
                  type="checkbox"
                  checked={useGrounding}
                  onChange={(e) => setUseGrounding(e.target.checked)}
                  className="accent-[#7C3AED]"
                />
                <span>Request Search Grounding (if model supports it)</span>
              </label>
            </div>

            <button
              type="button"
              disabled={launchRun.isPending || selectedPromptIds.length === 0}
              onClick={() => launchRun.mutate()}
              className="rounded-md bg-[#7C3AED] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
            >
              {launchRun.isPending ? 'Launching…' : 'Start Benchmark Batch'}
            </button>
          </div>

          {launchError && (
            <div role="alert" className="rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FB7185]">
              {launchError}
            </div>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-[#262633] text-xs">
            <thead className="bg-[#18181F] text-left text-[11px] font-medium uppercase tracking-wider text-[#717182]">
              <tr>
                <th className="px-4 py-3">Run ID</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">LLM Runs (ok / fail / budget / unavail)</th>
                <th className="px-4 py-3">Web Search (ok / fail / cache)</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262633]">
              {(data?.batches ?? []).map((b) => {
                const c = b.counts ?? {};
                const canResume = b.status === 'PARTIAL' || b.status === 'FAILED';
                return (
                  <tr key={b.id} className="transition-colors hover:bg-[#18181F]">
                    <td className="px-4 py-3">
                      <Link
                        to={`/app/${orgId}/runs/${b.id}`}
                        className="font-mono text-xs text-[#A855F7] hover:text-[#C4B5FD] hover:underline"
                      >
                        {b.id.slice(0, 8)}…
                      </Link>
                    </td>
                    <td className="px-4 py-3">
                      <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${statusClass(b.status)}`}>
                        {b.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[#D4D4DE]">
                      <span className="text-emerald-300">{c.llmSucceeded ?? 0}</span>/{c.llmTotal ?? 0} ok
                      {(c.llmFailed ?? 0) > 0 && (
                        <span className="text-[#FB7185]"> · {c.llmFailed} fail</span>
                      )}
                      {(c.llmSkippedBudget ?? 0) > 0 && (
                        <span className="text-amber-300"> · {c.llmSkippedBudget} budget</span>
                      )}
                      {(c.llmSkippedUnavailable ?? 0) > 0 && (
                        <span className="text-amber-300"> · {c.llmSkippedUnavailable} unavail</span>
                      )}
                    </td>
                    <td className="px-4 py-3 font-mono tabular-nums text-[#D4D4DE]">
                      <span className="text-sky-300">{c.searchSucceeded ?? 0}</span>/{c.searchTotal ?? 0} ok
                      {(c.searchFailed ?? 0) > 0 && (
                        <span className="text-[#FB7185]"> · {c.searchFailed} fail</span>
                      )}
                      {(c.searchSkippedBudget ?? 0) > 0 && (
                        <span className="text-amber-300"> · {c.searchSkippedBudget} budget</span>
                      )}
                      {(c.searchCacheHits ?? 0) > 0 && (
                        <span className="text-[#717182]"> · {c.searchCacheHits} cached</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-[#717182] tabular-nums">
                      {new Date(b.createdAt).toLocaleString()}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {canResume && (
                          <button
                            type="button"
                            disabled={resumeBatch.isPending}
                            onClick={() => resumeBatch.mutate(b.id)}
                            className="inline-flex items-center gap-1 rounded border border-amber-500/35 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/20 disabled:opacity-50"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Resume Failed Runs</span>
                          </button>
                        )}
                        <Link
                          to={`/app/${orgId}/runs/${b.id}`}
                          className="rounded border border-[#343446] bg-[#18181F] px-2.5 py-1 text-[11px] font-medium text-[#D4D4DE] hover:bg-[#20202A]"
                        >
                          Details →
                        </Link>
                      </div>
                    </td>
                  </tr>
                );
              })}
              {(data?.batches ?? []).length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-10 text-center text-xs text-[#717182]">
                    No benchmark runs yet. Click &ldquo;New Benchmark Run&rdquo; to launch a multi-repetition batch.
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

export function RunDetailPage() {
  const { orgId, batchId } = useParams<{ orgId: string; batchId: string }>();
  const qc = useQueryClient();
  const [resumeStatus, setResumeStatus] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ['run-detail', orgId, batchId],
    queryFn: () =>
      apiFetch<{
        batch: RunBatch & {
          providerRuns: Array<{
            id: string;
            status: string;
            providerKey?: string;
            repetitionIndex?: number;
            errorKind: string | null;
            errorMessage?: string | null;
            prompt: { id: string; text: string };
            llmModel: { displayName: string; modelIdentifier: string; provider?: string };
            aiResponse: {
              id: string;
              analysisStatus: string;
              latencyMs: number;
              requestedModel?: string;
              servedModel?: string;
              modelRouting?: string;
              provider?: string;
            } | null;
          }>;
          searchRuns: Array<{
            id: string;
            status: string;
            providerKey?: string;
            repetitionIndex?: number;
            cacheHit: boolean;
            errorKind: string | null;
            prompt: { id: string; text: string };
            _count: { results: number };
          }>;
        };
      }>(`/orgs/${orgId}/runs/${batchId}`),
    refetchInterval: (q) => {
      const s = q.state.data?.batch.status;
      return s === 'QUEUED' || s === 'RUNNING' ? 3000 : false;
    },
    enabled: Boolean(orgId && batchId),
  });

  const resumeMut = useMutation({
    mutationFn: () => resumeRunBatch(orgId!, batchId!),
    onSuccess: (res) => {
      const llmCount = res.resumedLlmRuns ?? res.requeuedLlm ?? res.requeuedProviderRuns ?? 0;
      const searchCount = res.resumedSearchRuns ?? res.requeuedSearch ?? res.requeuedSearchRuns ?? 0;
      setResumeStatus(
        res.message ?? `Re-queued ${llmCount} LLM runs and ${searchCount} search runs without duplicating succeeded runs.`,
      );
      void qc.invalidateQueries({ queryKey: ['run-detail', orgId, batchId] });
      void qc.invalidateQueries({ queryKey: ['runs', orgId] });
    },
    onError: (err) => {
      setResumeStatus(err instanceof ApiError ? err.message : 'Failed to resume batch');
    },
  });

  const batch = data?.batch;
  if (!batch) return <div className="py-10 text-xs text-[#717182]">Loading run details…</div>;

  const c = batch.counts ?? {};
  const canResume = batch.status === 'PARTIAL' || batch.status === 'FAILED';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">
              Run Batch <span className="font-mono text-[#A1A1B0]">{batch.id.slice(0, 8)}</span>
            </h1>
            <span className={`rounded border px-2 py-0.5 text-[11px] font-medium ${statusClass(batch.status)}`}>
              {batch.status}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#717182]">
            Created {new Date(batch.createdAt).toLocaleString()} · Measured via provider API; not consumer AI apps.
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {canResume && (
            <button
              type="button"
              disabled={resumeMut.isPending}
              onClick={() => resumeMut.mutate()}
              className="inline-flex items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{resumeMut.isPending ? 'Resuming…' : 'Resume Failed Runs'}</span>
            </button>
          )}
          <Link to={`/app/${orgId}/runs`} className="text-xs font-medium text-[#A855F7] hover:text-[#C4B5FD]">
            ← All runs
          </Link>
        </div>
      </div>

      {resumeStatus && (
        <div role="status" className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-300">
          {resumeStatus}
        </div>
      )}

      {/* Detailed Execution Counts Summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[#717182]">LLM Succeeded</div>
          <div className="mt-1 font-mono text-lg font-semibold text-emerald-300 tabular-nums">
            {c.llmSucceeded ?? 0} / {c.llmTotal ?? batch.providerRuns.length}
          </div>
        </div>
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[#717182]">LLM Failed</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#FB7185] tabular-nums">
            {c.llmFailed ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[#717182]">Skipped (Budget)</div>
          <div className="mt-1 font-mono text-lg font-semibold text-amber-300 tabular-nums">
            {(c.llmSkippedBudget ?? 0) + (c.searchSkippedBudget ?? 0)}
          </div>
        </div>
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[#717182]">Skipped (Unavail)</div>
          <div className="mt-1 font-mono text-lg font-semibold text-amber-300 tabular-nums">
            {c.llmSkippedUnavailable ?? 0}
          </div>
        </div>
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[#717182]">Search Succeeded</div>
          <div className="mt-1 font-mono text-lg font-semibold text-sky-300 tabular-nums">
            {c.searchSucceeded ?? 0} / {c.searchTotal ?? batch.searchRuns.length}
          </div>
        </div>
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[#717182]">Search Cache Hits</div>
          <div className="mt-1 font-mono text-lg font-semibold text-[#A1A1B0] tabular-nums">
            {c.searchCacheHits ?? batch.searchRuns.filter((s) => s.cacheHit).length}
          </div>
        </div>
      </div>

      {/* LLM Provider Runs */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">LLM Benchmark Observations</h2>
          <EvidenceBadge type="LLM_BENCHMARK" />
        </div>
        <div className="space-y-2">
          {batch.providerRuns.map((pr) => (
            <div
              key={pr.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#262633] bg-[#18181F] p-3 text-xs"
            >
              <div className="min-w-0 flex-1">
                <div className="font-medium text-[#F5F5F7]">{pr.prompt.text}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#717182]">
                  <span>
                    {pr.providerKey ?? pr.llmModel.provider ?? 'api'} · {pr.llmModel.modelIdentifier}
                    {typeof pr.repetitionIndex === 'number' ? ` · rep #${pr.repetitionIndex + 1}` : ''}
                  </span>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] ${statusClass(pr.status)}`}>
                    {pr.status}
                  </span>
                  {pr.errorKind && <span className="text-[#FB7185]">({pr.errorKind})</span>}
                  {pr.aiResponse?.modelRouting && (
                    <ModelRoutingBadge
                      routing={pr.aiResponse.modelRouting}
                      requestedModel={pr.aiResponse.requestedModel ?? pr.llmModel.modelIdentifier}
                      servedModel={pr.aiResponse.servedModel}
                    />
                  )}
                </div>
              </div>
              {pr.aiResponse ? (
                <Link
                  to={`/app/${orgId}/responses/${pr.aiResponse.id}`}
                  className="shrink-0 rounded-md border border-[#8B5CF6]/35 bg-[#7C3AED]/15 px-3 py-1.5 text-xs font-semibold text-[#C4B5FD] hover:bg-[#7C3AED]/25"
                >
                  Inspect Response →
                </Link>
              ) : (
                <span className="text-xs text-[#717182]">No response</span>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Independent Web Searches */}
      <div className="rounded-xl border border-sky-500/20 bg-[#121216] p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">Independent Web Searches</h2>
          <EvidenceBadge type="WEB_SEARCH" />
        </div>
        <div className="space-y-2">
          {batch.searchRuns.map((sr) => (
            <div
              key={sr.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#262633] bg-[#18181F] p-3 text-xs"
            >
              <div>
                <div className="font-medium text-[#F5F5F7]">{sr.prompt.text}</div>
                <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#717182]">
                  <span>{sr.providerKey ?? 'searxng'}</span>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] ${statusClass(sr.status)}`}>
                    {sr.status}
                  </span>
                  <span>{sr._count.results} results</span>
                  {sr.cacheHit && <span className="text-emerald-300">cache hit (0 credits)</span>}
                  {sr.errorKind && <span className="text-[#FB7185]">{sr.errorKind}</span>}
                </div>
              </div>
            </div>
          ))}
          {batch.searchRuns.length === 0 && (
            <p className="text-xs text-[#717182]">No web searches were included in this batch.</p>
          )}
        </div>
      </div>
    </div>
  );
}

export function ResponseDetailPage() {
  const { orgId, responseId } = useParams<{ orgId: string; responseId: string }>();
  const { data } = useQuery({
    queryKey: ['response', orgId, responseId],
    queryFn: () =>
      apiFetch<{
        response: {
          id: string;
          provider?: string;
          requestedModel?: string;
          servedModel: string;
          modelRouting?: string;
          textPlain: string;
          latencyMs: number;
          prompt: { text: string };
          features: { answerFormat: string } | null;
          mentions: Array<{
            id: string;
            matchedText: string;
            matchType: string;
            confidence: number;
            brand: { name: string; kind: string };
            predictions: Array<{ aspect: string; label: string; confidence: number }>;
          }>;
        };
        sources: {
          providerCitations: { items: Array<{ id: string; url: string; domain: string }> };
          searchGrounding?: { items: Array<{ id: string; url: string; domain: string; title?: string | null }> };
          searchGroundingCitations?: { items: Array<{ id: string; url: string; domain: string; title?: string | null }> };
          modelStatedUrls: { items: Array<{ id: string; url: string; domain: string }> };
          webSearchEvidence: {
            items: Array<{
              id: string;
              rank: number;
              ownership: string;
              snippet: string;
              webSource: { urlNormalized: string; domain: string; title: string; sourceCategory: string };
            }>;
          };
        };
      }>(`/orgs/${orgId}/responses/${responseId}`),
    enabled: Boolean(orgId && responseId),
  });

  if (!data) return <div className="py-10 text-xs text-[#717182]">Loading response…</div>;

  const groundingItems =
    data.sources.searchGrounding?.items ?? data.sources.searchGroundingCitations?.items ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-lg font-semibold text-[#F5F5F7]">{data.response.prompt.text}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#717182]">
            <span>Provider: {data.response.provider ?? 'api'}</span>
            <span>·</span>
            <span>
              Requested: {data.response.requestedModel ?? data.response.servedModel} → Served: {data.response.servedModel}
            </span>
            <span>·</span>
            <span>Format: {data.response.features?.answerFormat ?? '—'}</span>
            <span>·</span>
            <span>{data.response.latencyMs} ms</span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <EvidenceBadge type="LLM_BENCHMARK" model={data.response.servedModel} />
          {data.response.modelRouting && (
            <ModelRoutingBadge
              routing={data.response.modelRouting}
              requestedModel={data.response.requestedModel}
              servedModel={data.response.servedModel}
            />
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#717182]">
              Normalized Answer (Measured via provider API; not consumer AI apps)
            </h2>
            <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-[#D4D4DE]">
              {data.response.textPlain}
            </pre>
          </div>

          <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
            <h2 className="mb-3 text-sm font-semibold text-[#F5F5F7]">
              Extracted Brand &amp; Competitor Mentions ({data.response.mentions.length})
            </h2>
            <div className="space-y-2">
              {data.response.mentions.map((m) => (
                <div key={m.id} className="rounded-lg border border-[#262633] bg-[#18181F] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#F5F5F7]">
                      {m.brand.name} ({m.brand.kind}) — matched &ldquo;{m.matchedText}&rdquo;
                    </span>
                    <span className="font-mono text-[11px] text-[#717182]">
                      {m.matchType} · conf {m.confidence.toFixed(2)}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {m.predictions.map((p, idx) => (
                      <span
                        key={idx}
                        className="rounded border border-[#343446] bg-[#121216] px-2 py-0.5 font-medium text-[#D4D4DE]"
                      >
                        {p.aspect}: {p.label} ({Math.round(p.confidence * 100)}%)
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Strictly separated source sections */}
        <div className="space-y-4">
          <div className="rounded-xl border border-teal-500/25 bg-[#121216] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase text-[#D4D4DE]">Search Grounding</h3>
              <EvidenceBadge type="SEARCH_GROUNDING" />
            </div>
            {groundingItems.length === 0 ? (
              <p className="text-xs text-[#717182]">No search-grounding chunks returned.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {groundingItems.map((c) => (
                  <li key={c.id} className="truncate font-mono text-teal-300">
                    {c.url}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-emerald-500/25 bg-[#121216] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase text-[#D4D4DE]">Provider Citations</h3>
              <EvidenceBadge type="PROVIDER_CITATION" />
            </div>
            {data.sources.providerCitations.items.length === 0 ? (
              <p className="text-xs text-[#717182]">No citations returned by this model.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {data.sources.providerCitations.items.map((c) => (
                  <li key={c.id} className="truncate font-mono text-emerald-300">
                    {c.url}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-amber-500/25 bg-[#121216] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase text-[#D4D4DE]">Model-Stated URLs</h3>
              <EvidenceBadge type="MODEL_STATED_URL" />
            </div>
            {data.sources.modelStatedUrls.items.length === 0 ? (
              <p className="text-xs text-[#717182]">No URLs written inside answer text.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {data.sources.modelStatedUrls.items.map((c) => (
                  <li key={c.id} className="break-all font-mono text-amber-300">
                    {c.url} <span className="font-sans text-[10px] text-amber-400/80">(unverified)</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-sky-500/25 bg-[#121216] p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase text-[#D4D4DE]">Independent Web Search</h3>
              <EvidenceBadge type="WEB_SEARCH" />
            </div>
            {data.sources.webSearchEvidence.items.length === 0 ? (
              <p className="text-xs text-[#717182]">No independent web search results for this run.</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {data.sources.webSearchEvidence.items.map((r) => (
                  <li key={r.id} className="rounded-lg border border-[#262633] bg-[#18181F] p-2">
                    <div className="font-medium text-[#F5F5F7]">
                      #{r.rank} {r.webSource.domain} ({r.ownership})
                    </div>
                    <div className="text-[#A1A1B0]">{r.webSource.title}</div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
