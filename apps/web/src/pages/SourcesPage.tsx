import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { ChevronLeft, ChevronRight, Search } from 'lucide-react';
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
  providerCitationDomains?: {
    evidenceType: 'PROVIDER_CITATION';
    n: number;
    items: Array<{ domain: string; count: number }>;
  };
  modelStatedDomains: {
    evidenceType: 'MODEL_STATED_URL';
    n: number;
    items: Array<{ domain: string; count: number }>;
  };
}

const PAGE_SIZE = 20;

export function SourcesPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);

  const { data, isLoading } = useQuery({
    queryKey: ['domains', orgId],
    queryFn: () => apiFetch<DomainsResponse>(`/orgs/${orgId}/analytics/domains`),
    enabled: Boolean(orgId),
  });

  const filteredDomains = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    const items = data?.webSearchDomains.items ?? [];
    if (!q) return items;
    return items.filter(
      (d) =>
        d.domain.toLowerCase().includes(q) ||
        d.category.toLowerCase().includes(q) ||
        d.ownership.toLowerCase().includes(q),
    );
  }, [data, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredDomains.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredDomains.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  return (
    <div className="space-y-6">
      <div className="border-b border-[#262633] pb-4">
        <h1 className="text-xl font-semibold tracking-tight text-[#F5F5F7]">Source &amp; Domain Intelligence</h1>
        <p className="mt-1 text-xs text-[#A1A1B0]">
          Independent Tavily web search domains are strictly separated from provider citations and unverified URLs written by LLMs.
        </p>
      </div>

      {/* Tavily Web Search Domains */}
      <div className="overflow-hidden rounded-xl border border-[#262633] bg-[#121216]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#262633] px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Independent Web Search Domains</h2>
            <EvidenceBadge type="WEB_SEARCH" />
            <SampleSize n={data?.webSearchDomains.n ?? 0} unit="results" />
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#717182]" />
            <input
              id="sources-search"
              name="sourcesSearch"
              type="search"
              aria-label="Filter web domains"
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
                setPage(1);
              }}
              placeholder="Filter domain or category…"
              className="w-full rounded-md border border-[#343446] bg-[#18181F] py-1.5 pl-8 pr-3 text-xs text-[#F5F5F7]"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#262633] bg-[#18181F] text-[11px] uppercase tracking-wider text-[#717182]">
              <tr>
                <th className="px-5 py-2.5 font-medium">Domain</th>
                <th className="px-4 py-2.5 font-medium">Category</th>
                <th className="px-4 py-2.5 font-medium">Ownership</th>
                <th className="px-4 py-2.5 text-right font-medium">Mentions</th>
                <th className="px-4 py-2.5 text-right font-medium">Mean Rank</th>
                <th className="px-5 py-2.5 text-right font-medium">Share</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#262633]">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-[#717182]">
                    Loading domain breakdown…
                  </td>
                </tr>
              ) : (
                pageRows.map((d) => (
                  <tr key={d.domain} className="transition-colors hover:bg-[#18181F]">
                    <td className="px-5 py-2.5 font-medium text-[#F5F5F7]">{d.domain}</td>
                    <td className="px-4 py-2.5 text-[#A1A1B0]">{d.category}</td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                          d.ownership === 'OWNED'
                            ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                            : d.ownership === 'COMPETITOR'
                              ? 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                              : 'border-[#343446] bg-[#18181F] text-[#A1A1B0]'
                        }`}
                      >
                        {d.ownership}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#D4D4DE]">{d.count}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-[#A1A1B0]">
                      {d.meanRank.toFixed(1)}
                    </td>
                    <td className="px-5 py-2.5 text-right font-mono tabular-nums text-[#F5F5F7]">
                      {(d.share * 100).toFixed(1)}%
                    </td>
                  </tr>
                ))
              )}
              {!isLoading && pageRows.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-[#717182]">
                    No web search domains match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {filteredDomains.length > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-[#262633] px-5 py-3 text-xs text-[#A1A1B0]">
            <span className="font-mono tabular-nums">
              Showing {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filteredDomains.length)} of{' '}
              {filteredDomains.length} domains
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={safePage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-md border border-[#262633] bg-[#18181F] px-2.5 py-1 hover:bg-[#20202A] disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                <span>Prev</span>
              </button>
              <span className="font-mono tabular-nums">
                {safePage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={safePage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-md border border-[#262633] bg-[#18181F] px-2.5 py-1 hover:bg-[#20202A] disabled:opacity-40"
              >
                <span>Next</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Separate Provider Citations & Model-Stated URLs */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Provider-Returned Citations</h2>
            <div className="flex items-center gap-2">
              <EvidenceBadge type="PROVIDER_CITATION" />
              <SampleSize n={data?.providerCitationDomains?.n ?? 0} min={1} unit="URLs" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {(data?.providerCitationDomains?.items ?? []).map((d) => (
              <span
                key={d.domain}
                className="rounded border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs text-emerald-300"
              >
                {d.domain} ({d.count})
              </span>
            ))}
            {(data?.providerCitationDomains?.items ?? []).length === 0 && (
              <span className="text-xs text-[#717182]">No provider-returned citation objects recorded yet.</span>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-[#262633] bg-[#121216] p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-[#F5F5F7]">Model-Stated Domains (Unverified)</h2>
            <div className="flex items-center gap-2">
              <EvidenceBadge type="MODEL_STATED_URL" />
              <SampleSize n={data?.modelStatedDomains.n ?? 0} min={1} unit="URLs" />
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {(data?.modelStatedDomains.items ?? []).map((d) => (
              <span
                key={d.domain}
                className="rounded border border-amber-500/25 bg-amber-500/10 px-2.5 py-1 font-mono text-xs text-amber-300"
              >
                {d.domain} ({d.count})
              </span>
            ))}
            {(data?.modelStatedDomains.items ?? []).length === 0 && (
              <span className="text-xs text-[#717182]">No model-stated URLs extracted yet.</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
