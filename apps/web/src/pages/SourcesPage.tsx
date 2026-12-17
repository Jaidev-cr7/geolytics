import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { EvidenceBadge, SampleSize } from '../components/EvidenceBadge';
import { apiFetch } from '../lib/api';

interface DomainsResponse {
  webSearchDomains: {
    evidenceType: 'WEB_SEARCH';
    n: number;
    items: Array<{
      domain: string;
      count: number;
      share: number;
      meanRank: number;
      promptCount: number;
      category: string;
      ownership: string;
    }>;
  };
  modelStatedDomains: {
    evidenceType: 'MODEL_STATED_URL';
    n: number;
    items: Array<{ domain: string; count: number }>;
  };
}

export function SourcesPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const { data } = useQuery({
    queryKey: ['domains', orgId],
    queryFn: () => apiFetch<DomainsResponse>(`/orgs/${orgId}/analytics/domains`),
    enabled: Boolean(orgId),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Source &amp; Domain Intelligence</h1>
        <p className="text-sm text-slate-500">
          Independent Tavily web search domains are never merged with unverified URLs written by LLMs.
        </p>
      </div>

      <div className="rounded-xl border border-sky-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">Independent Web Search Domains (Tavily)</h2>
          <div className="flex items-center gap-2">
            <EvidenceBadge type="WEB_SEARCH" />
            <SampleSize n={data?.webSearchDomains.n ?? 0} unit="results" />
          </div>
        </div>
        <table className="min-w-full divide-y divide-slate-200 text-sm">
          <thead className="bg-slate-50 text-left text-xs font-semibold uppercase text-slate-500">
            <tr>
              <th className="px-3 py-2">Domain</th>
              <th className="px-3 py-2">Category</th>
              <th className="px-3 py-2">Ownership</th>
              <th className="px-3 py-2">Mean Rank</th>
              <th className="px-3 py-2">Share</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(data?.webSearchDomains.items ?? []).map((d) => (
              <tr key={d.domain}>
                <td className="px-3 py-2 font-medium text-slate-900">{d.domain}</td>
                <td className="px-3 py-2 text-xs text-slate-600">{d.category}</td>
                <td className="px-3 py-2 text-xs">{d.ownership}</td>
                <td className="px-3 py-2 text-xs">{d.meanRank}</td>
                <td className="px-3 py-2 text-xs">{Math.round(d.share * 100)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="rounded-xl border border-amber-200 bg-white p-5">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-semibold text-slate-900">Model-Stated Domains (Unverified)</h2>
          <div className="flex items-center gap-2">
            <EvidenceBadge type="MODEL_STATED_URL" />
            <SampleSize n={data?.modelStatedDomains.n ?? 0} unit="URLs" />
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {(data?.modelStatedDomains.items ?? []).map((d) => (
            <span key={d.domain} className="rounded bg-amber-50 px-2.5 py-1 text-xs text-amber-900">
              {d.domain} ({d.count})
            </span>
          ))}
          {(data?.modelStatedDomains.items ?? []).length === 0 && (
            <span className="text-xs text-slate-500">No model-stated URLs extracted yet.</span>
          )}
        </div>
      </div>
    </div>
  );
}
