import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import { EvidenceBadge } from '../components/EvidenceBadge';
import { apiFetch } from '../lib/api';

interface RunBatch {
  id: string;
  status: string;
  trigger: string;
  counts: {
    llmTotal?: number;
    llmSucceeded?: number;
    llmFailed?: number;
    searchTotal?: number;
    searchSucceeded?: number;
    searchFailed?: number;
  };
  createdAt: string;
}

export function RunsListPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { data } = useQuery({
    queryKey: ['runs', orgId],
    queryFn: () => apiFetch<{ batches: RunBatch[] }>(`/orgs/${orgId}/runs`),
    enabled: Boolean(orgId),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Benchmark Runs</h1>
        <p className="text-sm text-slate-500">
          OpenRouter LLM executions and independent Tavily web searches run and fail independently.
        </p>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-4 py-3">Run ID</th>
              <th className="px-4 py-3">Status</th>
              <th className="px-4 py-3">OpenRouter LLM</th>
              <th className="px-4 py-3">Tavily Search</th>
              <th className="px-4 py-3">Created</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(data?.batches ?? []).map((b) => (
              <tr key={b.id} className="hover:bg-slate-50">
                <td className="px-4 py-3">
                  <Link
                    to={`/app/${orgId}/runs/${b.id}`}
                    className="font-mono text-xs text-indigo-600 hover:underline"
                  >
                    {b.id.slice(0, 8)}…
                  </Link>
                </td>
                <td className="px-4 py-3">
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium">
                    {b.status}
                  </span>
                </td>
                <td className="px-4 py-3 text-xs">
                  {b.counts.llmSucceeded ?? 0}/{b.counts.llmTotal ?? 0} ok
                </td>
                <td className="px-4 py-3 text-xs">
                  {b.counts.searchSucceeded ?? 0}/{b.counts.searchTotal ?? 0} ok
                </td>
                <td className="px-4 py-3 text-xs text-slate-500">
                  {new Date(b.createdAt).toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function RunDetailPage() {
  const { orgId, batchId } = useParams<{ orgId: string; batchId: string }>();
  const { data } = useQuery({
    queryKey: ['run-detail', orgId, batchId],
    queryFn: () =>
      apiFetch<{
        batch: RunBatch & {
          providerRuns: Array<{
            id: string;
            status: string;
            errorKind: string | null;
            prompt: { id: string; text: string };
            llmModel: { displayName: string; modelIdentifier: string };
            aiResponse: { id: string; analysisStatus: string; latencyMs: number } | null;
          }>;
          searchRuns: Array<{
            id: string;
            status: string;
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

  const batch = data?.batch;
  if (!batch) return <div className="text-sm text-slate-500">Loading run details…</div>;

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Run Batch {batch.id.slice(0, 8)}</h1>
          <p className="text-sm text-slate-500">Status: {batch.status}</p>
        </div>
        <Link to={`/app/${orgId}/runs`} className="text-sm text-indigo-600 hover:underline">
          ← All runs
        </Link>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">OpenRouter LLM Observations</h2>
          <EvidenceBadge type="LLM_BENCHMARK" />
        </div>
        <div className="space-y-2">
          {batch.providerRuns.map((pr) => (
            <div key={pr.id} className="flex items-center justify-between rounded border border-slate-100 p-3 text-sm">
              <div>
                <div className="font-medium text-slate-900">{pr.prompt.text}</div>
                <div className="text-xs text-slate-500">
                  {pr.llmModel.modelIdentifier} · {pr.status}
                  {pr.errorKind ? ` (${pr.errorKind})` : ''}
                </div>
              </div>
              {pr.aiResponse ? (
                <Link
                  to={`/app/${orgId}/responses/${pr.aiResponse.id}`}
                  className="rounded bg-indigo-50 px-3 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                >
                  Inspect Response →
                </Link>
              ) : (
                <span className="text-xs text-slate-400">No response</span>
              )}
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-xl border border-sky-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">Independent Tavily Web Searches</h2>
          <EvidenceBadge type="WEB_SEARCH" />
        </div>
        <div className="space-y-2">
          {batch.searchRuns.map((sr) => (
            <div key={sr.id} className="flex items-center justify-between rounded border border-slate-100 p-3 text-sm">
              <div>
                <div className="font-medium text-slate-900">{sr.prompt.text}</div>
                <div className="text-xs text-slate-500">
                  {sr.status} · {sr._count.results} results {sr.cacheHit ? '· cache hit (0 credits)' : ''}
                  {sr.errorKind ? ` · ${sr.errorKind}` : ''}
                </div>
              </div>
            </div>
          ))}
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
          servedModel: string;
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

  if (!data) return <div className="text-sm text-slate-500">Loading response…</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold text-slate-900">{data.response.prompt.text}</h1>
          <p className="text-xs text-slate-500">
            Served model: {data.response.servedModel} · Format: {data.response.features?.answerFormat ?? '—'} ·{' '}
            {data.response.latencyMs} ms
          </p>
        </div>
        <EvidenceBadge type="LLM_BENCHMARK" model={data.response.servedModel} />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="mb-2 text-sm font-semibold text-slate-700">Normalized Answer</h2>
            <pre className="whitespace-pre-wrap font-sans text-sm leading-relaxed text-slate-800">
              {data.response.textPlain}
            </pre>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h2 className="mb-3 text-sm font-semibold text-slate-700">
              Extracted Brand &amp; Competitor Mentions ({data.response.mentions.length})
            </h2>
            <div className="space-y-2">
              {data.response.mentions.map((m) => (
                <div key={m.id} className="rounded border border-slate-100 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-slate-900">
                      {m.brand.name} ({m.brand.kind}) — matched &ldquo;{m.matchedText}&rdquo;
                    </span>
                    <span className="text-slate-500">
                      {m.matchType} · conf {m.confidence.toFixed(2)}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {m.predictions.map((p, idx) => (
                      <span
                        key={idx}
                        className="rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700"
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

        {/* Three strictly separated source sections */}
        <div className="space-y-4">
          <div className="rounded-xl border border-emerald-200 bg-white p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase text-slate-700">Provider Citations</h3>
              <EvidenceBadge type="PROVIDER_CITATION" />
            </div>
            {data.sources.providerCitations.items.length === 0 ? (
              <p className="text-xs text-slate-500">No citations returned by this model.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {data.sources.providerCitations.items.map((c) => (
                  <li key={c.id} className="truncate text-emerald-700">{c.url}</li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-amber-200 bg-white p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase text-slate-700">Model-Stated URLs</h3>
              <EvidenceBadge type="MODEL_STATED_URL" />
            </div>
            {data.sources.modelStatedUrls.items.length === 0 ? (
              <p className="text-xs text-slate-500">No URLs written inside answer text.</p>
            ) : (
              <ul className="space-y-1 text-xs">
                {data.sources.modelStatedUrls.items.map((c) => (
                  <li key={c.id} className="break-all text-amber-900">
                    {c.url} <span className="text-[11px] text-amber-700">(unverified)</span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="rounded-xl border border-sky-200 bg-white p-4">
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase text-slate-700">Independent Web Search</h3>
              <EvidenceBadge type="WEB_SEARCH" />
            </div>
            {data.sources.webSearchEvidence.items.length === 0 ? (
              <p className="text-xs text-slate-500">No Tavily search results for this run.</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {data.sources.webSearchEvidence.items.map((r) => (
                  <li key={r.id} className="rounded bg-slate-50 p-2">
                    <div className="font-medium text-slate-900">
                      #{r.rank} {r.webSource.domain} ({r.ownership})
                    </div>
                    <div className="text-slate-600">{r.webSource.title}</div>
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
