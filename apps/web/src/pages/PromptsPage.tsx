import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { apiFetch, ApiError } from '../lib/api';

interface PromptItem {
  id: string;
  text: string;
  intent: string | null;
  country: string;
  businessRelevance: number;
  _count: { aiResponses: number; searchRuns: number };
}

interface LlmModel {
  id: string;
  modelIdentifier: string;
  displayName: string;
}

export function PromptsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [text, setText] = useState('');
  const [businessRelevance, setBusinessRelevance] = useState(4);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [includeSearch, setIncludeSearch] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const { data: promptsData } = useQuery({
    queryKey: ['prompts', orgId],
    queryFn: () => apiFetch<{ prompts: PromptItem[] }>(`/orgs/${orgId}/prompts`),
    enabled: Boolean(orgId),
  });

  const { data: modelsData } = useQuery({
    queryKey: ['models', orgId],
    queryFn: () => apiFetch<{ models: LlmModel[] }>(`/orgs/${orgId}/models`),
    enabled: Boolean(orgId),
  });

  const createPrompt = useMutation({
    mutationFn: () =>
      apiFetch(`/orgs/${orgId}/prompts`, {
        method: 'POST',
        body: JSON.stringify({ text, businessRelevance }),
      }),
    onSuccess: () => {
      setText('');
      setError(null);
      void qc.invalidateQueries({ queryKey: ['prompts', orgId] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to create prompt'),
  });

  const triggerRun = useMutation({
    mutationFn: () => {
      const modelIds = (modelsData?.models ?? []).slice(0, 1).map((m) => m.id);
      return apiFetch<{ batch: { id: string } }>(`/orgs/${orgId}/runs`, {
        method: 'POST',
        body: JSON.stringify({
          promptIds: selectedIds,
          modelIds,
          repetitions: 1,
          includeSearch,
        }),
      });
    },
    onSuccess: (res) => {
      navigate(`/app/${orgId}/runs/${res.batch.id}`);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to start run'),
  });

  const togglePrompt = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Benchmark Prompts</h1>
          <p className="text-sm text-slate-500">
            1 available free OpenRouter model is sufficient; prompt count is monitored coverage, not search volume.
          </p>
        </div>
        {selectedIds.length > 0 && (
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={includeSearch}
                onChange={(e) => setIncludeSearch(e.target.checked)}
              />
              Include Tavily web search
            </label>
            <button
              type="button"
              disabled={triggerRun.isPending || (modelsData?.models.length ?? 0) === 0}
              onClick={() => triggerRun.mutate()}
              className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Run Benchmark ({selectedIds.length} prompts · {selectedIds.length} LLM req)
            </button>
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          createPrompt.mutate();
        }}
        className="flex flex-wrap gap-3 rounded-xl border border-slate-200 bg-white p-4"
      >
        <input
          required
          minLength={5}
          placeholder="Enter a buyer prompt (e.g. What are the best cloud project management tools for remote teams?)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className="flex-1 min-w-[260px] rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
        <select
          value={businessRelevance}
          onChange={(e) => setBusinessRelevance(Number(e.target.value))}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        >
          {[1, 2, 3, 4, 5].map((r) => (
            <option key={r} value={r}>
              Relevance {r}/5
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={createPrompt.isPending}
          className="rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
        >
          Add Prompt
        </button>
      </form>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Select</th>
              <th className="px-4 py-3">Prompt</th>
              <th className="px-4 py-3">Intent</th>
              <th className="px-4 py-3">Relevance</th>
              <th className="px-4 py-3">Monitored Runs</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(promptsData?.prompts ?? []).map((p) => (
              <tr key={p.id} className="hover:bg-slate-50">
                <td className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(p.id)}
                    onChange={() => togglePrompt(p.id)}
                  />
                </td>
                <td className="px-4 py-3 font-medium text-slate-900">{p.text}</td>
                <td className="px-4 py-3 text-xs text-slate-600">{p.intent ?? '—'}</td>
                <td className="px-4 py-3 text-xs">{p.businessRelevance}/5</td>
                <td className="px-4 py-3 text-xs text-slate-600">
                  {p._count.aiResponses} LLM · {p._count.searchRuns} Web
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
