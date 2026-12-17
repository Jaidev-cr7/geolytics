import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { apiFetch, ApiError } from '../lib/api';

interface Brand {
  id: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  name: string;
  websiteUrl: string;
  industry: string;
  description: string;
  aliases: Array<{ id: string; alias: string; aliasType: string; isAmbiguous: boolean }>;
}

export function BrandsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();
  const [kind, setKind] = useState<'PRIMARY' | 'COMPETITOR'>('PRIMARY');
  const [name, setName] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [industry, setIndustry] = useState('');
  const [description, setDescription] = useState('');
  const [aliasInputs, setAliasInputs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const { data } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () => apiFetch<{ brands: Brand[] }>(`/orgs/${orgId}/brands`),
    enabled: Boolean(orgId),
  });

  const createBrand = useMutation({
    mutationFn: () =>
      apiFetch(`/orgs/${orgId}/brands`, {
        method: 'POST',
        body: JSON.stringify({ kind, name, websiteUrl, industry, description }),
      }),
    onSuccess: () => {
      setName('');
      setWebsiteUrl('');
      setIndustry('');
      setDescription('');
      setError(null);
      void qc.invalidateQueries({ queryKey: ['brands', orgId] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to create brand'),
  });

  const addAlias = useMutation({
    mutationFn: ({ brandId, alias }: { brandId: string; alias: string }) =>
      apiFetch(`/orgs/${orgId}/brands/${brandId}/aliases`, {
        method: 'POST',
        body: JSON.stringify({ alias, aliasType: 'PRODUCT' }),
      }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['brands', orgId] }),
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Brand &amp; Competitor Profiles</h1>
        <p className="text-sm text-slate-500">
          Configure your primary brand, product aliases, and competitors tracked across benchmark runs.
        </p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          createBrand.mutate();
        }}
        className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-5 md:grid-cols-2"
      >
        {error && (
          <div className="md:col-span-2 rounded bg-red-50 p-2.5 text-sm text-red-700">{error}</div>
        )}
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as 'PRIMARY' | 'COMPETITOR')}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        >
          <option value="PRIMARY">Primary Brand</option>
          <option value="COMPETITOR">Competitor</option>
        </select>
        <input
          required
          placeholder="Brand name (e.g. AcmeCloud)"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          required
          type="url"
          placeholder="https://example.com"
          value={websiteUrl}
          onChange={(e) => setWebsiteUrl(e.target.value)}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          placeholder="Industry (e.g. B2B SaaS)"
          value={industry}
          onChange={(e) => setIndustry(e.target.value)}
          className="rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
        <input
          placeholder="Short description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          className="md:col-span-2 rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
        <div>
          <button
            type="submit"
            disabled={createBrand.isPending}
            className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-700"
          >
            Add {kind === 'PRIMARY' ? 'Primary Brand' : 'Competitor'}
          </button>
        </div>
      </form>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {(data?.brands ?? []).map((b) => (
          <div key={b.id} className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-semibold text-slate-900">{b.name}</h3>
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  b.kind === 'PRIMARY'
                    ? 'bg-indigo-100 text-indigo-800'
                    : 'bg-slate-100 text-slate-700'
                }`}
              >
                {b.kind}
              </span>
            </div>
            <p className="mt-1 text-xs text-slate-500">{b.websiteUrl}</p>
            {b.description && <p className="mt-2 text-sm text-slate-700">{b.description}</p>}

            <div className="mt-4">
              <div className="text-xs font-semibold uppercase text-slate-400">Aliases</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {b.aliases.map((a) => (
                  <span
                    key={a.id}
                    className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700"
                  >
                    {a.alias}
                  </span>
                ))}
                {b.aliases.length === 0 && (
                  <span className="text-xs text-slate-400">No aliases yet</span>
                )}
              </div>
              <div className="mt-3 flex gap-2">
                <input
                  placeholder="Add alias or product name"
                  value={aliasInputs[b.id] ?? ''}
                  onChange={(e) =>
                    setAliasInputs((prev) => ({ ...prev, [b.id]: e.target.value }))
                  }
                  className="flex-1 rounded border border-slate-300 px-2.5 py-1 text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    const alias = (aliasInputs[b.id] ?? '').trim();
                    if (!alias) return;
                    addAlias.mutate({ brandId: b.id, alias });
                    setAliasInputs((prev) => ({ ...prev, [b.id]: '' }));
                  }}
                  className="rounded bg-slate-900 px-3 py-1 text-xs font-medium text-white"
                >
                  Add
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
