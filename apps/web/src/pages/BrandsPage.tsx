import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router-dom';
import {
  Building2,
  Check,
  ExternalLink,
  Globe,
  Package,
  PauseCircle,
  Pencil,
  PlayCircle,
  Plus,
  Tag,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { GlassPanel, INDUSTRY_SUGGESTIONS, LoadingSkeleton, PageHeader } from '../components/ui/Glass';
import { apiFetch, ApiError } from '../lib/api';

interface BrandAlias {
  id: string;
  alias: string;
  aliasType: 'NAME' | 'PRODUCT' | 'ABBREVIATION' | 'MISSPELLING' | string;
  isAmbiguous: boolean;
}

interface Brand {
  id: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  primaryBrandId?: string | null;
  name: string;
  websiteUrl: string;
  industry: string;
  description: string;
  productsServices?: string[];
  monitoringActive?: boolean;
  targetCountries?: string[];
  targetAudience?: string;
  aliases: BrandAlias[];
}

function parseListInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

function parseCountriesInput(raw: string): string[] {
  const parsed = raw
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter((s) => /^[A-Z]{2}$/.test(s));
  return parsed.length > 0 ? Array.from(new Set(parsed)) : ['US'];
}

export function BrandsPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();

  const [kind, setKind] = useState<'PRIMARY' | 'COMPETITOR'>('COMPETITOR');
  const [name, setName] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [industry, setIndustry] = useState('');
  const [description, setDescription] = useState('');
  const [productsInput, setProductsInput] = useState('');
  const [targetAudience, setTargetAudience] = useState('');
  const [countriesInput, setCountriesInput] = useState('US');
  const [primaryBrandId, setPrimaryBrandId] = useState('');
  const [aliasInputs, setAliasInputs] = useState<Record<string, string>>({});
  const [aliasTypes, setAliasTypes] = useState<Record<string, string>>({});
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{
    name: string;
    websiteUrl: string;
    industry: string;
    description: string;
    productsInput: string;
    targetAudience: string;
    countriesInput: string;
    primaryBrandId: string;
  } | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () => apiFetch<{ brands: Brand[] }>(`/orgs/${orgId}/brands`),
    enabled: Boolean(orgId),
  });

  const brands = data?.brands ?? [];
  const primaryBrands = useMemo(() => brands.filter((b) => b.kind === 'PRIMARY'), [brands]);
  const competitorBrands = useMemo(() => brands.filter((b) => b.kind === 'COMPETITOR'), [brands]);
  const hasPrimary = primaryBrands.length > 0;
  const effectiveKind: 'PRIMARY' | 'COMPETITOR' = hasPrimary ? kind : 'PRIMARY';

  const createBrand = useMutation({
    mutationFn: () =>
      apiFetch(`/orgs/${orgId}/brands`, {
        method: 'POST',
        body: JSON.stringify({
          kind: effectiveKind,
          primaryBrandId:
            effectiveKind === 'COMPETITOR'
              ? primaryBrandId || primaryBrands[0]?.id || undefined
              : undefined,
          name: name.trim(),
          websiteUrl: websiteUrl.trim(),
          industry: industry.trim(),
          description: description.trim(),
          productsServices: parseListInput(productsInput),
          targetAudience: targetAudience.trim(),
          targetCountries: parseCountriesInput(countriesInput),
          monitoringActive: true,
        }),
      }),
    onSuccess: () => {
      setName('');
      setWebsiteUrl('');
      setIndustry('');
      setDescription('');
      setProductsInput('');
      setTargetAudience('');
      setCountriesInput('US');
      setError(null);
      setStatusMessage(
        `${effectiveKind === 'PRIMARY' ? 'Primary brand' : 'Competitor'} profile created.`,
      );
      void qc.invalidateQueries({ queryKey: ['brands', orgId] });
    },
    onError: (err) => {
      setStatusMessage(null);
      setError(err instanceof ApiError ? err.message : 'Failed to create brand');
    },
  });

  const updateBrand = useMutation({
    mutationFn: ({ brandId, payload }: { brandId: string; payload: Record<string, unknown> }) =>
      apiFetch(`/orgs/${orgId}/brands/${brandId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      setEditingId(null);
      setEditForm(null);
      setError(null);
      setStatusMessage('Brand profile updated.');
      void qc.invalidateQueries({ queryKey: ['brands', orgId] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to update brand'),
  });

  const deleteBrand = useMutation({
    mutationFn: (brandId: string) =>
      apiFetch(`/orgs/${orgId}/brands/${brandId}`, { method: 'DELETE' }),
    onSuccess: () => {
      setConfirmDeleteId(null);
      setError(null);
      setStatusMessage('Brand removed from active monitoring (historical observations preserved).');
      void qc.invalidateQueries({ queryKey: ['brands', orgId] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to remove brand'),
  });

  const addAlias = useMutation({
    mutationFn: ({
      brandId,
      alias,
      aliasType,
    }: {
      brandId: string;
      alias: string;
      aliasType: string;
    }) =>
      apiFetch<{ warnings?: string[] }>(`/orgs/${orgId}/brands/${brandId}/aliases`, {
        method: 'POST',
        body: JSON.stringify({ alias, aliasType }),
      }),
    onSuccess: (res) => {
      if (res.warnings?.length) {
        setStatusMessage(res.warnings.join(' '));
      }
      void qc.invalidateQueries({ queryKey: ['brands', orgId] });
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Failed to add alias'),
  });

  const removeAlias = useMutation({
    mutationFn: ({ brandId, aliasId }: { brandId: string; aliasId: string }) =>
      apiFetch(`/orgs/${orgId}/brands/${brandId}/aliases/${aliasId}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['brands', orgId] }),
  });

  const startEdit = (b: Brand) => {
    setEditingId(b.id);
    setEditForm({
      name: b.name,
      websiteUrl: b.websiteUrl,
      industry: b.industry ?? '',
      description: b.description ?? '',
      productsInput: (b.productsServices ?? []).join(', '),
      targetAudience: b.targetAudience ?? '',
      countriesInput: (b.targetCountries ?? ['US']).join(', '),
      primaryBrandId: b.primaryBrandId ?? '',
    });
  };

  const activeCount = brands.filter((b) => b.monitoringActive !== false).length;

  const renderBrandCard = (b: Brand) => {
    const isEditing = editingId === b.id && editForm;
    const isMonitored = b.monitoringActive !== false;
    const linkedPrimary = primaryBrands.find((p) => p.id === b.primaryBrandId);

    return (
      <GlassPanel
        key={b.id}
        variant={b.kind === 'PRIMARY' ? 'elevated' : 'default'}
        interactive={!isEditing}
        className={`p-5 sm:p-6 ${b.kind === 'PRIMARY' ? 'border-[#DFFF4F]/28' : ''} ${
          !isMonitored ? 'opacity-75' : ''
        }`}
      >
        {isEditing ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              updateBrand.mutate({
                brandId: b.id,
                payload: {
                  name: editForm.name.trim(),
                  websiteUrl: editForm.websiteUrl.trim(),
                  industry: editForm.industry.trim(),
                  description: editForm.description.trim(),
                  productsServices: parseListInput(editForm.productsInput),
                  targetAudience: editForm.targetAudience.trim(),
                  targetCountries: parseCountriesInput(editForm.countriesInput),
                  ...(b.kind === 'COMPETITOR'
                    ? { primaryBrandId: editForm.primaryBrandId || null }
                    : {}),
                },
              });
            }}
            className="space-y-3"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-[0.09em] text-[#DFFF4F]">
                Edit {b.kind === 'PRIMARY' ? 'Primary Brand' : 'Competitor'}
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setEditForm(null);
                }}
                className="rounded-lg p-1 text-[#81778B] hover:bg-[#31203A]/60 hover:text-[#F5F1F7]"
                aria-label="Cancel editing"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <input
                required
                value={editForm.name}
                onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
                placeholder="Brand name"
                className="glass-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                required
                type="url"
                value={editForm.websiteUrl}
                onChange={(e) => setEditForm({ ...editForm, websiteUrl: e.target.value })}
                placeholder="https://example.com"
                className="glass-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                list="geo-industry-suggestions"
                value={editForm.industry}
                onChange={(e) => setEditForm({ ...editForm, industry: e.target.value })}
                placeholder="Industry (any sector)"
                className="glass-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                value={editForm.countriesInput}
                onChange={(e) => setEditForm({ ...editForm, countriesInput: e.target.value })}
                placeholder="Target countries (e.g. US, GB, IN)"
                className="glass-input rounded-xl px-3 py-2 text-xs"
              />
              <input
                value={editForm.productsInput}
                onChange={(e) => setEditForm({ ...editForm, productsInput: e.target.value })}
                placeholder="Products & services (comma-separated)"
                className="glass-input rounded-xl px-3 py-2 text-xs sm:col-span-2"
              />
              <input
                value={editForm.targetAudience}
                onChange={(e) => setEditForm({ ...editForm, targetAudience: e.target.value })}
                placeholder="Target audience (e.g. Enterprise IT teams, SMB founders)"
                className="glass-input rounded-xl px-3 py-2 text-xs sm:col-span-2"
              />
              <textarea
                rows={2}
                value={editForm.description}
                onChange={(e) => setEditForm({ ...editForm, description: e.target.value })}
                placeholder="Concise brand positioning and offerings"
                className="glass-input rounded-xl px-3 py-2 text-xs sm:col-span-2"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  setEditForm(null);
                }}
                className="btn-glass rounded-xl px-3.5 py-1.5 text-xs"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={updateBrand.isPending}
                className="btn-lime inline-flex items-center gap-1.5 rounded-xl px-4 py-1.5 text-xs disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Save Changes</span>
              </button>
            </div>
          </form>
        ) : (
          <>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="font-display text-lg font-bold tracking-tight text-[#F5F1F7]">
                    {b.name}
                  </h3>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                      b.kind === 'PRIMARY'
                        ? 'border-[#DFFF4F]/40 bg-[#DFFF4F]/14 text-[#DFFF4F]'
                        : 'border-[rgba(230,210,245,0.18)] bg-[#24142C]/70 text-[#B0A7B8]'
                    }`}
                  >
                    {b.kind}
                  </span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                      isMonitored
                        ? 'border-[#C8F560]/35 bg-[#C8F560]/10 text-[#D9FA84]'
                        : 'border-amber-400/35 bg-amber-400/10 text-amber-200'
                    }`}
                  >
                    {isMonitored ? 'Monitoring Active' : 'Paused'}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[#81778B]">
                  <span>{b.industry || 'General / Unspecified Industry'}</span>
                  {linkedPrimary && (
                    <span className="text-[#B0A7B8]">· Competitor of {linkedPrimary.name}</span>
                  )}
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  title={isMonitored ? 'Pause monitoring' : 'Resume monitoring'}
                  aria-label={isMonitored ? `Pause monitoring for ${b.name}` : `Resume monitoring for ${b.name}`}
                  onClick={() =>
                    updateBrand.mutate({
                      brandId: b.id,
                      payload: { monitoringActive: !isMonitored },
                    })
                  }
                  className="rounded-lg p-1.5 text-[#81778B] transition-colors hover:bg-[#31203A]/60 hover:text-[#DFFF4F]"
                >
                  {isMonitored ? (
                    <PauseCircle className="h-4 w-4" />
                  ) : (
                    <PlayCircle className="h-4 w-4" />
                  )}
                </button>
                <button
                  type="button"
                  title="Edit brand profile"
                  aria-label={`Edit ${b.name}`}
                  onClick={() => startEdit(b)}
                  className="rounded-lg p-1.5 text-[#81778B] transition-colors hover:bg-[#31203A]/60 hover:text-[#F5F1F7]"
                >
                  <Pencil className="h-3.5 w-3.5" />
                </button>
                {confirmDeleteId === b.id ? (
                  <div className="flex items-center gap-1 rounded-lg border border-[#FF6B81]/35 bg-[#FF6B81]/15 px-2 py-1 text-[10px]">
                    <button
                      type="button"
                      onClick={() => deleteBrand.mutate(b.id)}
                      className="font-semibold text-[#FF8FA0] hover:underline"
                    >
                      Confirm
                    </button>
                    <span className="text-[#81778B]">/</span>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(null)}
                      className="text-[#B0A7B8] hover:text-[#F5F1F7]"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    title="Remove brand"
                    aria-label={`Remove ${b.name}`}
                    onClick={() => setConfirmDeleteId(b.id)}
                    className="rounded-lg p-1.5 text-[#81778B] transition-colors hover:bg-[#FF6B81]/15 hover:text-[#FF8FA0]"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            </div>

            <div className="mt-2.5 flex flex-wrap items-center gap-3 text-xs">
              <a
                href={b.websiteUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-[#E0B3FF] hover:text-[#DFFF4F]"
              >
                <span className="truncate">{b.websiteUrl}</span>
                <ExternalLink className="h-3 w-3 shrink-0" />
              </a>
              {(b.targetCountries?.length ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] text-[#81778B]">
                  <Globe className="h-3 w-3" />
                  {b.targetCountries?.join(', ')}
                </span>
              )}
              {b.targetAudience && (
                <span className="inline-flex items-center gap-1 text-[11px] text-[#81778B]">
                  <Users className="h-3 w-3" />
                  {b.targetAudience}
                </span>
              )}
            </div>

            {b.description && (
              <p className="mt-2.5 text-xs leading-relaxed text-[#B0A7B8]">{b.description}</p>
            )}

            {(b.productsServices?.length ?? 0) > 0 && (
              <div className="mt-3.5">
                <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#81778B]">
                  <Package className="h-3 w-3" />
                  <span>Products &amp; Services</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  {b.productsServices!.map((item) => (
                    <span
                      key={item}
                      className="rounded-full border border-[rgba(230,210,245,0.16)] bg-[#1B1422]/75 px-2.5 py-0.5 text-[11px] text-[#E5DCEB]"
                    >
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="mt-4 border-t border-[rgba(230,210,245,0.1)] pt-4">
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.1em] text-[#81778B]">
                <Tag className="h-3 w-3" />
                <span>Tracked Aliases &amp; Entity Variants</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {b.aliases.map((a) => (
                  <span
                    key={a.id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#A3339B]/35 bg-[#51245F]/35 py-0.5 pl-2.5 pr-1.5 text-[11px] font-medium text-[#E5DCEB]"
                  >
                    <span>{a.alias}</span>
                    <span className="text-[9px] uppercase text-[#B0A7B8]">{a.aliasType}</span>
                    <button
                      type="button"
                      onClick={() => removeAlias.mutate({ brandId: b.id, aliasId: a.id })}
                      aria-label={`Remove alias ${a.alias}`}
                      className="rounded-full p-0.5 text-[#B0A7B8] hover:bg-[#100D16]/60 hover:text-[#FF8FA0]"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
                {b.aliases.length === 0 && (
                  <span className="text-xs text-[#81778B]">No aliases registered yet</span>
                )}
              </div>
              <div className="mt-3 flex flex-wrap gap-2">
                <input
                  placeholder="Add product name, abbreviation, or alias…"
                  value={aliasInputs[b.id] ?? ''}
                  onChange={(e) =>
                    setAliasInputs((prev) => ({ ...prev, [b.id]: e.target.value }))
                  }
                  className="glass-input min-w-[160px] flex-1 rounded-xl px-3 py-1.5 text-xs"
                />
                <select
                  aria-label="Alias type"
                  value={aliasTypes[b.id] ?? 'PRODUCT'}
                  onChange={(e) =>
                    setAliasTypes((prev) => ({ ...prev, [b.id]: e.target.value }))
                  }
                  className="glass-input rounded-xl px-2.5 py-1.5 text-xs"
                >
                  <option value="PRODUCT">Product</option>
                  <option value="NAME">Alt Name</option>
                  <option value="ABBREVIATION">Abbreviation</option>
                  <option value="MISSPELLING">Misspelling</option>
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const alias = (aliasInputs[b.id] ?? '').trim();
                    if (!alias) return;
                    addAlias.mutate({
                      brandId: b.id,
                      alias,
                      aliasType: aliasTypes[b.id] ?? 'PRODUCT',
                    });
                    setAliasInputs((prev) => ({ ...prev, [b.id]: '' }));
                  }}
                  className="btn-glass rounded-xl px-3.5 py-1.5 text-xs font-semibold hover:border-[#DFFF4F]/45 hover:text-[#DFFF4F]"
                >
                  Add
                </button>
              </div>
            </div>
          </>
        )}
      </GlassPanel>
    );
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Industry-Agnostic Entity Registry"
        title="Brand & Competitor Profiles"
        subtitle="Configure any primary brand and up to 25 competitors across any industry — technology, SaaS, healthcare, retail, financial services, travel, education, and more. Industry is metadata, never a restriction."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <span className="glass-subtle rounded-full px-3.5 py-1.5 font-mono text-xs tabular-nums text-[#E5DCEB]">
              {activeCount} / {brands.length} actively monitored
            </span>
          </div>
        }
      />

      <datalist id="geo-industry-suggestions">
        {INDUSTRY_SUGGESTIONS.map((ind) => (
          <option key={ind} value={ind} />
        ))}
      </datalist>

      {/* Register Brand / Competitor Form */}
      <GlassPanel variant="elevated" className="p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.09em] text-[#DFFF4F]">
            <Building2 className="h-3.5 w-3.5" />
            <span>Register Any Brand or Competitor</span>
          </div>
          <span className="text-[11px] text-[#81778B]">
            Supports aliases, products &amp; services, target regions, and multi-competitor comparisons
          </span>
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
          {statusMessage && (
            <div className="rounded-xl border border-[#C8F560]/35 bg-[#C8F560]/12 px-3.5 py-2.5 text-xs text-[#D9FA84] md:col-span-2">
              {statusMessage}
            </div>
          )}

          <select
            aria-label="Entity kind"
            value={effectiveKind}
            onChange={(e) => setKind(e.target.value as 'PRIMARY' | 'COMPETITOR')}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          >
            <option value="PRIMARY" disabled={hasPrimary}>
              Primary Brand {hasPrimary ? '(Already configured)' : ''}
            </option>
            <option value="COMPETITOR">Competitor</option>
          </select>

          <input
            required
            placeholder="Brand name (e.g. Acme Cloud, Linear, Mayo Clinic)"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />

          <input
            required
            type="url"
            placeholder="Official website (e.g. https://acme.io)"
            value={websiteUrl}
            onChange={(e) => setWebsiteUrl(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />

          <input
            list="geo-industry-suggestions"
            placeholder="Industry metadata (e.g. Technology & SaaS, Healthcare, Retail)"
            value={industry}
            onChange={(e) => setIndustry(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />

          <input
            placeholder="Products & services (comma-separated, e.g. Cloud CRM, Analytics API)"
            value={productsInput}
            onChange={(e) => setProductsInput(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />

          <input
            placeholder="Target countries (ISO-2, comma-separated, e.g. US, GB, IN)"
            value={countriesInput}
            onChange={(e) => setCountriesInput(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />

          <input
            placeholder="Target audience (e.g. Enterprise engineering teams, Retail shoppers)"
            value={targetAudience}
            onChange={(e) => setTargetAudience(e.target.value)}
            className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
          />

          {effectiveKind === 'COMPETITOR' && primaryBrands.length > 0 ? (
            <select
              aria-label="Link to primary brand"
              value={primaryBrandId || primaryBrands[0]?.id || ''}
              onChange={(e) => setPrimaryBrandId(e.target.value)}
              className="glass-input rounded-xl px-3.5 py-2.5 text-sm"
            >
              {primaryBrands.map((pb) => (
                <option key={pb.id} value={pb.id}>
                  Competitor of: {pb.name}
                </option>
              ))}
            </select>
          ) : (
            <div className="hidden md:block" />
          )}

          <input
            placeholder="Short brand positioning & description (used in Content Studio & entity context)"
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
              <span>Add {effectiveKind === 'PRIMARY' ? 'Primary Brand' : 'Competitor'}</span>
            </button>
          </div>
        </form>
      </GlassPanel>

      {isLoading ? (
        <LoadingSkeleton rows={2} />
      ) : (
        <div className="space-y-6">
          {primaryBrands.length > 0 && (
            <section className="space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-[0.11em] text-[#DFFF4F]">
                Primary Brand
              </div>
              <div className="grid grid-cols-1 gap-4">{primaryBrands.map(renderBrandCard)}</div>
            </section>
          )}

          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-[0.11em] text-[#B0A7B8]">
                Tracked Competitors ({competitorBrands.length})
              </span>
            </div>
            {competitorBrands.length > 0 ? (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {competitorBrands.map(renderBrandCard)}
              </div>
            ) : (
              <GlassPanel className="p-8 text-center text-xs text-[#81778B]">
                No competitors registered yet. Add competitors above to unlock share-of-voice, aspect sentiment comparisons, and prompt-gap opportunities.
              </GlassPanel>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
