import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { EVIDENCE_METADATA, EVIDENCE_TYPES } from '@geolytics/shared';
import { apiFetch } from '../lib/api';
import { useAuth } from '../lib/auth-context';

function PlatformAdminGate({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  if (!session?.user.isPlatformAdmin) {
    return (
      <div className="rounded-xl border border-[#F43F5E]/30 bg-[#121216] p-6">
        <h1 className="text-base font-semibold text-[#F5F5F7]">Platform Administrator Access Required</h1>
        <p className="mt-1.5 text-xs text-[#A1A1B0]">
          System provider quotas, ML model registry administration, and annotation exports are restricted to platform administrators and enforced server-side.
        </p>
      </div>
    );
  }
  return <>{children}</>;
}

export function ProvidersSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { session } = useAuth();
  const { data } = useQuery({
    queryKey: ['provider-status', orgId],
    queryFn: () =>
      apiFetch<{
        providerMode: string;
        zeroCostDefault: boolean;
        openrouterConfigured: boolean;
        tavilyConfigured: boolean;
        budgets: {
          openrouter: {
            dailyLimit: number;
            usedToday: number;
            remainingToday: number;
            benchmarkReserve: number;
            generationReserve: number;
          };
          tavily: {
            monthlyLimit: number;
            usedThisMonth: number;
            remainingThisMonth: number;
            dailyLimit: number;
            usedToday: number;
          };
        };
      }>(`/orgs/${orgId}/providers/status`),
    enabled: Boolean(orgId && session?.user.isPlatformAdmin),
  });

  return (
    <PlatformAdminGate>
      <div className="space-y-6">
        <div className="border-b border-[#262633] pb-4">
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">
            Providers &amp; Zero-Cost Quotas
          </h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Platform-admin view. API credentials are stored server-side only and never exposed to the browser.
          </p>
        </div>

        {data && (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
              <h2 className="text-sm font-semibold text-[#F5F5F7]">OpenRouter (Free Tier)</h2>
              <p className="mt-1 text-xs text-[#717182]">
                Mode: {data.providerMode} · Key configured: {data.openrouterConfigured ? 'Yes' : 'No'}
              </p>
              <div className="mt-3 text-xs text-[#D4D4DE] tabular-nums">
                Daily usage: <strong className="font-mono text-[#F5F5F7]">{data.budgets.openrouter.usedToday}</strong> /{' '}
                {data.budgets.openrouter.dailyLimit} requests ({data.budgets.openrouter.remainingToday} remaining)
              </div>
              <div className="mt-1 text-xs text-[#717182]">
                Reserve split: {data.budgets.openrouter.benchmarkReserve} benchmark /{' '}
                {data.budgets.openrouter.generationReserve} content generation
              </div>
            </div>

            <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Tavily (Researcher Free Plan)</h2>
              <p className="mt-1 text-xs text-[#717182]">
                Key configured: {data.tavilyConfigured ? 'Yes' : 'No'} · 24h result cache active
              </p>
              <div className="mt-3 text-xs text-[#D4D4DE] tabular-nums">
                Monthly credits:{' '}
                <strong className="font-mono text-[#F5F5F7]">{data.budgets.tavily.usedThisMonth}</strong> /{' '}
                {data.budgets.tavily.monthlyLimit} ({data.budgets.tavily.remainingThisMonth} remaining)
              </div>
              <div className="mt-1 text-xs text-[#717182]">
                Daily soft cap: {data.budgets.tavily.usedToday} / {data.budgets.tavily.dailyLimit}
              </div>
            </div>
          </div>
        )}
      </div>
    </PlatformAdminGate>
  );
}

export function MlSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { session } = useAuth();
  const [exportedCount, setExportedCount] = useState<number | null>(null);

  const { data } = useQuery({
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
    enabled: Boolean(orgId && session?.user.isPlatformAdmin),
  });

  const exportCsv = useMutation({
    mutationFn: () =>
      apiFetch<{ exportRecord: { sampleCount: number }; csv: string }>(
        `/orgs/${orgId}/annotations/export`,
        { method: 'POST', body: JSON.stringify({ targetCount: 400, includeSearchSnippets: false }) },
      ),
    onSuccess: (res) => {
      setExportedCount(res.exportRecord.sampleCount);
      const blob = new Blob([res.csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'geolytics_annotations_export.csv';
      a.click();
      URL.revokeObjectURL(url);
    },
  });

  return (
    <PlatformAdminGate>
      <div className="space-y-6">
        <div className="border-b border-[#262633] pb-4">
          <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">
            ML Models &amp; Annotation Export
          </h1>
          <p className="mt-1 text-xs text-[#A1A1B0]">
            Platform-admin view. Export real brand-mention sentences for labelling and manage validated safetensors sentiment models.
          </p>
        </div>

        <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F5F5F7]">Export Sentiment Annotation CSV</h2>
              <p className="mt-0.5 text-xs text-[#717182]">
                Stratified across brands with uncertainty oversampling; label column left empty for manual annotation.
              </p>
            </div>
            <button
              type="button"
              disabled={exportCsv.isPending}
              onClick={() => exportCsv.mutate()}
              className="rounded-md bg-[#7C3AED] px-4 py-2 text-xs font-semibold text-white hover:bg-[#6D28D9] disabled:opacity-50"
            >
              Export CSV
            </button>
          </div>
          {exportedCount !== null && (
            <p role="status" className="mt-2 text-xs text-emerald-300">
              Exported {exportedCount} brand-mention rows for manual annotation.
            </p>
          )}
        </div>

        <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
          <h2 className="mb-3 text-sm font-semibold text-[#F5F5F7]">Registered Sentiment Models</h2>
          <div className="space-y-2.5">
            {(data?.models ?? []).map((m) => (
              <div
                key={m.id}
                className="flex items-center justify-between rounded-lg border border-[#262633] bg-[#18181F] p-3.5 text-xs"
              >
                <div>
                  <div className="font-semibold text-[#F5F5F7]">
                    {m.name} ({m.version}) — {m.kind}
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] text-[#717182]">Base: {m.baseModel}</div>
                </div>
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
            ))}
          </div>
        </div>
      </div>
    </PlatformAdminGate>
  );
}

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
            GEOlytics strictly separates controlled LLM benchmark observations from independent web-search evidence. It never fabricates AI citations, consumer search rankings, or search-volume numbers.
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
