import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { BookmarkPlus, ChevronLeft, ChevronRight, Play, Radar, Search } from 'lucide-react';
import { apiFetch, ApiError } from '../lib/api';

interface PromptItem {
  id: string;
  text: string;
  intent: string | null;
  country: string;
  businessRelevance: number;
  createdAt?: string;
  _count: { aiResponses: number; searchRuns: number };
}

interface LlmModel {
  id: string;
  modelIdentifier: string;
  displayName: string;
}

const PAGE_SIZE = 20;

export function PromptsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const navigate = useNavigate();
  const qc = useQueryClient();

  const [question, setQuestion] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [intentFilter, setIntentFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [includeSearch, setIncludeSearch] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: promptsData, isLoading } = useQuery({
    queryKey: ['prompts', orgId],
    queryFn: () => apiFetch<{ prompts: PromptItem[] }>(`/orgs/${orgId}/prompts`),
    enabled: Boolean(orgId),
  });

  const { data: modelsData } = useQuery({
    queryKey: ['models', orgId],
    queryFn: () => apiFetch<{ models: LlmModel[] }>(`/orgs/${orgId}/models`),
    enabled: Boolean(orgId),
  });

  const savePrompt = useMutation({
    mutationFn: () =>
      apiFetch<{ prompt: PromptItem }>(`/orgs/${orgId}/prompts`, {
        method: 'POST',
        body: JSON.stringify({ text: question.trim(), businessRelevance: 4, country: 'IN', language: 'en' }),
      }),
    onSuccess: (res) => {
      setQuestion('');
      setError(null);
      setStatusMessage(
        `Saved prompt (auto-classified intent: ${res.prompt.intent ?? 'INFORMATIONAL'}).`,
      );
      void qc.invalidateQueries({ queryKey: ['prompts', orgId] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to save prompt'),
  });

  const triggerBatchRun = useMutation({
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
    onSuccess: (res) => navigate(`/app/${orgId}/runs/${res.batch.id}`),
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to launch batch run'),
  });

  const prompts = promptsData?.prompts ?? [];
  const availableIntents = useMemo(() => {
    const set = new Set<string>();
    for (const p of prompts) {
      if (p.intent) set.add(p.intent);
    }
    return ['ALL', ...Array.from(set).sort()];
  }, [prompts]);

  const filtered = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return prompts.filter((p) => {
      if (intentFilter !== 'ALL' && p.intent !== intentFilter) return false;
      if (q && !p.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [prompts, searchTerm, intentFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const togglePrompt = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Research Prompts</h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Ask natural buyer questions, save them with automatic ML intent classification, or launch an immediate Live Check.
          </p>
        </div>
        <div className="flex items-center gap-2 font-mono text-xs tabular-nums text-[#A1A1B0]">
          <span>{prompts.length} saved prompts</span>
        </div>
      </div>

      {/* Conversational Natural-Language Composer */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
        <label htmlFor="prompt-composer" className="block text-xs font-medium text-[#D4D4DE]">
          What would your customers ask an AI assistant?
        </label>
        <textarea
          id="prompt-composer"
          name="promptText"
          rows={3}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Example: Which Indian payment gateway has the lowest failure rate for international SaaS cards and UPI subscriptions?"
          className="mt-2 w-full resize-none rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-sm text-[#F5F5F7] placeholder:text-[#717182]"
        />
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-[#717182]">
            Intent is automatically categorized on save using the GEOlytics ML classifier.
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={savePrompt.isPending || question.trim().length < 5}
              onClick={() => savePrompt.mutate()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#343446] bg-[#18181F] px-3.5 py-2 text-xs font-medium text-[#F5F5F7] transition-colors hover:bg-[#20202A] disabled:opacity-40"
            >
              <BookmarkPlus className="h-3.5 w-3.5" />
              <span>{savePrompt.isPending ? 'Saving…' : 'Save Prompt'}</span>
            </button>
            <button
              type="button"
              disabled={question.trim().length < 5}
              onClick={() => navigate(`/app/${orgId}/live-check?q=${encodeURIComponent(question.trim())}`)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#7C3AED] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#6D28D9] disabled:opacity-40"
            >
              <Radar className="h-3.5 w-3.5" />
              <span>Run Live Check</span>
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3.5 py-2.5 text-xs text-[#FB7185]">
          {error}
        </div>
      )}
      {statusMessage && (
        <div role="status" className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-300">
          {statusMessage}
        </div>
      )}

      {/* Filter & Batch Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#717182]" />
            <input
              id="prompts-search"
              name="promptsSearch"
              type="search"
              aria-label="Filter saved prompts"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setPage(1);
              }}
              placeholder="Search saved prompts…"
              className="w-full rounded-md border border-[#262633] bg-[#121216] py-1.5 pl-8 pr-3 text-xs text-[#F5F5F7]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {availableIntents.map((intent) => (
              <button
                key={intent}
                type="button"
                onClick={() => {
                  setIntentFilter(intent);
                  setPage(1);
                }}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  intentFilter === intent
                    ? 'border-[#8B5CF6]/40 bg-[#7C3AED]/15 text-[#C4B5FD]'
                    : 'border-[#262633] bg-[#121216] text-[#A1A1B0] hover:bg-[#18181F]'
                }`}
              >
                {intent === 'ALL' ? 'All intents' : intent.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
        </div>

        {selectedIds.length > 0 && (
          <div className="flex items-center gap-3 rounded-lg border border-[#8B5CF6]/35 bg-[#18181F] px-3 py-1.5">
            <label className="inline-flex items-center gap-1.5 text-xs text-[#D4D4DE]">
              <input
                type="checkbox"
                checked={includeSearch}
                onChange={(e) => setIncludeSearch(e.target.checked)}
                className="accent-[#7C3AED]"
              />
              <span>+ Tavily</span>
            </label>
            <button
              type="button"
              disabled={triggerBatchRun.isPending}
              onClick={() => triggerBatchRun.mutate()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#7C3AED] px-3 py-1 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              <span>Run Batch ({selectedIds.length})</span>
            </button>
          </div>
        )}
      </div>

      {/* Research Cards List */}
      {isLoading ? (
        <div className="py-10 text-xs text-[#717182]">Loading research prompts…</div>
      ) : (
        <div className="space-y-2.5">
          {pageItems.map((p) => {
            const checked = selectedIds.includes(p.id);
            return (
              <article
                key={p.id}
                className={`flex flex-wrap items-start justify-between gap-4 rounded-xl border p-4 transition-colors ${
                  checked
                    ? 'border-[#8B5CF6]/50 bg-[#18181F]'
                    : 'border-[#262633] bg-[#121216] hover:border-[#343446]'
                }`}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <input
                    type="checkbox"
                    aria-label={`Select prompt: ${p.text}`}
                    checked={checked}
                    onChange={() => togglePrompt(p.id)}
                    className="mt-1 h-4 w-4 shrink-0 rounded accent-[#7C3AED]"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium leading-snug text-[#F5F5F7]">{p.text}</p>
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-[#717182]">
                      <span className="rounded border border-[#262633] bg-[#18181F] px-2 py-0.5 font-medium text-[#A1A1B0]">
                        {(p.intent ?? 'UNCATEGORIZED').replace(/_/g, ' ')}
                      </span>
                      <span className="font-mono tabular-nums">{p.country}</span>
                      <span>·</span>
                      <span className="font-mono tabular-nums text-[#A1A1B0]">
                        {p._count.aiResponses} LLM · {p._count.searchRuns} Web
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    navigate(
                      `/app/${orgId}/live-check?promptId=${encodeURIComponent(p.id)}&q=${encodeURIComponent(p.text)}`,
                    )
                  }
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#F5F5F7] transition-colors hover:border-[#8B5CF6]/50 hover:bg-[#20202A]"
                >
                  <Radar className="h-3.5 w-3.5 text-[#8B5CF6]" />
                  <span>Live Check</span>
                </button>
              </article>
            );
          })}

          {pageItems.length === 0 && (
            <div className="rounded-xl border border-[#262633] bg-[#121216] p-8 text-center text-xs text-[#717182]">
              No prompts match the current filter. Ask a question above to add one.
            </div>
          )}
        </div>
      )}

      {/* Pagination */}
      {filtered.length > PAGE_SIZE && (
        <div className="flex items-center justify-between border-t border-[#262633] pt-4 text-xs text-[#A1A1B0]">
          <span className="font-mono tabular-nums">
            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} of{' '}
            {filtered.length}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-md border border-[#262633] bg-[#121216] px-2.5 py-1.5 hover:bg-[#18181F] disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Previous</span>
            </button>
            <span className="font-mono tabular-nums">
              {safePage} / {totalPages}
            </span>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-md border border-[#262633] bg-[#121216] px-2.5 py-1.5 hover:bg-[#18181F] disabled:opacity-40"
            >
              <span>Next</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
