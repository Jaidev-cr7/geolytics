import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import {
  BYOK_PROVIDERS,
  EVIDENCE_METADATA,
  EVIDENCE_TYPES,
  SENTIMENT_LABELS,
  type AnnotationPurpose,
  type ByokProvider,
  type SentimentLabel,
} from '@geolytics/shared';
import {
  Activity,
  CheckCircle2,
  Download,
  EyeOff,
  KeyRound,
  Lock,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  adjudicateAnnotationTask,
  apiFetch,
  ApiError,
  createGoldSet,
  deleteProviderKey,
  evaluateModelOnGoldSet,
  exportAnnotations,
  freezeGoldSet,
  getAnnotationTask,
  getProviderBudgets,
  getProviderKeys,
  listAnnotationTasks,
  listGoldSets,
  listModelEvaluations,
  probeGeminiCapabilities,
  sampleAnnotationTasks,
  submitAnnotationLabel,
  upsertProviderBudget,
  upsertProviderKey,
  type EvaluationMetricsPayload,
  type EvaluationRunRecord,
  type GeminiProbeResult,
  type ModelPredictionReveal,
} from '../lib/api';
import { useAuth } from '../lib/auth-context';

// ============================================================================
// Helpers
// ============================================================================

function useOrgRole(orgId?: string) {
  const { session } = useAuth();
  const org = session?.organizations.find((o) => o.id === orgId) ?? session?.organizations[0];
  const role = org?.role ?? 'VIEWER';
  const isPlatformAdmin = Boolean(session?.user.isPlatformAdmin);
  const isOrgAdmin = role === 'ADMIN' || isPlatformAdmin;
  const isAnalystOrAdmin = role === 'ANALYST' || role === 'ADMIN' || isPlatformAdmin;
  return { role, isPlatformAdmin, isOrgAdmin, isAnalystOrAdmin };
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function HighlightedTargetText({ text, target }: { text: string; target: string }) {
  if (!target.trim()) return <span>{text}</span>;
  const regex = new RegExp(`(${escapeRegExp(target.trim())})`, 'gi');
  const parts = text.split(regex);
  const targetLower = target.trim().toLowerCase();
  return (
    <span>
      {parts.map((part, idx) =>
        part.toLowerCase() === targetLower ? (
          <mark
            key={idx}
            className="rounded bg-[#7C3AED]/30 px-1 py-0.5 font-semibold text-[#E9D5FF] ring-1 ring-[#8B5CF6]/50"
          >
            {part}
          </mark>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </span>
  );
}

function formatCiPair(ci?: { lower: number; upper: number } | [number, number] | null): string | null {
  if (!ci) return null;
  if (Array.isArray(ci) && ci.length === 2) {
    return `[${(ci[0] * 100).toFixed(1)}%, ${(ci[1] * 100).toFixed(1)}%]`;
  }
  if (!Array.isArray(ci) && typeof ci.lower === 'number' && typeof ci.upper === 'number') {
    return `[${(ci.lower * 100).toFixed(1)}%, ${(ci.upper * 100).toFixed(1)}%]`;
  }
  return null;
}

function normalizeEvalMetrics(m: EvaluationMetricsPayload) {
  const accuracy = typeof m.accuracy === 'number' ? m.accuracy : null;
  const accuracyCi = formatCiPair(m.accuracyCi ?? m.accuracy_ci ?? null);
  const macroF1 =
    typeof m.macroF1 === 'number' ? m.macroF1 : typeof m.macro_f1 === 'number' ? m.macro_f1 : null;
  const macroF1Ci = formatCiPair(m.macroF1Ci ?? m.macro_f1_ci ?? null);
  const perClass = m.perClass ?? m.per_class ?? {};
  const confusionMatrix = m.confusionMatrix ?? m.confusion_matrix ?? null;
  const ece = typeof m.calibration?.ece === 'number' ? m.calibration.ece : null;
  const brier =
    typeof m.calibration?.brierScore === 'number'
      ? m.calibration.brierScore
      : typeof m.calibration?.brier_score === 'number'
        ? m.calibration.brier_score
        : null;
  const baselineComp = m.pairedBaselineComparison ?? m.paired_baseline_comparison ?? null;
  return { accuracy, accuracyCi, macroF1, macroF1Ci, perClass, confusionMatrix, ece, brier, baselineComp };
}

// ============================================================================
// Providers Settings Page (Org-Admin BYOK + Platform-Admin Quotas & Probe)
// ============================================================================

interface PlatformProviderStatus {
  providerMode: string;
  defaultProvider?: string;
  zeroCostDefault?: boolean;
  geminiConfigured?: boolean;
  defaultSearchProvider?: string;
  searxngConfigured?: boolean;
  openrouterConfigured?: boolean;
  tavilyConfigured?: boolean;
  providers?: {
    gemini?: {
      platformKeyConfigured: boolean;
      byokConfigured: boolean;
      defaultModel: string;
      benchmarkModels?: string[];
      thinkingLevel?: string;
      groundingEnabled?: boolean;
    };
    searxng?: {
      configured?: boolean;
      baseUrl?: string;
      cacheTtlSeconds?: number;
      minDelayMs?: number;
    };
    openrouter?: {
      platformKeyConfigured: boolean;
      byokConfigured: boolean;
      benchmarkModels?: string[];
    };
    tavily?: {
      platformKeyConfigured: boolean;
      byokConfigured: boolean;
    };
  };
  circuitBreakers?: Record<string, unknown>;
  budgets?: {
    gemini?: {
      dailyLimit?: number;
      usedToday?: number;
      remainingToday?: number;
      benchmarkLimit?: number;
      groundingLimit?: number;
    };
    searxng?: {
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
    };
    openrouter?: {
      dailyLimit: number;
      usedToday: number;
      remainingToday: number;
      benchmarkReserve?: number;
      generationReserve?: number;
    };
    tavily?: {
      monthlyLimit: number;
      usedThisMonth: number;
      remainingThisMonth: number;
      dailyLimit: number;
      usedToday: number;
    };
  };
}

interface UsageResponse {
  summary: {
    geminiRequests?: number;
    searxngRequests?: number;
    openrouterRequests?: number;
    tavilyCredits?: number;
    totalTokens?: number;
    byokRequests?: number;
    platformRequests?: number;
    failedProviderCalls?: number;
  };
}

export function ProvidersSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();
  const { isOrgAdmin, isPlatformAdmin } = useOrgRole(orgId);

  const [keyProvider, setKeyProvider] = useState<ByokProvider>('GEMINI');
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [keyMessage, setKeyMessage] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);

  const [budgetProvider, setBudgetProvider] = useState<ByokProvider>('GEMINI');
  const [budgetOperation, setBudgetOperation] = useState<'benchmark' | 'generation' | 'search' | 'grounding'>('benchmark');
  const [budgetPeriod, setBudgetPeriod] = useState<'DAY' | 'MONTH'>('DAY');
  const [budgetLimit, setBudgetLimit] = useState<number>(200);
  const [budgetMessage, setBudgetMessage] = useState<string | null>(null);

  const [probeModel, setProbeModel] = useState('gemini-3.5-flash-lite');
  const [probeResult, setProbeResult] = useState<GeminiProbeResult | null>(null);
  const [probeError, setProbeError] = useState<string | null>(null);

  const { data: keysData } = useQuery({
    queryKey: ['provider-keys', orgId],
    queryFn: () => getProviderKeys(orgId!),
    enabled: Boolean(orgId && isOrgAdmin),
  });

  const { data: budgetsData } = useQuery({
    queryKey: ['provider-budgets', orgId],
    queryFn: () => getProviderBudgets(orgId!),
    enabled: Boolean(orgId && isOrgAdmin),
  });

  // Strictly gated behind platform admin
  const { data: platformStatus } = useQuery({
    queryKey: ['provider-status', orgId],
    queryFn: () => apiFetch<PlatformProviderStatus>(`/orgs/${orgId}/providers/status`),
    enabled: Boolean(orgId && isPlatformAdmin),
  });

  const { data: usageData } = useQuery({
    queryKey: ['platform-usage', orgId],
    queryFn: () => apiFetch<UsageResponse>(`/orgs/${orgId}/usage`),
    enabled: Boolean(orgId && isPlatformAdmin),
  });

  const saveKeyMut = useMutation({
    mutationFn: () => upsertProviderKey(orgId!, { provider: keyProvider, apiKey: apiKeyInput.trim() }),
    onSuccess: (res) => {
      setApiKeyInput('');
      setKeyError(null);
      setKeyMessage(`Saved encrypted ${res.key.provider} BYOK key (••••${res.key.last4}). Plaintext is never stored or displayed.`);
      void qc.invalidateQueries({ queryKey: ['provider-keys', orgId] });
      if (isPlatformAdmin) void qc.invalidateQueries({ queryKey: ['provider-status', orgId] });
    },
    onError: (err) => {
      setKeyMessage(null);
      setKeyError(err instanceof ApiError ? err.message : 'Failed to save BYOK API key');
    },
  });

  const deleteKeyMut = useMutation({
    mutationFn: (provider: ByokProvider) => deleteProviderKey(orgId!, provider),
    onSuccess: (_res, provider) => {
      setKeyError(null);
      setKeyMessage(`Removed ${provider} organization BYOK key.`);
      void qc.invalidateQueries({ queryKey: ['provider-keys', orgId] });
      if (isPlatformAdmin) void qc.invalidateQueries({ queryKey: ['provider-status', orgId] });
    },
    onError: (err) => {
      setKeyError(err instanceof ApiError ? err.message : 'Failed to remove BYOK API key');
    },
  });

  const saveBudgetMut = useMutation({
    mutationFn: () =>
      upsertProviderBudget(orgId!, {
        provider: budgetProvider,
        operation: budgetOperation,
        period: budgetPeriod,
        limitUnits: budgetLimit,
      }),
    onSuccess: () => {
      setBudgetMessage(`Saved ${budgetProvider} ${budgetOperation} (${budgetPeriod}) budget override: ${budgetLimit} units.`);
      void qc.invalidateQueries({ queryKey: ['provider-budgets', orgId] });
      if (isPlatformAdmin) void qc.invalidateQueries({ queryKey: ['provider-status', orgId] });
    },
  });

  const probeMut = useMutation({
    mutationFn: () => probeGeminiCapabilities(orgId!, probeModel.trim() || undefined),
    onSuccess: (res) => {
      setProbeError(null);
      setProbeResult(res);
      void qc.invalidateQueries({ queryKey: ['provider-status', orgId] });
    },
    onError: (err) => {
      setProbeResult(null);
      setProbeError(err instanceof ApiError ? err.message : 'Gemini capability probe failed');
    },
  });

  if (!isOrgAdmin) {
    return (
      <div className="rounded-xl border border-[#F43F5E]/30 bg-[#121216] p-6">
        <h1 className="text-base font-semibold text-[#F5F5F7]">Administrator Access Required</h1>
        <p className="mt-1.5 text-xs text-[#A1A1B0]">
          Organization BYOK API keys require workspace ADMIN access. Platform quotas and system probes are restricted to platform administrators and enforced server-side.
        </p>
      </div>
    );
  }

  const savedKeys = keysData?.keys ?? [];
  const budgetOverrides = budgetsData?.overrides ?? budgetsData?.budgets ?? [];

  return (
    <div className="space-y-6">
      <div className="border-b border-[#262633] pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">
          AI Providers &amp; BYOK Credentials
        </h1>
        <p className="mt-1 text-xs text-[#A1A1B0]">
          Google Gemini (<span className="font-mono text-[#C4B5FD]">gemini-3.5-flash-lite</span> primary,{' '}
          <span className="font-mono text-[#C4B5FD]">gemini-3.1-flash-lite</span> secondary) is the default benchmark answer provider alongside self-hosted{' '}
          <span className="font-mono text-sky-300">SearXNG</span> for independent web search.
        </p>
      </div>

      {/* Configured Providers Overview */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-[#8B5CF6]/35 bg-[#121216] p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Google Gemini API</h2>
            <span className="rounded border border-[#8B5CF6]/35 bg-[#7C3AED]/15 px-2 py-0.5 text-[10px] font-semibold text-[#C4B5FD]">
              Default LLM
            </span>
          </div>
          <p className="mt-1.5 font-mono text-[11px] text-[#A1A1B0]">
            gemini-3.5-flash-lite · gemini-3.1-flash-lite
          </p>
          <p className="mt-1 text-[11px] text-[#717182]">
            Direct Google GenAI SDK with minimal thinking and 1,200-token output budget. Requested vs served model IDs are strictly recorded without silent model switching.
          </p>
        </div>

        <div className="rounded-xl border border-sky-500/30 bg-[#121216] p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Self-Hosted SearXNG</h2>
            <span className="rounded border border-sky-500/30 bg-sky-500/15 px-2 py-0.5 text-[10px] font-semibold text-sky-300">
              Default Web Search
            </span>
          </div>
          <p className="mt-1.5 font-mono text-[11px] text-[#A1A1B0]">
            Internal Docker · Concurrency 1 · 1.5s pacing · 24h cache
          </p>
          <p className="mt-1 text-[11px] text-[#717182]">
            Zero-cost independent web search kept strictly separate from LLM benchmark answers. Monitors unresponsive upstream engines and deduplicates URLs.
          </p>
        </div>

        <div className="rounded-xl border border-[#262633] bg-[#121216] p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Legacy / Optional Adapters</h2>
            <span className="rounded border border-[#343446] bg-[#18181F] px-2 py-0.5 text-[10px] text-[#A1A1B0]">
              Historical Preserved
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-[#717182]">
            Existing OpenRouter and Tavily adapters &amp; historical observations are preserved in PostgreSQL for provenance, but are not used for new default runs.
          </p>
        </div>
      </div>

      {/* Organization BYOK API Key Management (Accessible to Org ADMINs) */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] pb-3">
          <div className="flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#8B5CF6]" />
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Organization BYOK API Keys</h2>
              <p className="text-[11px] text-[#717182]">
                Encrypted at rest with AES-256-GCM. Only the last 4 characters are stored for display; plaintext keys are never returned. BYOK keys bypass shared platform quotas.
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] text-emerald-300">
            <ShieldCheck className="h-3 w-3" />
            <span>Org Admin</span>
          </span>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (apiKeyInput.trim().length >= 8) saveKeyMut.mutate();
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <label className="flex flex-col gap-1 text-xs text-[#A1A1B0]">
            <span>Provider</span>
            <select
              aria-label="BYOK provider"
              value={keyProvider}
              onChange={(e) => setKeyProvider(e.target.value as ByokProvider)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-3 py-2 text-xs text-[#F5F5F7]"
            >
              {BYOK_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {p === 'GEMINI' ? 'GEMINI (Google Gemini / Gemma)' : p}
                </option>
              ))}
            </select>
          </label>

          <label className="flex min-w-[260px] flex-1 flex-col gap-1 text-xs text-[#A1A1B0]">
            <span>API Key (add or rotate)</span>
            <input
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="Paste provider API key…"
              className="rounded-md border border-[#343446] bg-[#18181F] px-3 py-2 font-mono text-xs text-[#F5F5F7]"
            />
          </label>

          <button
            type="submit"
            disabled={saveKeyMut.isPending || apiKeyInput.trim().length < 8}
            className="rounded-md bg-[#7C3AED] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
          >
            {saveKeyMut.isPending ? 'Encrypting…' : 'Save / Rotate Key'}
          </button>
        </form>

        {keyMessage && (
          <div role="status" className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {keyMessage}
          </div>
        )}
        {keyError && (
          <div role="alert" className="rounded-md border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FB7185]">
            {keyError}
          </div>
        )}

        <div className="divide-y divide-[#262633] rounded-lg border border-[#262633] bg-[#18181F]">
          {BYOK_PROVIDERS.map((provider) => {
            const existing = savedKeys.find((k) => k.provider === provider);
            return (
              <div key={provider} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
                <div>
                  <div className="font-semibold text-[#F5F5F7]">{provider}</div>
                  <div className="mt-0.5 font-mono text-[11px] text-[#717182]">
                    {existing ? (
                      <>
                        Configured: <span className="text-emerald-300">••••{existing.last4}</span>
                        {existing.lastUsedAt
                          ? ` · Last used ${new Date(existing.lastUsedAt).toLocaleString()}`
                          : ' · Not used yet'}
                      </>
                    ) : (
                      'Not configured (uses platform environment key if available)'
                    )}
                  </div>
                </div>
                {existing && (
                  <button
                    type="button"
                    disabled={deleteKeyMut.isPending}
                    onClick={() => deleteKeyMut.mutate(provider)}
                    className="inline-flex items-center gap-1 rounded border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-2.5 py-1 text-[11px] font-medium text-[#FB7185] hover:bg-[#F43F5E]/20 disabled:opacity-50"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Delete Key</span>
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Organization Provider Budget Overrides */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="border-b border-[#262633] pb-3">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">Organization Provider Budget Overrides</h2>
          <p className="text-[11px] text-[#717182]">
            Configure per-organization request caps per provider and operation (enforced atomically before upstream API calls).
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveBudgetMut.mutate();
          }}
          className="flex flex-wrap items-end gap-3 text-xs"
        >
          <label className="flex flex-col gap-1 text-[#A1A1B0]">
            <span>Provider</span>
            <select
              value={budgetProvider}
              onChange={(e) => setBudgetProvider(e.target.value as ByokProvider)}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
            >
              {BYOK_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[#A1A1B0]">
            <span>Operation</span>
            <select
              value={budgetOperation}
              onChange={(e) =>
                setBudgetOperation(e.target.value as 'benchmark' | 'generation' | 'search' | 'grounding')
              }
              className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
            >
              <option value="benchmark">benchmark</option>
              <option value="generation">generation</option>
              <option value="search">search</option>
              <option value="grounding">grounding</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[#A1A1B0]">
            <span>Period</span>
            <select
              value={budgetPeriod}
              onChange={(e) => setBudgetPeriod(e.target.value as 'DAY' | 'MONTH')}
              className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
            >
              <option value="DAY">DAY</option>
              <option value="MONTH">MONTH</option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-[#A1A1B0]">
            <span>Limit Units</span>
            <input
              type="number"
              min={0}
              max={1000000}
              value={budgetLimit}
              onChange={(e) => setBudgetLimit(Math.max(0, Number(e.target.value) || 0))}
              className="w-28 rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 font-mono text-xs text-[#F5F5F7]"
            />
          </label>
          <button
            type="submit"
            disabled={saveBudgetMut.isPending}
            className="rounded-md border border-[#343446] bg-[#18181F] px-3.5 py-1.5 text-xs font-semibold text-[#F5F5F7] hover:bg-[#20202A]"
          >
            Save Override
          </button>
        </form>

        {budgetMessage && (
          <div className="text-xs text-emerald-300">{budgetMessage}</div>
        )}

        {budgetOverrides.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {budgetOverrides.map((b) => (
              <span
                key={`${b.provider}-${b.operation}-${b.period}`}
                className="rounded border border-[#343446] bg-[#18181F] px-2.5 py-1 font-mono text-[11px] text-[#D4D4DE]"
              >
                {b.provider} · {b.operation} ({b.period}): {b.limitUnits}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* STRICTLY PLATFORM-ADMIN-ONLY SECTION: Quotas, Gemini Capability Probe & System Usage */}
      {isPlatformAdmin && (
        <div className="space-y-4 rounded-xl border border-amber-500/30 bg-[#121216] p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] pb-3">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-amber-300" />
              <div>
                <h2 className="text-sm font-semibold text-[#F5F5F7]">
                  Platform Administrator Controls — Quotas, Capability Probe &amp; System Usage
                </h2>
                <p className="text-[11px] text-[#717182]">
                  Visible only to platform administrators and enforced server-side.
                </p>
              </div>
            </div>
            <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-semibold text-amber-300">
              Platform Admin Only
            </span>
          </div>

          {platformStatus && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-4">
                <div className="font-semibold text-[#F5F5F7]">Google Gemini API</div>
                <div className="mt-1 text-[11px] text-[#717182]">
                  Default model: <span className="font-mono text-[#C4B5FD]">{platformStatus.providers?.gemini?.defaultModel ?? 'gemini-3.5-flash-lite'}</span>
                </div>
                <div className="mt-1 text-[11px] text-[#A1A1B0]">
                  Platform key: {platformStatus.providers?.gemini?.platformKeyConfigured ? 'Configured' : 'Not set'} · Thinking:{' '}
                  {platformStatus.providers?.gemini?.thinkingLevel ?? 'minimal'} · Grounding:{' '}
                  {platformStatus.providers?.gemini?.groundingEnabled ? 'Enabled' : 'Off'}
                </div>
                {platformStatus.budgets?.gemini && (
                  <div className="mt-2 font-mono text-[11px] text-[#D4D4DE] tabular-nums">
                    Today: {platformStatus.budgets.gemini.usedToday ?? 0} / {platformStatus.budgets.gemini.dailyLimit ?? '—'}
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-4">
                <div className="font-semibold text-[#F5F5F7]">Self-Hosted SearXNG</div>
                <div className="mt-1 text-[11px] text-[#717182]">
                  Status: {platformStatus.searxngConfigured ? 'Configured' : 'Not set'} · 24h Redis cache · 1.5s pacing
                </div>
                {platformStatus.budgets?.searxng && (
                  <div className="mt-2 font-mono text-[11px] text-[#D4D4DE] tabular-nums">
                    Today: {platformStatus.budgets.searxng.usedToday} / {platformStatus.budgets.searxng.dailyLimit} (
                    {platformStatus.budgets.searxng.remainingToday} left)
                  </div>
                )}
              </div>

              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-4">
                <div className="font-semibold text-[#F5F5F7]">Legacy OpenRouter &amp; Tavily</div>
                <div className="mt-1 text-[11px] text-[#717182]">
                  OpenRouter: {platformStatus.openrouterConfigured ? 'Key set' : 'Off'} · Tavily:{' '}
                  {platformStatus.tavilyConfigured ? 'Key set (legacy)' : 'Off'}
                </div>
                <div className="mt-2 font-mono text-[11px] text-[#A1A1B0]">
                  Historical records preserved; not used for default runs
                </div>
              </div>
            </div>
          )}

          {/* Gemini Capability Probe */}
          <div className="rounded-lg border border-[#262633] bg-[#18181F] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-xs font-semibold text-[#F5F5F7]">Live Gemini / Gemma Capability Probe</h3>
                <p className="text-[11px] text-[#717182]">
                  Sends a 2-request controlled probe testing basic generation and Google Search grounding support, updating model capabilities in the registry.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Gemini model to probe"
                  value={probeModel}
                  onChange={(e) => setProbeModel(e.target.value)}
                  className="w-48 rounded-md border border-[#343446] bg-[#121216] px-2.5 py-1.5 font-mono text-xs text-[#F5F5F7]"
                />
                <button
                  type="button"
                  disabled={probeMut.isPending}
                  onClick={() => probeMut.mutate()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#7C3AED] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>{probeMut.isPending ? 'Probing…' : 'Probe Gemini Capabilities'}</span>
                </button>
              </div>
            </div>

            {probeError && (
              <div role="alert" className="rounded border border-[#F43F5E]/30 bg-[#F43F5E]/10 px-3 py-2 text-xs text-[#FB7185]">
                {probeError}
              </div>
            )}

            {probeResult && (
              <div className="rounded border border-[#343446] bg-[#121216] p-3 font-mono text-[11px] text-[#D4D4DE] space-y-1">
                <div>
                  Model: <span className="text-[#C4B5FD]">{probeResult.probe?.model ?? probeResult.model ?? probeModel}</span>
                </div>
                <div>
                  Basic generation:{' '}
                  <span
                    className={
                      (probeResult.probe?.generation?.supported ?? probeResult.basicGenerationOk)
                        ? 'text-emerald-300'
                        : 'text-[#FB7185]'
                    }
                  >
                    {(probeResult.probe?.generation?.supported ?? probeResult.basicGenerationOk) ? 'SUPPORTED' : 'FAILED'}
                  </span>
                  {probeResult.probe?.generation?.servedModel
                    ? ` (served: ${probeResult.probe.generation.servedModel})`
                    : ''}
                </div>
                <div>
                  Google Search grounding:{' '}
                  <span
                    className={
                      (probeResult.probe?.googleSearchGrounding?.supported ?? probeResult.groundingSupported)
                        ? 'text-teal-300'
                        : 'text-amber-300'
                    }
                  >
                    {(probeResult.probe?.googleSearchGrounding?.supported ?? probeResult.groundingSupported)
                      ? 'SUPPORTED'
                      : 'NOT SUPPORTED on free tier (use self-hosted SearXNG for independent web search)'}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* System Usage Summary */}
          {usageData?.summary && (
            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6 text-xs">
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3">
                <div className="text-[10px] uppercase text-[#717182]">Gemini Reqs</div>
                <div className="mt-1 font-mono text-sm font-semibold text-[#C4B5FD] tabular-nums">
                  {usageData.summary.geminiRequests ?? 0}
                </div>
              </div>
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3">
                <div className="text-[10px] uppercase text-[#717182]">OpenRouter Reqs</div>
                <div className="mt-1 font-mono text-sm font-semibold text-[#D4D4DE] tabular-nums">
                  {usageData.summary.openrouterRequests ?? 0}
                </div>
              </div>
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3">
                <div className="text-[10px] uppercase text-[#717182]">SearXNG Searches</div>
                <div className="mt-1 font-mono text-sm font-semibold text-sky-300 tabular-nums">
                  {usageData.summary.searxngRequests ?? 0}
                </div>
              </div>
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3">
                <div className="text-[10px] uppercase text-[#717182]">BYOK Reqs</div>
                <div className="mt-1 font-mono text-sm font-semibold text-emerald-300 tabular-nums">
                  {usageData.summary.byokRequests ?? 0}
                </div>
              </div>
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3">
                <div className="text-[10px] uppercase text-[#717182]">Platform Reqs</div>
                <div className="mt-1 font-mono text-sm font-semibold text-[#A1A1B0] tabular-nums">
                  {usageData.summary.platformRequests ?? 0}
                </div>
              </div>
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-3">
                <div className="text-[10px] uppercase text-[#717182]">Failed Upstream</div>
                <div className="mt-1 font-mono text-sm font-semibold text-[#FB7185] tabular-nums">
                  {usageData.summary.failedProviderCalls ?? 0}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// ML Settings, Blind Human Annotation Workbench, Gold Sets & Evaluations Page
// ============================================================================

export function MlSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();
  const { isAnalystOrAdmin, isOrgAdmin, isPlatformAdmin } = useOrgRole(orgId);

  // Export state
  const [exportStatus, setExportStatus] = useState<string | null>(null);
  const [exportCount, setExportCount] = useState<number>(250);
  const [includeSearchSnippets, setIncludeSearchSnippets] = useState<boolean>(true);

  // Annotation workbench state
  const [taskPurposeFilter, setTaskPurposeFilter] = useState<AnnotationPurpose>('GOLD_EVALUATION');
  const [taskStatusFilter, setTaskStatusFilter] = useState<string>('');
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [sampleCount, setSampleCount] = useState<number>(25);
  const [sampleMsg, setSampleMsg] = useState<string | null>(null);

  // Blind review submission state
  const [reviewLabel, setReviewLabel] = useState<SentimentLabel>('NEUTRAL');
  const [reviewConfidence, setReviewConfidence] = useState<number>(4);
  const [reviewUnsure, setReviewUnsure] = useState<boolean>(false);
  const [reviewComment, setReviewComment] = useState<string>('');
  const [revealedAfterSubmit, setRevealedAfterSubmit] = useState<{
    taskId: string;
    submittedLabel: SentimentLabel;
    modelPrediction: ModelPredictionReveal | null;
  } | null>(null);

  // Adjudication state
  const [adjLabel, setAdjLabel] = useState<SentimentLabel>('NEUTRAL');
  const [adjRationale, setAdjRationale] = useState<string>('');

  // Gold Set creation state
  const [goldSetName, setGoldSetName] = useState('');
  const [goldSetDesc, setGoldSetDesc] = useState('');
  const [requireDoubleReview, setRequireDoubleReview] = useState(false);
  const [goldSetMsg, setGoldSetMsg] = useState<string | null>(null);

  // Evaluation trigger state (platform admin)
  const [evalGoldSetId, setEvalGoldSetId] = useState<string>('');
  const [evalMsg, setEvalMsg] = useState<string | null>(null);

  const { data: modelsData } = useQuery({
    queryKey: ['ml-models', orgId],
    queryFn: () =>
      apiFetch<{
        models: Array<{
          id: string;
          name: string;
          version: string;
          kind: string;
          status: string;
          baseModel: string;
        }>;
      }>(`/orgs/${orgId}/ml/models`),
    enabled: Boolean(orgId && isAnalystOrAdmin),
  });

  const { data: tasksData } = useQuery({
    queryKey: ['annotation-tasks', orgId, taskPurposeFilter, taskStatusFilter],
    queryFn: () =>
      listAnnotationTasks(orgId!, {
        purpose: taskPurposeFilter,
        status: taskStatusFilter || undefined,
        blind: true,
      }),
    enabled: Boolean(orgId && isAnalystOrAdmin),
  });

  const { data: taskDetailData } = useQuery({
    queryKey: ['annotation-task-detail', orgId, selectedTaskId],
    queryFn: () => getAnnotationTask(orgId!, selectedTaskId!, true),
    enabled: Boolean(orgId && selectedTaskId && isAnalystOrAdmin),
  });

  const { data: goldSetsData } = useQuery({
    queryKey: ['gold-sets', orgId],
    queryFn: () => listGoldSets(orgId!),
    enabled: Boolean(orgId && isAnalystOrAdmin),
  });

  const { data: evaluationsData } = useQuery({
    queryKey: ['ml-evaluations', orgId],
    queryFn: () => listModelEvaluations(orgId!),
    enabled: Boolean(orgId && isAnalystOrAdmin),
  });

  const exportCsvMut = useMutation({
    mutationFn: (purpose: AnnotationPurpose) =>
      exportAnnotations(orgId!, {
        targetCount: exportCount,
        includeSearchSnippets,
        purpose,
      }),
    onSuccess: (res, purpose) => {
      const modeLabel =
        purpose === 'GOLD_EVALUATION'
          ? 'Representative Gold Set Sample'
          : 'Active Learning (Uncertain) Sample';
      setExportStatus(`Exported ${res.exportRecord.sampleCount} rows (${modeLabel}).`);
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `geolytics_${purpose.toLowerCase()}_export.csv`;
      a.click();
      URL.revokeObjectURL(url);
    },
    onError: (err) => {
      setExportStatus(err instanceof ApiError ? err.message : 'Export failed');
    },
  });

  const sampleTasksMut = useMutation({
    mutationFn: (purpose: AnnotationPurpose) =>
      sampleAnnotationTasks(orgId!, {
        purpose,
        targetCount: sampleCount,
        includeSearchSnippets,
      }),
    onSuccess: (res, purpose) => {
      const count = res.createdCount ?? res.tasks?.length ?? 0;
      setSampleMsg(`Sampled ${count} ${purpose} annotation tasks for blind human review.`);
      setTaskPurposeFilter(purpose);
      void qc.invalidateQueries({ queryKey: ['annotation-tasks', orgId] });
    },
    onError: (err) => {
      setSampleMsg(err instanceof ApiError ? err.message : 'Sampling failed');
    },
  });

  const submitLabelMut = useMutation({
    mutationFn: () =>
      submitAnnotationLabel(orgId!, selectedTaskId!, {
        label: reviewLabel,
        confidence: reviewConfidence,
        unsure: reviewUnsure,
        comment: reviewComment.trim(),
      }),
    onSuccess: (res) => {
      setRevealedAfterSubmit({
        taskId: selectedTaskId!,
        submittedLabel: reviewLabel,
        modelPrediction: res.modelPrediction ?? res.task?.modelPrediction ?? null,
      });
      setReviewComment('');
      setReviewUnsure(false);
      void qc.invalidateQueries({ queryKey: ['annotation-tasks', orgId] });
      void qc.invalidateQueries({ queryKey: ['annotation-task-detail', orgId, selectedTaskId] });
    },
  });

  const adjudicateMut = useMutation({
    mutationFn: () =>
      adjudicateAnnotationTask(orgId!, selectedTaskId!, {
        label: adjLabel,
        rationale: adjRationale.trim(),
      }),
    onSuccess: () => {
      setAdjRationale('');
      void qc.invalidateQueries({ queryKey: ['annotation-tasks', orgId] });
      void qc.invalidateQueries({ queryKey: ['annotation-task-detail', orgId, selectedTaskId] });
    },
  });

  const createGoldSetMut = useMutation({
    mutationFn: () =>
      createGoldSet(orgId!, {
        name: goldSetName.trim(),
        description: goldSetDesc.trim(),
        requireDoubleReview,
      }),
    onSuccess: (res) => {
      setGoldSetName('');
      setGoldSetDesc('');
      setGoldSetMsg(`Created DRAFT Gold Set "${res.goldSet.name}" v${res.goldSet.version}.`);
      void qc.invalidateQueries({ queryKey: ['gold-sets', orgId] });
    },
    onError: (err) => {
      setGoldSetMsg(err instanceof ApiError ? err.message : 'Failed to create Gold Set');
    },
  });

  const freezeGoldSetMut = useMutation({
    mutationFn: (goldSetId: string) => freezeGoldSet(orgId!, goldSetId),
    onSuccess: (res) => {
      setGoldSetMsg(
        `Froze Gold Set "${res.goldSet.name}" v${res.goldSet.version} (immutable SHA-256: ${res.goldSet.contentSha256?.slice(0, 12) ?? 'computed'}).`,
      );
      void qc.invalidateQueries({ queryKey: ['gold-sets', orgId] });
    },
    onError: (err) => {
      setGoldSetMsg(err instanceof ApiError ? err.message : 'Failed to freeze Gold Set');
    },
  });

  const evaluateModelMut = useMutation({
    mutationFn: ({ modelId, goldSetId }: { modelId: string; goldSetId: string }) =>
      evaluateModelOnGoldSet(orgId!, modelId, goldSetId),
    onSuccess: () => {
      setEvalMsg('Gold Set evaluation completed and recorded.');
      void qc.invalidateQueries({ queryKey: ['ml-evaluations', orgId] });
    },
    onError: (err) => {
      setEvalMsg(err instanceof ApiError ? err.message : 'Model evaluation failed');
    },
  });

  if (!isAnalystOrAdmin) {
    return (
      <div className="rounded-xl border border-[#F43F5E]/30 bg-[#121216] p-6">
        <h1 className="text-base font-semibold text-[#F5F5F7]">Analyst or Administrator Access Required</h1>
        <p className="mt-1.5 text-xs text-[#A1A1B0]">
          Human annotation tasks, Gold Sets, and ML evaluation runs require ANALYST or ADMIN workspace access.
        </p>
      </div>
    );
  }

  const tasks = tasksData?.tasks ?? [];
  const activeTask = taskDetailData?.task ?? tasks.find((t) => t.id === selectedTaskId) ?? null;
  const isBlind = activeTask
    ? activeTask.blindMode ?? (activeTask.userHasLabeled === false && activeTask.status !== 'NEEDS_ADJUDICATION')
    : true;
  const goldSets = goldSetsData?.goldSets ?? [];
  const frozenGoldSets = goldSets.filter((g) => g.status === 'FROZEN');
  const evaluations: EvaluationRunRecord[] =
    evaluationsData?.evaluations ?? evaluationsData?.evaluationRuns ?? [];

  return (
    <div className="space-y-6">
      <div className="border-b border-[#262633] pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">
          ML Models, Blind Human Annotation &amp; Gold Sets
        </h1>
        <p className="mt-1 text-xs text-[#A1A1B0]">
          Build unbiased, blind-reviewed human Gold Sets with inter-annotator agreement (Cohen&apos;s κ / Krippendorff&apos;s α), evaluate sentiment models independently, and separate representative evaluation samples from active-learning samples.
        </p>
      </div>

      {/* Two Separate CSV Export Modes */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Annotation CSV Export (Two Strict Sampling Modes)</h2>
            <p className="mt-0.5 text-xs text-[#717182]">
              Never use active-learning (uncertainty-prioritized) exports for unbiased accuracy or Macro-F1 evaluation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[#A1A1B0]">
            <label className="inline-flex items-center gap-1.5">
              <span>Target rows</span>
              <input
                type="number"
                min={10}
                max={2000}
                value={exportCount}
                onChange={(e) => setExportCount(Math.max(10, Math.min(2000, Number(e.target.value) || 250)))}
                className="w-20 rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 font-mono text-xs text-[#F5F5F7]"
              />
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={includeSearchSnippets}
                onChange={(e) => setIncludeSearchSnippets(e.target.checked)}
                className="accent-[#7C3AED]"
              />
              <span>Include web search snippets</span>
            </label>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <div className="flex flex-col justify-between rounded-lg border border-emerald-500/25 bg-[#18181F] p-4">
            <div>
              <div className="text-xs font-semibold text-emerald-300">Representative Gold Set Sample</div>
              <p className="mt-1 text-[11px] text-[#A1A1B0]">
                Stratified proportionally across the complete eligible dataset (brand × predicted class × source type × provider) with uniform seeded sampling within each stratum. Suitable for unbiased Gold Set evaluation.
              </p>
            </div>
            <button
              type="button"
              disabled={exportCsvMut.isPending}
              onClick={() => exportCsvMut.mutate('GOLD_EVALUATION')}
              className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-md bg-[#7C3AED] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Representative Gold Set Sample</span>
            </button>
          </div>

          <div className="flex flex-col justify-between rounded-lg border border-amber-500/25 bg-[#18181F] p-4">
            <div>
              <div className="text-xs font-semibold text-amber-300">Active Learning (Uncertain) Sample</div>
              <p className="mt-1 text-[11px] text-[#A1A1B0]">
                Uncertainty-prioritized mentions for targeted training-data improvement. Explicitly tagged ACTIVE_LEARNING — never used for unbiased model evaluation.
              </p>
            </div>
            <button
              type="button"
              disabled={exportCsvMut.isPending}
              onClick={() => exportCsvMut.mutate('ACTIVE_LEARNING')}
              className="mt-3 inline-flex w-fit items-center gap-1.5 rounded-md border border-amber-500/35 bg-amber-500/10 px-3.5 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export Active Learning (Uncertain) Sample</span>
            </button>
          </div>
        </div>

        {exportStatus && (
          <p role="status" className="text-xs text-emerald-300">
            {exportStatus}
          </p>
        )}
      </div>

      {/* Interactive Blind Human Annotation Workbench */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262633] pb-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Blind Human Annotation Workbench</h2>
            <p className="mt-0.5 text-[11px] text-[#717182]">
              First-pass labels are strictly blind — model predictions and other reviewers&apos; labels stay hidden until you submit your independent judgment.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="number"
              min={5}
              max={500}
              aria-label="Sample task count"
              value={sampleCount}
              onChange={(e) => setSampleCount(Math.max(5, Math.min(500, Number(e.target.value) || 25)))}
              className="w-16 rounded-md border border-[#343446] bg-[#18181F] px-2 py-1 font-mono text-xs text-[#F5F5F7]"
            />
            <button
              type="button"
              disabled={sampleTasksMut.isPending}
              onClick={() => sampleTasksMut.mutate('GOLD_EVALUATION')}
              className="rounded-md bg-[#7C3AED] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
            >
              Sample Gold Tasks
            </button>
            <button
              type="button"
              disabled={sampleTasksMut.isPending}
              onClick={() => sampleTasksMut.mutate('ACTIVE_LEARNING')}
              className="rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs font-medium text-[#D4D4DE] hover:bg-[#20202A] disabled:opacity-50"
            >
              Sample Active Learning
            </button>
          </div>
        </div>

        {sampleMsg && (
          <div role="status" className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {sampleMsg}
          </div>
        )}

        {/* Queue Filters */}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            aria-label="Filter annotation tasks by purpose"
            value={taskPurposeFilter}
            onChange={(e) => {
              setTaskPurposeFilter(e.target.value as AnnotationPurpose);
              setSelectedTaskId(null);
            }}
            className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
          >
            <option value="GOLD_EVALUATION">Purpose: GOLD_EVALUATION</option>
            <option value="ACTIVE_LEARNING">Purpose: ACTIVE_LEARNING</option>
          </select>

          <select
            aria-label="Filter annotation tasks by status"
            value={taskStatusFilter}
            onChange={(e) => setTaskStatusFilter(e.target.value)}
            className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
          >
            <option value="">All statuses</option>
            <option value="PENDING">PENDING</option>
            <option value="NEEDS_SECOND_REVIEW">NEEDS_SECOND_REVIEW</option>
            <option value="NEEDS_ADJUDICATION">NEEDS_ADJUDICATION</option>
            <option value="RESOLVED">RESOLVED</option>
          </select>

          <span className="font-mono text-[11px] text-[#717182]">
            {tasks.length} task{tasks.length === 1 ? '' : 's'} shown
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Task List */}
          <div className="max-h-[420px] space-y-1.5 overflow-y-auto pr-1 lg:col-span-5">
            {tasks.map((t) => {
              const selected = selectedTaskId === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setSelectedTaskId(t.id);
                    setRevealedAfterSubmit(null);
                  }}
                  className={`w-full rounded-lg border p-3 text-left text-xs transition-colors ${
                    selected
                      ? 'border-[#8B5CF6] bg-[#18181F]'
                      : 'border-[#262633] bg-[#18181F]/60 hover:border-[#343446]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-[#F5F5F7]">{t.frozenTarget}</span>
                    <div className="flex items-center gap-1">
                      <span className="rounded border border-[#343446] bg-[#121216] px-1.5 py-0.5 font-mono text-[10px] text-[#A1A1B0]">
                        {t.aspect}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          t.status === 'NEEDS_ADJUDICATION'
                            ? 'border-[#F43F5E]/35 bg-[#F43F5E]/10 text-[#FB7185]'
                            : t.status === 'RESOLVED'
                              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                              : 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        {t.status}
                      </span>
                    </div>
                  </div>
                  <p className="mt-1.5 line-clamp-2 text-[11px] text-[#A1A1B0]">{t.frozenText}</p>
                </button>
              );
            })}
            {tasks.length === 0 && (
              <div className="rounded-lg border border-[#262633] bg-[#18181F] p-6 text-center text-xs text-[#717182]">
                No annotation tasks match this filter. Click &ldquo;Sample Gold Tasks&rdquo; to create blind review tasks.
              </div>
            )}
          </div>

          {/* Right: Active Review / Adjudication Panel */}
          <div className="rounded-xl border border-[#262633] bg-[#18181F] p-4 lg:col-span-7">
            {!activeTask ? (
              <div className="py-16 text-center text-xs text-[#717182]">
                Select an annotation task on the left to begin blind review.
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#262633] pb-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[#F5F5F7]">Target: {activeTask.frozenTarget}</span>
                    <span className="rounded border border-[#8B5CF6]/35 bg-[#7C3AED]/15 px-2 py-0.5 font-mono text-[11px] font-semibold text-[#C4B5FD]">
                      Aspect: {activeTask.aspect}
                    </span>
                    <span className="rounded border border-[#343446] bg-[#121216] px-2 py-0.5 font-mono text-[10px] text-[#717182]">
                      {activeTask.sourceType} · {activeTask.stratumKey}
                    </span>
                  </div>
                  <span className="rounded border border-[#343446] bg-[#121216] px-2 py-0.5 text-[10px] text-[#A1A1B0]">
                    {activeTask.status}
                  </span>
                </div>

                {/* Frozen text with highlighted target entity */}
                <div className="rounded-lg border border-[#343446] bg-[#121216] p-4 text-sm leading-relaxed text-[#E4E4EC]">
                  <HighlightedTargetText text={activeTask.frozenText} target={activeTask.frozenTarget} />
                </div>

                {/* Blindness Indicator OR Post-Submission Model Reveal */}
                {isBlind && revealedAfterSubmit?.taskId !== activeTask.id ? (
                  <div className="flex items-center gap-2 rounded-lg border border-[#343446] bg-[#121216] px-3 py-2 text-xs text-[#A1A1B0]">
                    <EyeOff className="h-4 w-4 shrink-0 text-[#8B5CF6]" />
                    <span>
                      Blind first-pass mode active: model prediction and other reviewers&apos; labels are hidden until you submit your label.
                    </span>
                  </div>
                ) : (
                  <div className="rounded-lg border border-sky-500/25 bg-sky-500/10 px-3.5 py-2.5 text-xs text-sky-200 space-y-1">
                    <div className="font-semibold">Model Prediction Revealed (Post-Submission)</div>
                    {(() => {
                      const mp =
                        (revealedAfterSubmit?.taskId === activeTask.id
                          ? revealedAfterSubmit.modelPrediction
                          : null) ??
                        activeTask.modelPrediction ??
                        taskDetailData?.modelPrediction;
                      if (!mp) return <div className="text-[11px] text-sky-300/80">No stored model prediction for this mention.</div>;
                      return (
                        <div className="font-mono text-[11px]">
                          Predicted: <strong>{mp.label}</strong> ({Math.round(mp.confidence * 100)}% confidence)
                          {mp.modelName ? ` · ${mp.modelName} ${mp.modelVersion ?? ''}` : ''}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Label Submission Form */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitLabelMut.mutate();
                  }}
                  className="space-y-3 rounded-lg border border-[#262633] bg-[#121216] p-3.5 text-xs"
                >
                  <div className="font-semibold text-[#F5F5F7]">Submit Independent Label</div>
                  <div className="flex flex-wrap gap-2">
                    {SENTIMENT_LABELS.map((lbl) => (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => setReviewLabel(lbl)}
                        className={`rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors ${
                          reviewLabel === lbl
                            ? 'border-[#8B5CF6] bg-[#7C3AED] text-white'
                            : 'border-[#343446] bg-[#18181F] text-[#D4D4DE] hover:bg-[#20202A]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-2 text-[#A1A1B0]">
                      <span>Confidence (1–5)</span>
                      <select
                        aria-label="Reviewer confidence"
                        value={reviewConfidence}
                        onChange={(e) => setReviewConfidence(Number(e.target.value))}
                        className="rounded border border-[#343446] bg-[#18181F] px-2 py-1 font-mono text-xs text-[#F5F5F7]"
                      >
                        {[1, 2, 3, 4, 5].map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[#A1A1B0]">
                      <input
                        type="checkbox"
                        checked={reviewUnsure}
                        onChange={(e) => setReviewUnsure(e.target.checked)}
                        className="accent-[#7C3AED]"
                      />
                      <span>Flag as unsure / ambiguous</span>
                    </label>
                  </div>

                  <input
                    type="text"
                    value={reviewComment}
                    onChange={(e) => setReviewComment(e.target.value)}
                    placeholder="Optional reviewer note / justification…"
                    className="w-full rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs text-[#F5F5F7]"
                  />

                  <button
                    type="submit"
                    disabled={submitLabelMut.isPending}
                    className="rounded-md bg-[#7C3AED] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
                  >
                    {submitLabelMut.isPending ? 'Submitting…' : 'Submit Blind Label'}
                  </button>
                </form>

                {/* Adjudication Panel for Disagreements (Org ADMIN+) */}
                {isOrgAdmin && activeTask.status === 'NEEDS_ADJUDICATION' && (
                  <div className="space-y-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs">
                    <div className="font-semibold text-amber-200">
                      Adjudicate Reviewer Disagreement (Admin)
                    </div>
                    {(activeTask.latestLabels ?? activeTask.labels ?? []).length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {(activeTask.latestLabels ?? activeTask.labels ?? []).map((l) => (
                          <span
                            key={l.id}
                            className="rounded border border-amber-500/30 bg-[#121216] px-2 py-1 font-mono text-[11px] text-[#F5F5F7]"
                          >
                            Reviewer {l.reviewerId.slice(0, 6)}: {l.label} (conf {l.confidence}/5)
                            {l.comment ? ` — "${l.comment}"` : ''}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="Adjudicated final label"
                        value={adjLabel}
                        onChange={(e) => setAdjLabel(e.target.value as SentimentLabel)}
                        className="rounded border border-[#343446] bg-[#121216] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
                      >
                        {SENTIMENT_LABELS.map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={adjRationale}
                        onChange={(e) => setAdjRationale(e.target.value)}
                        placeholder="Adjudication rationale…"
                        className="min-w-[200px] flex-1 rounded border border-[#343446] bg-[#121216] px-2.5 py-1.5 text-xs text-[#F5F5F7]"
                      />
                      <button
                        type="button"
                        disabled={adjudicateMut.isPending}
                        onClick={() => adjudicateMut.mutate()}
                        className="rounded-md bg-amber-500 px-3 py-1.5 text-xs font-semibold text-black hover:bg-amber-400 disabled:opacity-50"
                      >
                        Resolve Disagreement
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Versioned Gold Sets + Cohen's κ / Krippendorff's α */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="border-b border-[#262633] pb-3">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">Versioned Gold Sets &amp; Inter-Annotator Agreement</h2>
          <p className="mt-0.5 text-[11px] text-[#717182]">
            Snapshot resolved GOLD_EVALUATION tasks into versioned Gold Sets, verify Cohen&apos;s κ and Krippendorff&apos;s α, and freeze them into immutable SHA-256 benchmarks.
          </p>
        </div>

        {isOrgAdmin && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (goldSetName.trim().length >= 2) createGoldSetMut.mutate();
            }}
            className="flex flex-wrap items-end gap-3 text-xs"
          >
            <label className="flex flex-col gap-1 text-[#A1A1B0]">
              <span>Gold Set Name</span>
              <input
                type="text"
                required
                minLength={2}
                value={goldSetName}
                onChange={(e) => setGoldSetName(e.target.value)}
                placeholder="e.g. fintech-india-eval"
                className="rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs text-[#F5F5F7]"
              />
            </label>
            <label className="flex min-w-[220px] flex-1 flex-col gap-1 text-[#A1A1B0]">
              <span>Description</span>
              <input
                type="text"
                value={goldSetDesc}
                onChange={(e) => setGoldSetDesc(e.target.value)}
                placeholder="Stratified human-verified benchmark split…"
                className="rounded-md border border-[#343446] bg-[#18181F] px-3 py-1.5 text-xs text-[#F5F5F7]"
              />
            </label>
            <label className="inline-flex items-center gap-1.5 py-1.5 text-[#A1A1B0]">
              <input
                type="checkbox"
                checked={requireDoubleReview}
                onChange={(e) => setRequireDoubleReview(e.target.checked)}
                className="accent-[#7C3AED]"
              />
              <span>Require double review</span>
            </label>
            <button
              type="submit"
              disabled={createGoldSetMut.isPending || goldSetName.trim().length < 2}
              className="rounded-md bg-[#7C3AED] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
            >
              Create Gold Set
            </button>
          </form>
        )}

        {goldSetMsg && (
          <div role="status" className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {goldSetMsg}
          </div>
        )}

        <div className="space-y-2.5">
          {goldSets.map((gs) => {
            const ag = gs.agreement ?? {};
            const itemCount = gs._count?.items ?? gs.itemCount ?? 0;
            return (
              <div
                key={gs.id}
                className="rounded-lg border border-[#262633] bg-[#18181F] p-4 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-[#F5F5F7]">
                        {gs.name} <span className="font-mono text-[#C4B5FD]">v{gs.version}</span>
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[10px] font-semibold ${
                          gs.status === 'FROZEN'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : 'border-amber-500/25 bg-amber-500/10 text-amber-300'
                        }`}
                      >
                        {gs.status === 'FROZEN' ? <Lock className="h-3 w-3" /> : null}
                        <span>{gs.status}</span>
                      </span>
                      <span className="font-mono text-[11px] text-[#717182]">{itemCount} items</span>
                      {gs.contentSha256 && (
                        <span className="font-mono text-[10px] text-[#717182]" title={gs.contentSha256}>
                          sha256:{gs.contentSha256.slice(0, 10)}…
                        </span>
                      )}
                    </div>
                    {gs.description && <p className="mt-1 text-[11px] text-[#A1A1B0]">{gs.description}</p>}

                    {/* Inter-annotator agreement strip */}
                    <div className="mt-2 flex flex-wrap items-center gap-2 font-mono text-[11px]">
                      <span className="rounded border border-[#343446] bg-[#121216] px-2 py-0.5 text-[#D4D4DE]">
                        Cohen&apos;s κ: {typeof ag.cohensKappa === 'number' ? ag.cohensKappa.toFixed(3) : '—'}
                      </span>
                      <span className="rounded border border-[#343446] bg-[#121216] px-2 py-0.5 text-[#D4D4DE]">
                        Krippendorff&apos;s α:{' '}
                        {typeof ag.krippendorffsAlpha === 'number' ? ag.krippendorffsAlpha.toFixed(3) : '—'}
                      </span>
                      {typeof ag.agreementRate === 'number' && (
                        <span className="rounded border border-[#343446] bg-[#121216] px-2 py-0.5 text-[#A1A1B0]">
                          Agreement: {(ag.agreementRate * 100).toFixed(1)}% (n={ag.doubleReviewedCount ?? 0} double)
                        </span>
                      )}
                      {ag.lowAgreementWarning && (
                        <span className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-sans text-[10px] text-amber-300">
                          Low agreement warning — refine guidelines before promotion
                        </span>
                      )}
                    </div>
                  </div>

                  {isOrgAdmin && gs.status === 'DRAFT' && (
                    <button
                      type="button"
                      disabled={freezeGoldSetMut.isPending}
                      onClick={() => freezeGoldSetMut.mutate(gs.id)}
                      className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                    >
                      <Lock className="h-3.5 w-3.5" />
                      <span>Freeze Gold Set</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          {goldSets.length === 0 && (
            <p className="text-xs text-[#717182]">No versioned Gold Sets created yet.</p>
          )}
        </div>
      </div>

      {/* Gold Set Evaluation Runs (Accuracy, Macro-F1 + CI, Per-Class F1, Confusion Matrix, ECE/Brier) */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="border-b border-[#262633] pb-3">
          <h2 className="text-sm font-semibold text-[#F5F5F7]">Gold Set Evaluation Runs</h2>
          <p className="mt-0.5 text-[11px] text-[#717182]">
            Independent evaluation of sentiment models on frozen human Gold Sets with bootstrap 95% CIs, per-class F1, 4×4 confusion matrices, and ECE/Brier calibration.
          </p>
        </div>

        <div className="space-y-4">
          {evaluations.map((ev) => {
            const norm = normalizeEvalMetrics(ev.metrics ?? {});
            return (
              <div key={ev.id} className="rounded-lg border border-[#262633] bg-[#18181F] p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    <span className="font-semibold text-[#F5F5F7]">
                      {ev.modelVersion ? `${ev.modelVersion.name} (${ev.modelVersion.version})` : ev.modelVersionId}
                    </span>
                    <span className="text-[#717182]">on</span>
                    <span className="font-mono text-[#C4B5FD]">
                      {ev.goldSet ? `${ev.goldSet.name} v${ev.goldSet.version}` : ev.goldSetId}
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-[#717182]">
                    {new Date(ev.createdAt).toLocaleString()}
                  </span>
                </div>

                {/* Top KPI Metrics */}
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                  <div className="rounded border border-[#262633] bg-[#121216] p-2.5">
                    <div className="text-[10px] uppercase text-[#717182]">Accuracy</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-[#F5F5F7] tabular-nums">
                      {norm.accuracy !== null ? `${(norm.accuracy * 100).toFixed(1)}%` : '—'}
                    </div>
                    {norm.accuracyCi && <div className="font-mono text-[10px] text-[#717182]">95% CI {norm.accuracyCi}</div>}
                  </div>
                  <div className="rounded border border-[#262633] bg-[#121216] p-2.5">
                    <div className="text-[10px] uppercase text-[#717182]">Macro-F1</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-[#C4B5FD] tabular-nums">
                      {norm.macroF1 !== null ? norm.macroF1.toFixed(4) : '—'}
                    </div>
                    {norm.macroF1Ci && <div className="font-mono text-[10px] text-[#717182]">95% CI {norm.macroF1Ci}</div>}
                  </div>
                  <div className="rounded border border-[#262633] bg-[#121216] p-2.5">
                    <div className="text-[10px] uppercase text-[#717182]">Calibration ECE</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-sky-300 tabular-nums">
                      {norm.ece !== null ? norm.ece.toFixed(4) : '—'}
                    </div>
                  </div>
                  <div className="rounded border border-[#262633] bg-[#121216] p-2.5">
                    <div className="text-[10px] uppercase text-[#717182]">Brier Score</div>
                    <div className="mt-0.5 font-mono text-sm font-semibold text-amber-300 tabular-nums">
                      {norm.brier !== null ? norm.brier.toFixed(4) : '—'}
                    </div>
                  </div>
                </div>

                {/* Per-Class F1 */}
                {Object.keys(norm.perClass).length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {SENTIMENT_LABELS.map((cls) => {
                      const row = norm.perClass[cls];
                      if (!row) return null;
                      return (
                        <span
                          key={cls}
                          className="rounded border border-[#343446] bg-[#121216] px-2.5 py-1 font-mono text-[11px] text-[#D4D4DE]"
                        >
                          {cls}: F1={row.f1.toFixed(3)} (P={row.precision.toFixed(2)}, R={row.recall.toFixed(2)}, n={row.support})
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* 4x4 Confusion Matrix */}
                {norm.confusionMatrix && (
                  <div className="overflow-x-auto">
                    <table className="w-full max-w-md border-collapse text-left font-mono text-[11px]">
                      <thead>
                        <tr className="border-b border-[#262633] text-[#717182]">
                          <th className="py-1 pr-2">True \ Pred</th>
                          {SENTIMENT_LABELS.map((lbl) => (
                            <th key={lbl} className="px-2 py-1 text-right">
                              {lbl.slice(0, 3)}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#262633]">
                        {SENTIMENT_LABELS.map((trueLbl) => (
                          <tr key={trueLbl}>
                            <td className="py-1 pr-2 text-[#A1A1B0]">{trueLbl}</td>
                            {SENTIMENT_LABELS.map((predLbl) => (
                              <td
                                key={predLbl}
                                className={`px-2 py-1 text-right tabular-nums ${
                                  trueLbl === predLbl ? 'font-semibold text-emerald-300' : 'text-[#717182]'
                                }`}
                              >
                                {norm.confusionMatrix?.[trueLbl]?.[predLbl] ?? 0}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
          {evaluations.length === 0 && (
            <p className="text-xs text-[#717182]">
              No Gold Set evaluation runs recorded yet. Freeze a Gold Set and run a model evaluation below.
            </p>
          )}
        </div>
      </div>

      {/* Registered Sentiment Models (Preserves Active geolytics-aspect-sentiment v1.0.0 & Baseline Fallback) */}
      <div className="rounded-xl border border-[#262633] bg-[#121216] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Registered Sentiment Models</h2>
            <p className="mt-0.5 text-[11px] text-[#717182]">
              Active custom model (e.g. geolytics-aspect-sentiment v1.0.0) and pretrained baseline fallback. Promotion requires independent frozen Gold Set comparison.
            </p>
          </div>
          {isPlatformAdmin && frozenGoldSets.length > 0 && (
            <label className="inline-flex items-center gap-2 text-xs text-[#A1A1B0]">
              <span>Frozen Gold Set</span>
              <select
                value={evalGoldSetId || frozenGoldSets[0]?.id || ''}
                onChange={(e) => setEvalGoldSetId(e.target.value)}
                className="rounded-md border border-[#343446] bg-[#18181F] px-2.5 py-1 text-xs text-[#F5F5F7]"
              >
                {frozenGoldSets.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} v{g.version}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>

        {evalMsg && (
          <div role="status" className="rounded-md border border-emerald-500/25 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
            {evalMsg}
          </div>
        )}

        <div className="space-y-2.5">
          {(modelsData?.models ?? []).map((m) => (
            <div
              key={m.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#262633] bg-[#18181F] p-3.5 text-xs"
            >
              <div>
                <div className="font-semibold text-[#F5F5F7]">
                  {m.name} ({m.version}) — {m.kind}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-[#717182]">Base: {m.baseModel}</div>
              </div>
              <div className="flex items-center gap-2">
                {isPlatformAdmin && frozenGoldSets.length > 0 && (
                  <button
                    type="button"
                    disabled={evaluateModelMut.isPending}
                    onClick={() =>
                      evaluateModelMut.mutate({
                        modelId: m.id,
                        goldSetId: evalGoldSetId || frozenGoldSets[0].id,
                      })
                    }
                    className="rounded border border-[#8B5CF6]/35 bg-[#7C3AED]/15 px-2.5 py-1 text-[11px] font-semibold text-[#C4B5FD] hover:bg-[#7C3AED]/25 disabled:opacity-50"
                  >
                    Evaluate on Gold Set
                  </button>
                )}
                <span
                  className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                    m.status === 'ACTIVE'
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-[#343446] bg-[#121216] text-[#A1A1B0]'
                  }`}
                >
                  {m.status}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// Public Measurement Methodology Page
// ============================================================================

export function MethodologyPage() {
  return (
    <div className="min-h-screen bg-[#09090C] px-4 py-8 text-[#F5F5F7] sm:px-6">
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="border-b border-[#262633] pb-4">
          <Link to="/" className="text-xs font-medium text-[#A855F7] hover:text-[#C4B5FD]">
            ← Back to workspace
          </Link>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-[#F5F5F7]">
            GEOlytics Measurement Methodology &amp; Limitations
          </h1>
          <p className="mt-1.5 text-sm text-[#A1A1B0]">
            GEOlytics measures visibility via controlled provider APIs (not consumer ChatGPT, Gemini, Perplexity, or Google AI Overview apps) and strictly separates LLM benchmarks, search grounding, provider citations, model-stated URLs, and independent web search.
          </p>
        </div>

        <div className="space-y-3">
          {EVIDENCE_TYPES.map((type) => {
            const meta = EVIDENCE_METADATA[type];
            return (
              <div key={type} className="rounded-xl border border-[#262633] bg-[#121216] p-5">
                <div className="text-sm font-semibold text-[#F5F5F7]">{meta.label}</div>
                <p className="mt-1 text-xs leading-relaxed text-[#A1A1B0]">{meta.description}</p>
                <p className="mt-2 text-xs text-amber-300">{meta.disclaimer}</p>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
