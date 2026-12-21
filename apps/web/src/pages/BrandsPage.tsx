import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import { Building2, ExternalLink, Plus, Tag } from 'lucide-react';
import { GlassPanel, PageHeader } from '../components/ui/Glass';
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

  const brands = data?.brands ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Entity Configuration"
        title="Brand & Competitor Profiles"
        subtitle="Configure your primary brand, product aliases, and competitors tracked across controlled AI benchmark runs and web audits."
        actions={
          <span className="glass-subtle rounded-full px-3.5 py-1.5 font-mono text-xs tabular-nums text-[#E5DCEB]">
            {brands.length} tracked entities
          </span>
        }
      />

      <GlassPanel variant="elevated" className="p-5 sm:p-6">
        <div className="mb-4 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.09em] text-[#DFFF4F]">
          <Building2 className="h-3.5 w-3.5" />
          <span>Register Brand or Competitor</span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            createBrand.mutate();
          }}
          className="grid grid-cols-1 gap-3.5 md:grid-cols-2"
        >
          {error && (
            <div className="rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2.5 text-xs text-[#FF8FA0] md:col-span-2">
              {error}
            </div>
          )}
          <select
            aria-label="Entity kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as 'PRIMARY' | 'COMPETITOR')}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          >
            <option value="PRIMARY">Primary Brand</option>
            <option value="COMPETITOR">Competitor</option>
          </select>
          <input
            required
            placeholder="Brand name (e.g. Razorpay)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />
          <input
            required
            type="url"
            placeholder="https://example.com"
            value={websiteUrl}
            onChange={(e) => setWebsiteUrl(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />
          <input
            placeholder="Industry (e.g. Payments & FinTech)"
            value={industry}
            onChange={(e) => setIndustry(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />
          <input
            placeholder="Short product description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm md:col-span-2"
          />
          <div className="pt-1 md:col-span-2">
            <button
              type="submit"
              disabled={createBrand.isPending}
              className="btn-lime inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add {kind === 'PRIMARY' ? 'Primary Brand' : 'Competitor'}</span>
            </button>
          </div>
        </form>
      </GlassPanel>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {brands.map((b) => (
          <GlassPanel
            key={b.id}
            variant={b.kind === 'PRIMARY' ? 'elevated' : 'default'}
            interactive
            className={`p-5 ${b.kind === 'PRIMARY' ? 'border-[#DFFF4F]/25' : ''}`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold tracking-tight text-[#F5F1F7]">{b.name}</h3>
                {b.industry && <div className="mt-0.5 text-[11px] text-[#81778B]">{b.industry}</div>}
              </div>
              <span
                className={`shrink-0 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                  b.kind === 'PRIMARY'
                    ? 'border-[#DFFF4F]/40 bg-[#DFFF4F]/14 text-[#DFFF4F]'
                    : 'border-[rgba(230,210,245,0.18)] bg-[#24142C]/70 text-[#B0A7B8]'
                }`}
              >
                {b.kind}
              </span>
            </div>

            <a
              href={b.websiteUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-flex items-center gap-1 font-mono text-xs text-[#E0B3FF] hover:text-[#DFFF4F]"
            >
              <span className="truncate">{b.websiteUrl}</span>
              <ExternalLink className="h-3 w-3 shrink-0" />
            </a>

            {b.description && (
              <p className="mt-2.5 text-xs leading-relaxed text-[#B0A7B8]">{b.description}</p>
            )}

            <div className="mt-4 border-t border-[rgba(230,210,245,0.1)] pt-4">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#81778B]">
                <Tag className="h-3 w-3" />
                <span>Tracked Aliases</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {b.aliases.map((a) => (
                  <span
                    key={a.id}
                    className="rounded-full border border-[#A3339B]/35 bg-[#51245F]/35 px-2.5 py-0.5 text-[11px] font-medium text-[#E5DCEB]"
                  >
                    {a.alias}
                  </span>
                ))}
                {b.aliases.length === 0 && (
                  <span className="text-xs text-[#81778B]">No aliases registered yet</span>
                )}
              </div>
              <div className="mt-3 flex gap-2">
                <input
                  placeholder="Add product name or alias…"
                  value={aliasInputs[b.id] ?? ''}
                  onChange={(e) =>
                    setAliasInputs((prev) => ({ ...prev, [b.id]: e.target.value }))
                  }
                  className="glass-input flex-1 rounded-xl px-3 py-1.5 text-xs"
                />
                <button
                  type="button"
                  onClick={() => {
                    const alias = (aliasInputs[b.id] ?? '').trim();
                    if (!alias) return;
                    addAlias.mutate({ brandId: b.id, alias });
                    setAliasInputs((prev) => ({ ...prev, [b.id]: '' }));
                  }}
                  className="btn-glass rounded-xl px-3.5 py-1.5 text-xs font-semibold hover:border-[#DFFF4F]/45 hover:text-[#DFFF4F]"
                >
                  Add
                </button>
              </div>
            </div>
          </GlassPanel>
        ))}
        {brands.length === 0 && (
          <GlassPanel className="p-8 text-center text-xs text-[#81778B] md:col-span-2">
            No brands configured yet. Register your primary brand above to unlock benchmarks and audits.
          </GlassPanel>
        )}
      </div>
    </div>
  );
}
