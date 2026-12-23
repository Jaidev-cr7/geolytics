import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  ExternalLink,
  Globe,
  Info,
  Loader2,
  Radar,
  Search,
  Sparkles,
} from 'lucide-react';
import { EvidenceBadge, ModelRoutingBadge, SampleSize } from '../components/EvidenceBadge';
import { GlassPanel, PageHeader, SENTIMENT_PILL_CLASS, SentimentScopeNotice } from '../components/ui/Glass';
import { apiFetch, ApiError } from '../lib/api';

interface BrandSummary {
  id: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  name: string;
  industry?: string;
  targetCountries?: string[];
  monitoringActive?: boolean;
}

interface LlmModel {
  id: string;
  provider?: string;
  modelIdentifier: string;
  displayName: string;
}

interface BatchDetail {
  batch: {
    id: string;
    status: 'QUEUED' | 'RUNNING' | 'COMPLETED' | 'PARTIAL' | 'FAILED';
    createdAt: string;
    completedAt: string | null;
    providerRuns: Array<{
      id: string;
      status: string;
      providerKey?: string;
      errorMessage: string | null;
      prompt: { id: string; text: string };
      llmModel: { id: string; provider?: string; modelIdentifier: string; displayName: string };
      aiResponse: {
        id: string;
        analysisStatus: string;
        latencyMs: number;
        requestedModel?: string;
        servedModel?: string;
        modelRouting?: string;
      } | null;
    }>;
    searchRuns: Array<{
      id: string;
      status: string;
      errorMessage: string | null;
      prompt: { id: string; text: string };
      _count: { results: number };
    }>;
  };
}

interface ResponseSummary {
  id: string;
  provider?: string;
  requestedModel?: string;
  servedModel: string;
  modelRouting?: string;
  createdAt: string;
  latencyMs: number;
  prompt: { id: string; text: string };
  mentions: Array<{
    id: string;
    brand: { id: string; name: string; kind: string };
    predictions: Array<{ label: string; aspect: string; confidence: number }>;
  }>;
}

interface ResponseDetail {
  response: {
    id: string;
    provider?: string;
    requestedModel?: string;
    servedModel: string;
    modelRouting?: string;
    textPlain: string;
    textRaw: string;
    latencyMs: number;
    createdAt: string;
    prompt: { id: string; text: string; intent: string | null };
    features: { answerFormat: string; mentionedBrandIds: string[] } | null;
    mentions: Array<{
      id: string;
      matchedText: string;
      sentenceText: string;
      brand: { id: string; name: string; kind: 'PRIMARY' | 'COMPETITOR' };
      predictions: Array<{
        id: string;
        label: string;
        aspect: string;
        confidence: number;
        modelVersion: { name: string; version: string; kind: string };
      }>;
    }>;
  };
  sources: {
    providerCitations: { items: Array<{ id: string; url: string; domain: string; title: string | null }> };
    searchGrounding?: { items: Array<{ id: string; url: string; domain: string; title?: string | null }> };
    searchGroundingCitations?: { items: Array<{ id: string; url: string; domain: string; title?: string | null }> };
    modelStatedUrls: { items: Array<{ id: string; url: string; domain: string }> };
    webSearchEvidence: {
      searchRunId: string | null;
      status: string | null;
      items: Array<{
        id: string;
        rank: number;
        ownership: string;
        snippet: string;
        webSource: { url: string; title: string; domain: string; sourceCategory: string };
      }>;
    };
  };
}

const GENERAL_STARTER_QUESTIONS = [
  'Which cloud observability platforms offer the best pricing transparency and developer experience?',
  'Compare leading enterprise CRM platforms on reliability, integrations, and customer support.',
  'What are the most common customer complaints and strengths for modern project management tools?',
];

function buildStarterQuestions(brands: BrandSummary[]): string[] {
  const primary = brands.find((b) => b.kind === 'PRIMARY');
  const competitors = brands.filter((b) => b.kind === 'COMPETITOR').slice(0, 3);
  if (!primary) return GENERAL_STARTER_QUESTIONS;

  const industryLabel = primary.industry?.trim() || 'this category';
  const compNames = competitors.map((c) => c.name);
  const compareList = [primary.name, ...compNames].join(', ');

  return [
    compNames.length > 0
      ? `Compare ${compareList} on product quality, pricing transparency, and customer support.`
      : `How does ${primary.name} compare against leading alternatives in ${industryLabel}?`,
    `What are the biggest strengths and common criticisms of ${primary.name} according to buyers?`,
    `Which brands are most recommended in ${industryLabel} for reliability and ease of use?`,
  ];
}

type PipelineStage = 'QUEUED' | 'COLLECTING' | 'ANALYSING' | 'COMPLETED' | 'FAILED';

function derivePipelineStage(detail?: BatchDetail['batch']): PipelineStage {
  if (!detail) return 'QUEUED';
  if (detail.status === 'FAILED') return 'FAILED';

  const pr = detail.providerRuns[0];
  const sr = detail.searchRuns[0];
  const resp = pr?.aiResponse;

  if (detail.status === 'COMPLETED' || detail.status === 'PARTIAL') {
    if (resp && resp.analysisStatus !== 'COMPLETED' && resp.analysisStatus !== 'SUCCEEDED' && resp.analysisStatus !== 'FAILED') {
      return 'ANALYSING';
    }
    return 'COMPLETED';
  }
  if (resp && (resp.analysisStatus === 'PENDING' || resp.analysisStatus === 'RUNNING')) {
    return 'ANALYSING';
  }
  if (
    detail.status === 'RUNNING' ||
    pr?.status === 'RUNNING' ||
    sr?.status === 'RUNNING' ||
    pr?.status === 'SUCCEEDED' ||
    sr?.status === 'SUCCEEDED'
  ) {
    return 'COLLECTING';
  }
  return 'QUEUED';
}

export function LiveCheckPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const qc = useQueryClient();

  const initialQ = searchParams.get('q') ?? '';
  const initialPromptId = searchParams.get('promptId');
  const initialResponseId = searchParams.get('responseId');

  const [question, setQuestion] = useState(initialQ);
  const [linkedPromptId, setLinkedPromptId] = useState<string | null>(initialPromptId);
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [targetBrandId, setTargetBrandId] = useState<string>('');
  const [includeLlm, setIncludeLlm] = useState(true);
  const [includeSearch, setIncludeSearch] = useState(true);
  const [country, setCountry] = useState('US');
  const [countryInitialized, setCountryInitialized] = useState(false);
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [selectedResponseId, setSelectedResponseId] = useState<string | null>(initialResponseId);
  const [evidenceTab, setEvidenceTab] = useState<'web' | 'grounding' | 'provider' | 'stated'>('web');
  const [error, setError] = useState<string | null>(null);

  const { data: brandsData } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () => apiFetch<{ brands: BrandSummary[] }>(`/orgs/${orgId}/brands`),
    enabled: Boolean(orgId),
  });

  const brands = brandsData?.brands ?? [];
  const primaryBrand = brands.find((b) => b.kind === 'PRIMARY') ?? null;
  const starterQuestions = useMemo(() => buildStarterQuestions(brands), [brands]);

  useEffect(() => {
    if (!countryInitialized && primaryBrand?.targetCountries?.[0]) {
      setCountry(primaryBrand.targetCountries[0]);
      setCountryInitialized(true);
    }
  }, [countryInitialized, primaryBrand]);

  const { data: modelsData } = useQuery({
    queryKey: ['models', orgId],
    queryFn: () => apiFetch<{ models: LlmModel[] }>(`/orgs/${orgId}/models`),
    enabled: Boolean(orgId),
  });

  useEffect(() => {
    if (!selectedModelId && modelsData?.models?.[0]?.id) {
      setSelectedModelId(modelsData.models[0].id);
    }
  }, [modelsData, selectedModelId]);

  const { data: recentResponses } = useQuery({
    queryKey: ['recent-responses', orgId],
    queryFn: () => apiFetch<{ responses: ResponseSummary[] }>(`/orgs/${orgId}/responses`),
    enabled: Boolean(orgId),
  });

  const { data: batchData } = useQuery({
    queryKey: ['live-check-batch', orgId, activeBatchId],
    queryFn: () => apiFetch<BatchDetail>(`/orgs/${orgId}/runs/${activeBatchId}`),
    enabled: Boolean(orgId && activeBatchId),
    refetchInterval: (query) => {
      const b = query.state.data?.batch;
      if (!b) return 2500;
      const stage = derivePipelineStage(b);
      return stage === 'COMPLETED' || stage === 'FAILED' ? false : 2500;
    },
  });

  const liveStage = activeBatchId ? derivePipelineStage(batchData?.batch) : null;
  const batchResponseId = batchData?.batch.providerRuns.find((p) => p.aiResponse?.id)?.aiResponse?.id ?? null;

  useEffect(() => {
    if (batchResponseId && batchResponseId !== selectedResponseId) {
      setSelectedResponseId(batchResponseId);
      void qc.invalidateQueries({ queryKey: ['recent-responses', orgId] });
      void qc.invalidateQueries({ queryKey: ['overview', orgId] });
    }
  }, [batchResponseId, selectedResponseId, qc, orgId]);

  const { data: responseDetail, isLoading: loadingDetail } = useQuery({
    queryKey: ['live-check-response', orgId, selectedResponseId],
    queryFn: () => apiFetch<ResponseDetail>(`/orgs/${orgId}/responses/${selectedResponseId}`),
    enabled: Boolean(orgId && selectedResponseId),
    refetchInterval: () => {
      if (!activeBatchId) return false;
      const st = liveStage;
      return st === 'ANALYSING' || st === 'COLLECTING' ? 2500 : false;
    },
  });

  const runLiveCheck = useMutation({
    mutationFn: async () => {
      const trimmed = question.trim();
      if (trimmed.length < 5) {
        throw new Error('Please enter a research question of at least 5 characters.');
      }
      if (!includeLlm && !includeSearch) {
        throw new Error('Select at least one benchmark source (LLM or Web Search).');
      }
      const modelIds = includeLlm && selectedModelId ? [selectedModelId] : [];
      if (includeLlm && modelIds.length === 0) {
        throw new Error('No enabled LLM model is available.');
      }

      let promptId = linkedPromptId;
      if (!promptId || trimmed !== initialQ.trim()) {
        const created = await apiFetch<{ prompt: { id: string } }>(`/orgs/${orgId}/prompts`, {
          method: 'POST',
          body: JSON.stringify({
            text: trimmed,
            targetBrandId: targetBrandId || null,
            country,
            language: 'en',
            businessRelevance: 4,
          }),
        });
        promptId = created.prompt.id;
      }

      const runRes = await apiFetch<{ batch: { id: string } }>(`/orgs/${orgId}/runs`, {
        method: 'POST',
        body: JSON.stringify({
          promptIds: [promptId],
          modelIds,
          repetitions: 1,
          includeSearch,
        }),
      });
      return runRes.batch.id;
    },
    onSuccess: (batchId) => {
      setError(null);
      setActiveBatchId(batchId);
      setSelectedResponseId(null);
      void qc.invalidateQueries({ queryKey: ['prompts', orgId] });
      void qc.invalidateQueries({ queryKey: ['runs', orgId] });
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'Failed to start Live Check');
    },
  });

  const brandSummary = useMemo(() => {
    const mentions = responseDetail?.response.mentions ?? [];
    const byBrand = new Map<
      string,
      { name: string; kind: string; count: number; labels: Record<string, number>; aspects: Set<string> }
    >();
    for (const m of mentions) {
      const entry = byBrand.get(m.brand.id) ?? {
        name: m.brand.name,
        kind: m.brand.kind,
        count: 0,
        labels: {},
        aspects: new Set<string>(),
      };
      entry.count += 1;
      const pred = m.predictions[0];
      if (pred) {
        entry.labels[pred.label] = (entry.labels[pred.label] ?? 0) + 1;
        entry.aspects.add(pred.aspect);
      }
      byBrand.set(m.brand.id, entry);
    }
    return Array.from(byBrand.values()).sort((a, b) => b.count - a.count);
  }, [responseDetail]);

  const groundingItems =
    responseDetail?.sources.searchGrounding?.items ??
    responseDetail?.sources.searchGroundingCitations?.items ??
    [];

  const stages: Array<{ key: PipelineStage; label: string }> = [
    { key: 'QUEUED', label: 'Queued' },
    { key: 'COLLECTING', label: 'Collecting' },
    { key: 'ANALYSING', label: 'Analysing' },
    { key: 'COMPLETED', label: 'Completed' },
  ];
  const stageIdx = liveStage ? stages.findIndex((s) => s.key === liveStage) : -1;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Signature Research Workbench"
        title="Live Brand Check"
        badges={
          <span className="rounded-full border border-amber-400/35 bg-amber-400/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-200">
            Single-sample observation (n=1)
          </span>
        }
        subtitle="Execute an immediate single-sample observation through your configured LLM provider API (Google Gemini Flash-Lite or legacy OpenRouter), independent SearXNG web search, and entity-aware aspect sentiment scoring. Measured via provider API; not consumer AI apps."
        actions={
          <>
            <EvidenceBadge type="LLM_BENCHMARK" />
            <EvidenceBadge type="WEB_SEARCH" />
          </>
        }
      />

      {/* Single-Sample Observation Notice */}
      <div className="glass-subtle flex flex-wrap items-center justify-between gap-3 rounded-2xl border-amber-400/25 px-4 py-3 text-xs text-amber-200">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <span className="font-semibold">Single-sample observation — not a statistical trend:</span>{' '}
            LLM outputs vary across runs. Use Live Check for qualitative inspection; use{' '}
            <Link to={`/app/${orgId}/runs`} className="font-semibold text-[#DFFF4F] underline">
              Benchmark Runs
            </Link>{' '}
            with 3–5 repetitions across multiple prompts for confidence intervals and period comparisons.
          </div>
        </div>
      </div>

      {/* Elevated Hero Natural-Language Query Workbench */}
      <GlassPanel variant="elevated" className="relative overflow-hidden p-5 sm:p-6">
        <div
          className="pointer-events-none absolute -right-12 -top-12 h-44 w-44 rounded-full bg-[#A3339B]/20 blur-3xl"
          aria-hidden="true"
        />
        <form
          onSubmit={(e) => {
            e.preventDefault();
            runLiveCheck.mutate();
          }}
          className="relative space-y-4"
        >
          <div className="flex items-center justify-between">
            <label htmlFor="live-check-question" className="text-xs font-semibold uppercase tracking-[0.09em] text-[#E5DCEB]">
              Ask a real buyer or research question
            </label>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-[#81778B]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#DFFF4F]" />
              Ready for live execution
            </span>
          </div>

          <textarea
            id="live-check-question"
            name="question"
            rows={3}
            required
            minLength={5}
            value={question}
            onChange={(e) => {
              setQuestion(e.target.value);
              if (linkedPromptId && e.target.value !== initialQ) setLinkedPromptId(null);
            }}
            placeholder={
              primaryBrand
                ? `e.g. How does ${primaryBrand.name} compare with alternatives on reliability, pricing, and customer support?`
                : 'e.g. Compare leading platforms in your industry on reliability, pricing transparency, and customer experience.'
            }
            className="glass-input w-full resize-none rounded-2xl px-4 py-3 text-sm text-[#F5F1F7] placeholder:text-[#81778B]"
          />

          {/* Starter chips */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-medium text-[#81778B]">Examples:</span>
            {starterQuestions.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => {
                  setQuestion(q);
                  setLinkedPromptId(null);
                }}
                className="btn-glass max-w-xs truncate rounded-full px-3 py-1 text-[11px] text-[#B0A7B8] hover:text-[#F5F1F7]"
                title={q}
              >
                {q}
              </button>
            ))}
          </div>

          {/* Controls + Lime CTA */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[rgba(230,210,245,0.12)] pt-4">
            <div className="flex flex-wrap items-center gap-4 text-xs text-[#E5DCEB]">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={includeLlm}
                  onChange={(e) => setIncludeLlm(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#DFFF4F]"
                />
                <span>LLM Benchmark (1 rep)</span>
              </label>

              {includeLlm && (
                <select
                  aria-label="LLM benchmark model"
                  value={selectedModelId}
                  onChange={(e) => setSelectedModelId(e.target.value)}
                  className="glass-input rounded-xl px-3 py-1.5 font-mono text-xs text-[#F5F1F7]"
                >
                  {(modelsData?.models ?? []).map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.provider ? `[${m.provider}] ` : ''}
                      {m.displayName || m.modelIdentifier}
                    </option>
                  ))}
                </select>
              )}

              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={includeSearch}
                  onChange={(e) => setIncludeSearch(e.target.checked)}
                  className="h-3.5 w-3.5 rounded accent-[#DFFF4F]"
                />
                <span>Independent Web Search</span>
              </label>

              {brands.length > 0 && (
                <div className="inline-flex items-center gap-1.5">
                  <label htmlFor="live-check-brand" className="text-[#81778B]">
                    Focus brand
                  </label>
                  <select
                    id="live-check-brand"
                    value={targetBrandId}
                    onChange={(e) => setTargetBrandId(e.target.value)}
                    className="glass-input rounded-xl px-2.5 py-1.5 text-xs text-[#F5F1F7]"
                  >
                    <option value="">All tracked brands</option>
                    {brands.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.kind === 'PRIMARY' ? 'Primary' : 'Competitor'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="inline-flex items-center gap-1.5">
                <label htmlFor="live-check-country" className="text-[#81778B]">
                  Region
                </label>
                <select
                  id="live-check-country"
                  value={country}
                  onChange={(e) => setCountry(e.target.value)}
                  className="glass-input rounded-xl px-2.5 py-1.5 text-xs text-[#F5F1F7]"
                >
                  <option value="US">United States (US)</option>
                  <option value="GB">United Kingdom (GB)</option>
                  <option value="IN">India (IN)</option>
                  <option value="DE">Germany (DE)</option>
                  <option value="CA">Canada (CA)</option>
                  <option value="AU">Australia (AU)</option>
                  <option value="SG">Singapore (SG)</option>
                </select>
              </div>
            </div>

            <button
              type="submit"
              disabled={runLiveCheck.isPending}
              className="btn-lime inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs disabled:opacity-50"
            >
              {runLiveCheck.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Radar className="h-3.5 w-3.5" />
              )}
              <span>{runLiveCheck.isPending ? 'Dispatching…' : 'Run Single-Sample Check'}</span>
            </button>
          </div>

          {error && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2.5 text-xs text-[#FF8FA0]"
            >
              <AlertCircle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </form>
      </GlassPanel>

      {/* Genuine BullMQ Pipeline Progress Tracker */}
      {activeBatchId && (
        <GlassPanel className="p-4 sm:p-5">
          <div role="status">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F5F1F7]">
                {liveStage === 'COMPLETED' ? (
                  <CheckCircle2 className="h-4 w-4 text-[#DFFF4F]" />
                ) : liveStage === 'FAILED' ? (
                  <AlertCircle className="h-4 w-4 text-[#FF8FA0]" />
                ) : (
                  <Loader2 className="h-4 w-4 animate-spin text-[#DFFF4F]" />
                )}
                <span>
                  Run <span className="font-mono text-[#B0A7B8]">{activeBatchId.slice(0, 8)}</span> ·{' '}
                  {liveStage === 'FAILED' ? 'Failed' : liveStage ?? 'Queued'}
                </span>
              </div>
              <Link
                to={`/app/${orgId}/runs/${activeBatchId}`}
                className="inline-flex items-center gap-1 text-xs font-semibold text-[#DFFF4F] hover:underline"
              >
                <span>Inspect Run Batch</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </Link>
            </div>

            <ol className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {stages.map((s, idx) => {
                const reached = liveStage !== 'FAILED' && stageIdx >= idx;
                const current = liveStage === s.key && s.key !== 'COMPLETED';
                return (
                  <li
                    key={s.key}
                    className={`flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs font-medium transition-all ${
                      current
                        ? 'border-[#DFFF4F]/45 bg-[#DFFF4F]/10 text-[#F5F1F7]'
                        : reached
                          ? 'border-[#C8F560]/30 bg-[#31203A]/55 text-[#F5F1F7]'
                          : 'border-[rgba(230,210,245,0.09)] bg-[#100D16]/65 text-[#81778B]'
                    }`}
                  >
                    {current ? (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#DFFF4F]" />
                    ) : reached ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#DFFF4F]" />
                    ) : (
                      <Clock className="h-3.5 w-3.5 shrink-0 text-[#665973]" />
                    )}
                    <span>{s.label}</span>
                  </li>
                );
              })}
            </ol>

            {batchData?.batch.providerRuns.some((pr) => pr.errorMessage) && (
              <div className="mt-3 rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2 text-xs text-[#FF8FA0]">
                Provider note: {batchData.batch.providerRuns.find((pr) => pr.errorMessage)?.errorMessage}
              </div>
            )}
          </div>
        </GlassPanel>
      )}

      {/* Completed Response Inspection */}
      {selectedResponseId && (
        <div className="space-y-4">
          {loadingDetail && (
            <GlassPanel className="p-6 text-xs text-[#B0A7B8]">
              Loading response telemetry, entity mentions, and separated evidence…
            </GlassPanel>
          )}

          {responseDetail && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left: LLM Answer + Evidence Tabs */}
              <div className="space-y-4 lg:col-span-7">
                <GlassPanel variant="elevated" className="p-5 sm:p-6">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[rgba(230,210,245,0.12)] pb-4">
                    <div className="min-w-0">
                      <div className="text-[10px] font-semibold uppercase tracking-[0.11em] text-[#DFFF4F]">
                        Controlled AI Benchmark Answer
                      </div>
                      <h2 className="mt-1 font-display text-base font-semibold leading-snug text-[#F5F1F7]">
                        {responseDetail.response.prompt.text}
                      </h2>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <EvidenceBadge type="LLM_BENCHMARK" model={responseDetail.response.servedModel} />
                      {responseDetail.response.modelRouting && (
                        <ModelRoutingBadge
                          routing={responseDetail.response.modelRouting}
                          requestedModel={responseDetail.response.requestedModel}
                          servedModel={responseDetail.response.servedModel}
                        />
                      )}
                      <span className="rounded-full border border-[rgba(230,210,245,0.16)] bg-[#140E1C]/80 px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-[#B0A7B8]">
                        {responseDetail.response.latencyMs} ms
                      </span>
                    </div>
                  </div>

                  {(responseDetail.response.provider || responseDetail.response.requestedModel) && (
                    <div className="mt-2.5 font-mono text-[11px] text-[#81778B]">
                      Provider: {responseDetail.response.provider ?? '—'} · Requested:{' '}
                      {responseDetail.response.requestedModel ?? responseDetail.response.servedModel} → Served:{' '}
                      {responseDetail.response.servedModel}
                    </div>
                  )}

                  <div className="mt-4 max-h-[440px] overflow-y-auto whitespace-pre-wrap rounded-xl border border-[rgba(230,210,245,0.08)] bg-[#100D16]/60 p-4 text-sm leading-relaxed text-[#E5DCEB]">
                    {responseDetail.response.textPlain || responseDetail.response.textRaw}
                  </div>
                </GlassPanel>

                {/* Separated Evidence Tabs */}
                <GlassPanel className="p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(230,210,245,0.11)] pb-3.5">
                    <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Evidence sources">
                      {(
                        [
                          ['web', `Web Search (${responseDetail.sources.webSearchEvidence.items.length})`, Globe],
                          ['grounding', `Search Grounding (${groundingItems.length})`, Sparkles],
                          ['provider', `Provider Citations (${responseDetail.sources.providerCitations.items.length})`, Sparkles],
                          ['stated', `Model-Stated URLs (${responseDetail.sources.modelStatedUrls.items.length})`, Search],
                        ] as const
                      ).map(([key, label, Icon]) => (
                        <button
                          key={key}
                          type="button"
                          role="tab"
                          aria-selected={evidenceTab === key}
                          onClick={() => setEvidenceTab(key)}
                          className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition-all ${
                            evidenceTab === key
                              ? 'border border-[#DFFF4F]/35 bg-[#DFFF4F]/14 text-[#DFFF4F]'
                              : 'border border-transparent text-[#B0A7B8] hover:bg-[#31203A]/50 hover:text-[#F5F1F7]'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="mt-4 space-y-2.5">
                    {evidenceTab === 'web' && (
                      <>
                        {responseDetail.sources.webSearchEvidence.items.map((item) => (
                          <div
                            key={item.id}
                            className="glass-subtle rounded-xl p-3.5 text-xs transition-colors hover:border-[rgba(230,210,245,0.2)]"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <a
                                href={item.webSource.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1.5 font-semibold text-[#F5F1F7] hover:text-[#DFFF4F]"
                              >
                                <span>
                                  #{item.rank} · {item.webSource.title || item.webSource.domain}
                                </span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                              <span className="shrink-0 rounded-full border border-[rgba(230,210,245,0.16)] bg-[#24142C]/70 px-2 py-0.5 text-[10px] font-medium text-[#B0A7B8]">
                                {item.ownership}
                              </span>
                            </div>
                            <p className="mt-1.5 line-clamp-2 text-[11px] leading-relaxed text-[#B0A7B8]">
                              {item.snippet}
                            </p>
                          </div>
                        ))}
                        {responseDetail.sources.webSearchEvidence.items.length === 0 && (
                          <p className="py-5 text-center text-xs text-[#81778B]">
                            No independent web search results recorded for this run.
                          </p>
                        )}
                      </>
                    )}

                    {evidenceTab === 'grounding' && (
                      <>
                        {groundingItems.map((c) => (
                          <a
                            key={c.id}
                            href={c.url}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center justify-between rounded-xl border border-teal-400/25 bg-teal-400/10 px-3.5 py-2.5 text-xs text-teal-200 hover:border-teal-300/45"
                          >
                            <span className="truncate">{c.title || c.url}</span>
                            <span className="ml-2 shrink-0 font-mono text-[11px] text-teal-300">{c.domain}</span>
                          </a>
                        ))}
                        {groundingItems.length === 0 && (
                          <p className="py-5 text-center text-xs text-[#81778B]">
                            No search-grounding chunks were returned for this model call.
                          </p>
                        )}
                      </>
                    )}

                    {evidenceTab === 'provider' && (
                      <>
                        {responseDetail.sources.providerCitations.items.map((c) => (
                          <a
                            key={c.id}
                            href={c.url}
                            target="_blank"
                            rel="noreferrer"
                            className="glass-subtle flex items-center justify-between rounded-xl px-3.5 py-2.5 text-xs text-[#E5DCEB] hover:border-[#DFFF4F]/35"
                          >
                            <span className="truncate">{c.title || c.url}</span>
                            <span className="ml-2 shrink-0 font-mono text-[11px] text-[#81778B]">{c.domain}</span>
                          </a>
                        ))}
                        {responseDetail.sources.providerCitations.items.length === 0 && (
                          <p className="py-5 text-center text-xs text-[#81778B]">
                            Provider returned no native citation objects for this model call.
                          </p>
                        )}
                      </>
                    )}

                    {evidenceTab === 'stated' && (
                      <>
                        {responseDetail.sources.modelStatedUrls.items.map((c) => (
                          <div
                            key={c.id}
                            className="flex items-center justify-between rounded-xl border border-amber-400/25 bg-amber-400/10 px-3.5 py-2.5 text-xs text-amber-200"
                          >
                            <span className="truncate font-mono">{c.url}</span>
                            <span className="ml-2 shrink-0 text-[10px] font-semibold uppercase">Unverified</span>
                          </div>
                        ))}
                        {responseDetail.sources.modelStatedUrls.items.length === 0 && (
                          <p className="py-5 text-center text-xs text-[#81778B]">
                            No raw URLs written inside the LLM answer.
                          </p>
                        )}
                      </>
                    )}
                  </div>
                </GlassPanel>
              </div>

              {/* Right: Detected Brands + Entity-Specific Sentiment */}
              <div className="space-y-4 lg:col-span-5">
                <GlassPanel className="p-5">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-semibold text-[#F5F1F7]">Brands Detected</h3>
                    <SampleSize n={responseDetail.response.mentions.length} min={1} unit="mentions" />
                  </div>

                  <SentimentScopeNotice
                    model={responseDetail.response.mentions[0]?.predictions[0]?.modelVersion ?? null}
                    industry={primaryBrand?.industry}
                    className="mt-3"
                  />

                  <div className="mt-3.5 space-y-2.5">
                    {brandSummary.map((b) => (
                      <div key={b.name} className="glass-subtle rounded-xl p-3.5">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-[#F5F1F7]">{b.name}</span>
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                                b.kind === 'PRIMARY'
                                  ? 'border-[#DFFF4F]/35 bg-[#DFFF4F]/12 text-[#DFFF4F]'
                                  : 'border-[rgba(230,210,245,0.16)] bg-[#24142C]/70 text-[#B0A7B8]'
                              }`}
                            >
                              {b.kind}
                            </span>
                          </div>
                          <span className="font-mono text-xs font-semibold tabular-nums text-[#E0B3FF]">
                            {b.count}×
                          </span>
                        </div>
                        <div className="mt-2.5 flex flex-wrap gap-1.5">
                          {Object.entries(b.labels).map(([label, cnt]) => (
                            <span
                              key={label}
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                SENTIMENT_PILL_CLASS[label] ?? SENTIMENT_PILL_CLASS.NEUTRAL
                              }`}
                            >
                              {label} ({cnt})
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                    {brandSummary.length === 0 && (
                      <p className="py-5 text-center text-xs text-[#81778B]">
                        No tracked brands were mentioned in this answer.
                      </p>
                    )}
                  </div>
                </GlassPanel>

                <GlassPanel className="p-5">
                  <h3 className="font-display text-sm font-semibold text-[#F5F1F7]">
                    Entity-Specific Mentions &amp; Sentiment
                  </h3>
                  <div className="mt-3.5 max-h-[400px] space-y-2.5 overflow-y-auto pr-1">
                    {responseDetail.response.mentions.map((m) => {
                      const pred = m.predictions[0];
                      return (
                        <div key={m.id} className="glass-subtle rounded-xl p-3.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-semibold text-[#F5F1F7]">{m.brand.name}</span>
                            {pred && (
                              <div className="flex items-center gap-1.5">
                                <span className="rounded-full border border-[rgba(230,210,245,0.16)] bg-[#24142C]/70 px-2 py-0.5 text-[10px] text-[#B0A7B8]">
                                  {pred.aspect}
                                </span>
                                <span
                                  className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                                    SENTIMENT_PILL_CLASS[pred.label] ?? SENTIMENT_PILL_CLASS.NEUTRAL
                                  }`}
                                >
                                  {pred.label} · {Math.round(pred.confidence * 100)}%
                                </span>
                              </div>
                            )}
                          </div>
                          <p className="mt-2 text-[11px] leading-relaxed text-[#B0A7B8]">
                            &ldquo;{m.sentenceText}&rdquo;
                          </p>
                          {pred?.modelVersion && (
                            <div className="mt-2 font-mono text-[10px] text-[#81778B]">
                              Scored by {pred.modelVersion.name} ({pred.modelVersion.version})
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </GlassPanel>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recent Observations Grid */}
      <GlassPanel className="p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-base font-semibold text-[#F5F1F7]">
              Recent Recorded Observations
            </h2>
            <p className="mt-0.5 text-xs text-[#81778B]">
              Select any persisted benchmark response to inspect mentions, sentiment, and evidence immediately.
            </p>
          </div>
          <Link to={`/app/${orgId}/runs`} className="text-xs font-semibold text-[#DFFF4F] hover:underline">
            All Run Batches →
          </Link>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
          {(recentResponses?.responses ?? []).slice(0, 6).map((r) => {
            const active = selectedResponseId === r.id;
            return (
              <button
                key={r.id}
                type="button"
                onClick={() => {
                  setSelectedResponseId(r.id);
                  setActiveBatchId(null);
                  setSearchParams({ responseId: r.id });
                }}
                className={`glass-interactive flex flex-col items-start rounded-2xl border p-4 text-left ${
                  active
                    ? 'border-[#DFFF4F]/50 bg-[#31203A]/65 shadow-[0_0_24px_-10px_rgba(223,255,79,0.28)]'
                    : 'border-[rgba(230,210,245,0.11)] bg-[#140E1C]/65 hover:border-[rgba(230,210,245,0.24)]'
                }`}
              >
                <div className="line-clamp-2 text-xs font-medium leading-relaxed text-[#F5F1F7]">
                  {r.prompt.text}
                </div>
                <div className="mt-2.5 flex w-full flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#81778B]">
                  <span className="truncate text-[#E0B3FF]">{r.servedModel}</span>
                  <span className="tabular-nums">
                    {r.mentions.length} mentions · {new Date(r.createdAt).toLocaleDateString()}
                  </span>
                </div>
              </button>
            );
          })}
          {(recentResponses?.responses ?? []).length === 0 && (
            <div className="col-span-2 py-8 text-center text-xs text-[#81778B]">
              No recorded LLM observations yet. Ask a question above and click Run Single-Sample Check.
            </div>
          )}
        </div>
      </GlassPanel>
    </div>
  );
}
