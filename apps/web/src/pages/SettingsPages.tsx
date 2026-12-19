import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { EVIDENCE_METADATA, EVIDENCE_TYPES } from '@geolytics/shared';
import { apiFetch } from '../lib/api';

export function ProvidersSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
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
    enabled: Boolean(orgId),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Providers &amp; Zero-Cost Quotas</h1>
        <p className="text-sm text-slate-500">
          API credentials are stored server-side only and never exposed to the browser.
        </p>
      </div>

      {data && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-semibold text-slate-900">OpenRouter (Free Tier)</h2>
            <p className="mt-1 text-xs text-slate-500">
              Mode: {data.providerMode} · Key configured: {data.openrouterConfigured ? 'Yes' : 'No'}
            </p>
            <div className="mt-3 text-sm">
              Daily usage: <strong>{data.budgets.openrouter.usedToday}</strong> /{' '}
              {data.budgets.openrouter.dailyLimit} requests ({data.budgets.openrouter.remainingToday} remaining)
            </div>
            <div className="mt-1 text-xs text-slate-500">
              Reserve split: {data.budgets.openrouter.benchmarkReserve} benchmark /{' '}
              {data.budgets.openrouter.generationReserve} content generation
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="font-semibold text-slate-900">Tavily (Researcher Free Plan)</h2>
            <p className="mt-1 text-xs text-slate-500">
              Key configured: {data.tavilyConfigured ? 'Yes' : 'No'} · 24h result cache active
            </p>
            <div className="mt-3 text-sm">
              Monthly credits: <strong>{data.budgets.tavily.usedThisMonth}</strong> /{' '}
              {data.budgets.tavily.monthlyLimit} ({data.budgets.tavily.remainingThisMonth} remaining)
            </div>
            <div className="mt-1 text-xs text-slate-500">
              Daily soft cap: {data.budgets.tavily.usedToday} / {data.budgets.tavily.dailyLimit}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function MlSettingsPage() {
  const { orgId } = useParams<{ orgId: string }>();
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
    enabled: Boolean(orgId),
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
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">ML Models &amp; Annotation Export</h1>
        <p className="text-sm text-slate-500">
          Export real brand-mention sentences for manual labelling, train in Google Colab with <code>geolytics_ml_training.zip</code>, and import validated safetensors artifacts.
        </p>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="font-semibold text-slate-900">Export Sentiment Annotation CSV</h2>
            <p className="text-xs text-slate-500">
              Stratified across brands with uncertainty oversampling; label column left empty for human annotation.
            </p>
          </div>
          <button
            type="button"
            disabled={exportCsv.isPending}
            onClick={() => exportCsv.mutate()}
            className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Export CSV
          </button>
        </div>
        {exportedCount !== null && (
          <p className="mt-2 text-xs text-emerald-700">
            Exported {exportedCount} brand-mention rows for manual annotation.
          </p>
        )}
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <h2 className="mb-3 font-semibold text-slate-900">Registered Sentiment Models</h2>
        <div className="space-y-2">
          {(data?.models ?? []).map((m) => (
            <div key={m.id} className="flex items-center justify-between rounded border border-slate-100 p-3 text-sm">
              <div>
                <div className="font-medium text-slate-900">
                  {m.name} ({m.version}) — {m.kind}
                </div>
                <div className="text-xs text-slate-500">Base: {m.baseModel}</div>
              </div>
              <span
                className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                  m.status === 'ACTIVE'
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                    : 'border-[#27272E] bg-[#18181C] text-[#A1A1AA]'
                }`}
              >
                {m.status}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function MethodologyPage() {
  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div>
        <Link to="/" className="text-xs font-medium text-[#A78BFA] hover:text-[#C4B5FD]">
          ← Back to workspace
        </Link>
        <h1 className="mt-2 text-2xl font-bold text-slate-900">GEOlytics Measurement Methodology &amp; Limitations</h1>
      </div>
      <p className="text-sm text-slate-600">
        GEOlytics strictly separates controlled LLM benchmark observations from independent web-search evidence. It never fabricates AI citations, consumer search rankings, or search-volume numbers.
      </p>

      <div className="space-y-3">
        {EVIDENCE_TYPES.map((type) => {
          const meta = EVIDENCE_METADATA[type];
          return (
            <div key={type} className="rounded-lg border border-slate-200 bg-white p-4">
              <div className="font-semibold text-slate-900">{meta.label}</div>
              <p className="mt-1 text-sm text-slate-600">{meta.description}</p>
              <p className="mt-1 text-xs text-amber-800">{meta.disclaimer}</p>
            </div>
          );
        })}
      </div>
    </div>
  );
}
