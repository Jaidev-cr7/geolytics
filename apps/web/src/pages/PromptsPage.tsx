import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router-dom';
import { BookmarkPlus, ChevronLeft, ChevronRight, Play, Radar, Search } from 'lucide-react';
import { GlassPanel, LoadingSkeleton, PageHeader } from '../components/ui/Glass';
import { apiFetch, ApiError } from '../lib/api';

interface PromptItem {
  id: string;
  text: string;
  intent: string | null;
  country: string;
  businessRelevance: number;
  targetBrandId?: string | null;
  targetBrand?: { id: string; name: string; kind: string; industry: string } | null;
  createdAt?: string;
  _count: { aiResponses: number; searchRuns: number };
}

interface BrandSummary {
  id: string;
  name: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  industry?: string;
  targetCountries?: string[];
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
  const [targetBrandId, setTargetBrandId] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [intentFilter, setIntentFilter] = useState<string>('ALL');
  const [brandFilter, setBrandFilter] = useState<string>('ALL');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [includeSearch, setIncludeSearch] = useState(true);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const { data: brandsData } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () => apiFetch<{ brands: BrandSummary[] }>(`/orgs/${orgId}/brands`),
    enabled: Boolean(orgId),
  });

  const brands = brandsData?.brands ?? [];
  const primaryBrand = brands.find((b) => b.kind === 'PRIMARY') ?? null;
  const defaultCountry = primaryBrand?.targetCountries?.[0] ?? 'US';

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
        body: JSON.stringify({
          text: question.trim(),
          targetBrandId: targetBrandId || null,
          businessRelevance: 4,
          country: defaultCountry,
          language: 'en',
        }),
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
          repetitions: 3,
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
      if (brandFilter !== 'ALL' && (p.targetBrandId ?? '') !== brandFilter) return false;
      if (q && !p.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [prompts, searchTerm, intentFilter, brandFilter]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const togglePrompt = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Monitoring Library"
        title="Research Prompts"
        subtitle="Track natural buyer questions, save them with automatic ML intent classification, or launch repeated benchmark batches and live checks."
        actions={
          <span className="glass-subtle rounded-full px-3.5 py-1.5 font-mono text-xs tabular-nums text-[#E5DCEB]">
            {prompts.length} monitored prompts
          </span>
        }
      />

      {/* Elevated Natural-Language Composer */}
      <GlassPanel variant="elevated" className="p-5 sm:p-6">
        <label htmlFor="prompt-composer" className="block text-xs font-semibold uppercase tracking-[0.09em] text-[#E5DCEB]">
          What would your customers ask an AI assistant?
        </label>
        <textarea
          id="prompt-composer"
          name="promptText"
          rows={3}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={
            primaryBrand
              ? `Example: How does ${primaryBrand.name} compare with alternatives in ${primaryBrand.industry || 'its category'} for reliability and pricing?`
              : 'Example: Which platforms in your category offer the strongest reliability, support, and transparent pricing?'
          }
          className="glass-input mt-2.5 w-full resize-none rounded-2xl px-4 py-3 text-sm text-[#F5F1F7] placeholder:text-[#81778B]"
        />
        <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            {brands.length > 0 && (
              <select
                aria-label="Associate prompt with brand"
                value={targetBrandId}
                onChange={(e) => setTargetBrandId(e.target.value)}
                className="glass-input rounded-xl px-3 py-1.5 text-xs text-[#F5F1F7]"
              >
                <option value="">All workspace brands (general)</option>
                {brands.map((b) => (
                  <option key={b.id} value={b.id}>
                    Brand focus: {b.name}
                  </option>
                ))}
              </select>
            )}
            <span className="text-[11px] text-[#81778B]">
              Intent is automatically categorized on save using the GEOlytics ML classifier.
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              disabled={savePrompt.isPending || question.trim().length < 5}
              onClick={() => savePrompt.mutate()}
              className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-40"
            >
              <BookmarkPlus className="h-3.5 w-3.5" />
              <span>{savePrompt.isPending ? 'Saving…' : 'Save Prompt'}</span>
            </button>
            <button
              type="button"
              disabled={question.trim().length < 5}
              onClick={() => navigate(`/app/${orgId}/live-check?q=${encodeURIComponent(question.trim())}`)}
              className="btn-lime inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs disabled:opacity-40"
            >
              <Radar className="h-3.5 w-3.5" />
              <span>Run Live Check</span>
            </button>
          </div>
        </div>
      </GlassPanel>

      {error && (
        <div role="alert" className="rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-4 py-3 text-xs text-[#FF8FA0]">
          {error}
        </div>
      )}
      {statusMessage && (
        <div role="status" className="rounded-xl border border-[#C8F560]/35 bg-[#C8F560]/12 px-4 py-3 text-xs text-[#D9FA84]">
          {statusMessage}
        </div>
      )}

      {/* Search, Intent Filter Pills & Batch Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-2.5">
          <div className="relative min-w-[220px] max-w-sm flex-1">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#81778B]" />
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
              className="glass-input w-full rounded-xl py-2 pl-9 pr-3 text-xs text-[#F5F1F7]"
            />
          </div>

          {brands.length > 0 && (
            <select
              aria-label="Filter prompts by brand"
              value={brandFilter}
              onChange={(e) => {
                setBrandFilter(e.target.value);
                setPage(1);
              }}
              className="glass-input rounded-xl px-3 py-2 text-xs text-[#F5F1F7]"
            >
              <option value="ALL">All brands</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          )}

          <div className="flex flex-wrap items-center gap-1.5">
            {availableIntents.map((intent) => (
              <button
                key={intent}
                type="button"
                onClick={() => {
                  setIntentFilter(intent);
                  setPage(1);
                }}
                className={`rounded-full border px-3 py-1 text-[11px] font-medium transition-all ${
                  intentFilter === intent
                    ? 'border-[#DFFF4F]/45 bg-[#DFFF4F]/14 text-[#DFFF4F]'
                    : 'border-[rgba(230,210,245,0.13)] bg-[#1B1422]/65 text-[#B0A7B8] hover:border-[rgba(230,210,245,0.24)] hover:text-[#F5F1F7]'
                }`}
              >
                {intent === 'ALL' ? 'All intents' : intent.replace(/_/g, ' ')}
              </button>
            ))}
          </div>
        </div>

        {selectedIds.length > 0 && (
          <GlassPanel variant="elevated" className="flex items-center gap-3 border-[#DFFF4F]/30 px-3.5 py-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#E5DCEB]">
              <input
                type="checkbox"
                checked={includeSearch}
                onChange={(e) => setIncludeSearch(e.target.checked)}
                className="accent-[#DFFF4F]"
              />
              <span>+ Web Search</span>
            </label>
            <button
              type="button"
              disabled={triggerBatchRun.isPending}
              onClick={() => triggerBatchRun.mutate()}
              className="btn-lime inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              <span>Run Batch ({selectedIds.length})</span>
            </button>
          </GlassPanel>
        )}
      </div>

      {/* Research Question Cards */}
      {isLoading ? (
        <LoadingSkeleton rows={3} />
      ) : (
        <div className="space-y-3">
          {pageItems.map((p) => {
            const checked = selectedIds.includes(p.id);
            return (
              <article
                key={p.id}
                className={`glass-interactive flex flex-wrap items-start justify-between gap-4 rounded-2xl border p-4 sm:p-5 ${
                  checked
                    ? 'glass-elevated border-[#DFFF4F]/45'
                    : 'glass-panel border-[rgba(230,210,245,0.12)]'
                }`}
              >
                <div className="flex min-w-0 flex-1 items-start gap-3.5">
                  <input
                    type="checkbox"
                    aria-label={`Select prompt: ${p.text}`}
                    checked={checked}
                    onChange={() => togglePrompt(p.id)}
                    className="mt-1 h-4 w-4 shrink-0 cursor-pointer rounded accent-[#DFFF4F]"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium leading-relaxed text-[#F5F1F7]">{p.text}</p>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 text-[11px] text-[#81778B]">
                      <span className="rounded-full border border-[#A3339B]/35 bg-[#51245F]/35 px-2.5 py-0.5 font-medium text-[#E0B3FF]">
                        {(p.intent ?? 'UNCATEGORIZED').replace(/_/g, ' ')}
                      </span>
                      {p.targetBrand && (
                        <span className="rounded-full border border-[#DFFF4F]/30 bg-[#DFFF4F]/10 px-2.5 py-0.5 font-medium text-[#DFFF4F]">
                          {p.targetBrand.name}
                        </span>
                      )}
                      <span className="rounded-full border border-[rgba(230,210,245,0.12)] bg-[#140E1C]/70 px-2 py-0.5 font-mono tabular-nums text-[#B0A7B8]">
                        {p.country}
                      </span>
                      <span className="font-mono tabular-nums text-[#B0A7B8]">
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
                  className="btn-glass inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-medium hover:border-[#DFFF4F]/45 hover:text-[#DFFF4F]"
                >
                  <Radar className="h-3.5 w-3.5 text-[#DFFF4F]" />
                  <span>Live Check</span>
                </button>
              </article>
            );
          })}

          {pageItems.length === 0 && (
            <GlassPanel className="p-10 text-center text-xs text-[#81778B]">
              No prompts match the current filter. Ask a question above to add one.
            </GlassPanel>
          )}
        </div>
      )}

      {/* Pagination */}
      {filtered.length > PAGE_SIZE && (
        <div className="flex items-center justify-between border-t border-[rgba(230,210,245,0.11)] pt-4 text-xs text-[#B0A7B8]">
          <span className="font-mono tabular-nums">
            Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)} of{' '}
            {filtered.length}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="btn-glass inline-flex items-center gap-1 rounded-xl px-3 py-1.5 disabled:opacity-40"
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
              className="btn-glass inline-flex items-center gap-1 rounded-xl px-3 py-1.5 disabled:opacity-40"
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
