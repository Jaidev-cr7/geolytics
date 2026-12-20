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
import { apiFetch, ApiError } from '../lib/api';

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

const STARTER_QUESTIONS = [
  'Which payment gateway in India has the most reliable UPI success rates for SaaS startups?',
  'Compare Razorpay, Cashfree, PayU India, and Stripe on merchant onboarding speed and developer APIs.',
  'What are the hidden transaction fees and settlement timelines for Indian payment gateways?',
];

const SENTIMENT_PILL: Record<string, string> = {
  POSITIVE: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300',
  NEGATIVE: 'border-[#F43F5E]/30 bg-[#F43F5E]/10 text-[#FB7185]',
  NEUTRAL: 'border-[#343446] bg-[#18181F] text-[#A1A1B0]',
  MIXED: 'border-amber-500/30 bg-amber-500/10 text-amber-300',
};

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
  const [includeLlm, setIncludeLlm] = useState(true);
  const [includeSearch, setIncludeSearch] = useState(true);
  const [country, setCountry] = useState('IN');
  const [activeBatchId, setActiveBatchId] = useState<string | null>(null);
  const [selectedResponseId, setSelectedResponseId] = useState<string | null>(initialResponseId);
  const [evidenceTab, setEvidenceTab] = useState<'web' | 'grounding' | 'provider' | 'stated'>('web');
  const [error, setError] = useState<string | null>(null);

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
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#262633] pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Radar className="h-5 w-5 text-[#8B5CF6]" strokeWidth={1.75} />
            <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Live Brand Check</h1>
            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300">
              Single-sample observation (n=1)
            </span>
          </div>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Run an immediate single-sample observation through your configured LLM provider API (Google Gemini/Gemma or OpenRouter), Tavily web search, and entity-aware sentiment analysis. Measured via provider API; not consumer AI apps.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <EvidenceBadge type="LLM_BENCHMARK" />
          <EvidenceBadge type="WEB_SEARCH" />
        </div>
      </div>

      {/* Single-Sample Observation Disclaimer */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-4 py-3 text-xs text-amber-200">
        <div className="flex items-start gap-2.5">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
          <div>
            <span className="font-semibold">Single-sample observation — not a statistical trend:</span>{' '}
            LLM outputs are stochastic. Use Live Check for quick qualitative inspection; use{' '}
            <Link to={`/app/${orgId}/runs`} className="underline hover:text-white">
              Benchmark Runs
            </Link>{' '}
            with 3–5 repetitions across 20+ prompts for confidence intervals and period comparisons.
          </div>
        </div>
      </div>

      {/* Composer Card */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          runLiveCheck.mutate();
        }}
        className="rounded-xl border border-[#262633] bg-[#121216] p-5"
      >
        <label htmlFor="live-check-question" className="block text-xs font-medium text-[#D4D4DE]">
          Ask a real buyer or research question
        </label>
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
          placeholder="e.g. Compare Razorpay, Cashfree, PayU India, and Stripe on UPI reliability, settlement speed, and developer APIs."
          className="mt-2 w-full resize-none rounded-lg border border-[#343446] bg-[#18181F] px-3.5 py-2.5 text-sm text-[#F5F5F7] placeholder:text-[#717182]"
        />

        {/* Starter suggestions */}
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] text-[#717182]">Try:</span>
          {STARTER_QUESTIONS.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => {
                setQuestion(q);
                setLinkedPromptId(null);
              }}
              className="max-w-xs truncate rounded-md border border-[#262633] bg-[#18181F] px-2.5 py-1 text-[11px] text-[#A1A1B0] transition-colors hover:border-[#343446] hover:bg-[#20202A] hover:text-[#F5F5F7]"
              title={q}
            >
              {q}
            </button>
          ))}
        </div>

        {/* Research Settings Bar */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-[#262633] pt-4">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[#D4D4DE]">
            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={includeLlm}
                onChange={(e) => setIncludeLlm(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[#7C3AED]"
              />
              <span>LLM Benchmark (1 rep)</span>
            </label>

            {includeLlm && (
              <select
                aria-label="LLM benchmark model"
                value={selectedModelId}
                onChange={(e) => setSelectedModelId(e.target.value)}
                className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 font-mono text-xs text-[#F5F5F7]"
              >
                {(modelsData?.models ?? []).map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.provider ? `[${m.provider}] ` : ''}
                    {m.displayName || m.modelIdentifier}
                  </option>
                ))}
              </select>
            )}

            <label className="inline-flex items-center gap-2">
              <input
                type="checkbox"
                checked={includeSearch}
                onChange={(e) => setIncludeSearch(e.target.checked)}
                className="h-3.5 w-3.5 rounded accent-[#7C3AED]"
              />
              <span>Independent Web Search</span>
            </label>

            <div className="inline-flex items-center gap-1.5">
              <label htmlFor="live-check-country" className="text-[#717182]">
                Region
              </label>
              <select
                id="live-check-country"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                className="rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 text-xs text-[#F5F5F7]"
              >
                <option value="IN">India (IN)</option>
                <option value="US">United States (US)</option>
                <option value="GB">United Kingdom (GB)</option>
                <option value="SG">Singapore (SG)</option>
              </select>
            </div>
          </div>

          <button
            type="submit"
            disabled={runLiveCheck.isPending}
            className="inline-flex items-center gap-2 rounded-md bg-[#7C3AED] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#6D28D9] disabled:opacity-50"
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
            className="mt-3 flex items-center gap-2 rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FB7185]"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </form>

      {/* Genuine Pipeline Progress Tracker */}
      {activeBatchId && (
        <div role="status" className="rounded-xl border border-[#262633] bg-[#121216] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#F5F5F7]">
              {liveStage === 'COMPLETED' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              ) : liveStage === 'FAILED' ? (
                <AlertCircle className="h-4 w-4 text-[#FB7185]" />
              ) : (
                <Loader2 className="h-4 w-4 animate-spin text-[#8B5CF6]" />
              )}
              <span>
                Run <span className="font-mono text-[#A1A1B0]">{activeBatchId.slice(0, 8)}</span> ·{' '}
                {liveStage === 'FAILED' ? 'Failed' : liveStage ?? 'Queued'}
              </span>
            </div>
            <Link
              to={`/app/${orgId}/runs/${activeBatchId}`}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#A855F7] hover:text-[#C4B5FD]"
            >
              <span>Inspect Run Batch</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </Link>
          </div>

          <ol className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {stages.map((s, idx) => {
              const reached = liveStage !== 'FAILED' && stageIdx >= idx;
              const current = liveStage === s.key && s.key !== 'COMPLETED';
              return (
                <li
                  key={s.key}
                  className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium ${
                    reached
                      ? 'border-[#8B5CF6]/40 bg-[#18181F] text-[#F5F5F7]'
                      : 'border-[#262633] bg-[#09090C] text-[#717182]'
                  }`}
                >
                  {current ? (
                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#8B5CF6]" />
                  ) : reached ? (
                    <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                  ) : (
                    <Clock className="h-3.5 w-3.5 shrink-0 text-[#525266]" />
                  )}
                  <span>{s.label}</span>
                </li>
              );
            })}
          </ol>

          {batchData?.batch.providerRuns.some((pr) => pr.errorMessage) && (
            <div className="mt-3 rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FB7185]">
              Provider note: {batchData.batch.providerRuns.find((pr) => pr.errorMessage)?.errorMessage}
            </div>
          )}
        </div>
      )}

      {/* Selected / Completed Response Inspection */}
      {selectedResponseId && (
        <div className="space-y-4">
          {loadingDetail && (
            <div className="rounded-xl border border-[#262633] bg-[#121216] p-6 text-xs text-[#A1A1B0]">
              Loading response telemetry, entity mentions, and evidence…
            </div>
          )}

          {responseDetail && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              {/* Left: LLM Answer + Evidence */}
              <div className="space-y-4 lg:col-span-7">
                <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] pb-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium uppercase tracking-wider text-[#717182]">
                        Single-Sample Benchmark Question
                      </div>
                      <h2 className="mt-0.5 text-sm font-semibold text-[#F5F5F7]">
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
                      <span className="rounded border border-[#262633] bg-[#18181F] px-2 py-0.5 font-mono text-[11px] tabular-nums text-[#A1A1B0]">
                        {responseDetail.response.latencyMs} ms
                      </span>
                    </div>
                  </div>
                  {(responseDetail.response.provider || responseDetail.response.requestedModel) && (
                    <div className="mt-2 font-mono text-[11px] text-[#717182]">
                      Provider: {responseDetail.response.provider ?? '—'} · Requested:{' '}
                      {responseDetail.response.requestedModel ?? responseDetail.response.servedModel} → Served:{' '}
                      {responseDetail.response.servedModel}
                    </div>
                  )}
                  <div className="mt-4 max-h-[420px] overflow-y-auto whitespace-pre-wrap text-sm leading-relaxed text-[#D4D4DE]">
                    {responseDetail.response.textPlain || responseDetail.response.textRaw}
                  </div>
                </div>

                {/* Separated Source Evidence Tabs */}
                <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] pb-3">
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
                          className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
                            evidenceTab === key
                              ? 'bg-[#20202A] text-[#F5F5F7]'
                              : 'text-[#A1A1B0] hover:bg-[#18181F] hover:text-[#F5F5F7]'
                          }`}
                        >
                          <Icon className="h-3.5 w-3.5 shrink-0" />
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="mt-3 space-y-2.5">
                    {evidenceTab === 'web' && (
                      <>
                        {responseDetail.sources.webSearchEvidence.items.map((item) => (
                          <div
                            key={item.id}
                            className="rounded-lg border border-[#262633] bg-[#18181F] p-3 text-xs"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <a
                                href={item.webSource.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-[#F5F5F7] hover:text-[#A855F7]"
                              >
                                <span>
                                  #{item.rank} · {item.webSource.title || item.webSource.domain}
                                </span>
                                <ExternalLink className="h-3 w-3 shrink-0" />
                              </a>
                              <span className="shrink-0 rounded border border-[#343446] bg-[#121216] px-1.5 py-0.5 text-[10px] text-[#A1A1B0]">
                                {item.ownership}
                              </span>
                            </div>
                            <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-[#A1A1B0]">
                              {item.snippet}
                            </p>
                          </div>
                        ))}
                        {responseDetail.sources.webSearchEvidence.items.length === 0 && (
                          <p className="py-4 text-xs text-[#717182]">No independent web search results recorded for this run.</p>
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
                            className="flex items-center justify-between rounded-lg border border-teal-500/25 bg-teal-500/10 px-3 py-2 text-xs text-teal-200 hover:border-teal-400/40"
                          >
                            <span className="truncate">{c.title || c.url}</span>
                            <span className="ml-2 shrink-0 font-mono text-[11px] text-teal-300">{c.domain}</span>
                          </a>
                        ))}
                        {groundingItems.length === 0 && (
                          <p className="py-4 text-xs text-[#717182]">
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
                            className="flex items-center justify-between rounded-lg border border-[#262633] bg-[#18181F] px-3 py-2 text-xs text-[#D4D4DE] hover:border-[#343446]"
                          >
                            <span className="truncate">{c.title || c.url}</span>
                            <span className="ml-2 shrink-0 font-mono text-[11px] text-[#717182]">{c.domain}</span>
                          </a>
                        ))}
                        {responseDetail.sources.providerCitations.items.length === 0 && (
                          <p className="py-4 text-xs text-[#717182]">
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
                            className="flex items-center justify-between rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-300"
                          >
                            <span className="truncate font-mono">{c.url}</span>
                            <span className="ml-2 shrink-0 text-[10px] uppercase">Unverified</span>
                          </div>
                        ))}
                        {responseDetail.sources.modelStatedUrls.items.length === 0 && (
                          <p className="py-4 text-xs text-[#717182]">No raw URLs written inside the LLM answer.</p>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* Right: Brand Comparison & Entity-Specific Sentiment */}
              <div className="space-y-4 lg:col-span-5">
                <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-[#F5F5F7]">Brands Detected</h3>
                    <SampleSize n={responseDetail.response.mentions.length} min={1} unit="mentions" />
                  </div>

                  <div className="mt-3 space-y-2">
                    {brandSummary.map((b) => (
                      <div key={b.name} className="rounded-lg border border-[#262633] bg-[#18181F] p-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-semibold text-[#F5F5F7]">{b.name}</span>
                            <span
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                                b.kind === 'PRIMARY'
                                  ? 'border-[#8B5CF6]/35 bg-[#7C3AED]/15 text-[#C4B5FD]'
                                  : 'border-[#343446] bg-[#121216] text-[#A1A1B0]'
                              }`}
                            >
                              {b.kind}
                            </span>
                          </div>
                          <span className="font-mono text-xs tabular-nums text-[#A1A1B0]">{b.count}×</span>
                        </div>
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {Object.entries(b.labels).map(([label, cnt]) => (
                            <span
                              key={label}
                              className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${SENTIMENT_PILL[label] ?? SENTIMENT_PILL.NEUTRAL}`}
                            >
                              {label} ({cnt})
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                    {brandSummary.length === 0 && (
                      <p className="py-4 text-xs text-[#717182]">No tracked brands were mentioned in this answer.</p>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
                  <h3 className="text-sm font-semibold text-[#F5F5F7]">Entity-Specific Mentions &amp; Sentiment</h3>
                  <div className="mt-3 max-h-[380px] space-y-2.5 overflow-y-auto pr-1">
                    {responseDetail.response.mentions.map((m) => {
                      const pred = m.predictions[0];
                      return (
                        <div key={m.id} className="rounded-lg border border-[#262633] bg-[#18181F] p-3 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <span className="font-semibold text-[#F5F5F7]">{m.brand.name}</span>
                            {pred && (
                              <div className="flex items-center gap-1.5">
                                <span className="rounded border border-[#343446] bg-[#121216] px-1.5 py-0.5 text-[10px] text-[#A1A1B0]">
                                  {pred.aspect}
                                </span>
                                <span
                                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${SENTIMENT_PILL[pred.label] ?? SENTIMENT_PILL.NEUTRAL}`}
                                >
                                  {pred.label} · {Math.round(pred.confidence * 100)}%
                                </span>
                              </div>
                            )}
                          </div>
                          <p className="mt-1.5 text-[11px] leading-relaxed text-[#A1A1B0]">
                            &ldquo;{m.sentenceText}&rdquo;
                          </p>
                          {pred?.modelVersion && (
                            <div className="mt-1.5 font-mono text-[10px] text-[#717182]">
                              Scored by {pred.modelVersion.name} ({pred.modelVersion.version})
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Recent Completed Observations */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Recent Recorded Observations</h2>
            <p className="mt-0.5 text-xs text-[#717182]">
              Select any persisted benchmark response to inspect mentions, sentiment, and evidence immediately.
            </p>
          </div>
          <Link to={`/app/${orgId}/runs`} className="text-xs font-medium text-[#A855F7] hover:text-[#C4B5FD]">
            All Run Batches →
          </Link>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-2">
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
                className={`flex flex-col items-start rounded-lg border p-3.5 text-left transition-colors ${
                  active
                    ? 'border-[#8B5CF6] bg-[#18181F]'
                    : 'border-[#262633] bg-[#18181F]/60 hover:border-[#343446] hover:bg-[#20202A]'
                }`}
              >
                <div className="line-clamp-2 text-xs font-medium text-[#F5F5F7]">{r.prompt.text}</div>
                <div className="mt-2 flex w-full flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#717182]">
                  <span className="truncate">{r.servedModel}</span>
                  <span className="tabular-nums">
                    {r.mentions.length} mentions · {new Date(r.createdAt).toLocaleDateString()}
                  </span>
                </div>
              </button>
            );
          })}
          {(recentResponses?.responses ?? []).length === 0 && (
            <div className="col-span-2 py-6 text-center text-xs text-[#717182]">
              No recorded LLM observations yet. Ask a question above and click Run Single-Sample Check.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
