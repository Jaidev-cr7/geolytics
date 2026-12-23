import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  ExternalLink,
  FileText,
  Plus,
  Sparkles,
} from 'lucide-react';
import { GlassPanel, LoadingSkeleton, PageHeader } from '../components/ui/Glass';
import { apiFetch, ApiError } from '../lib/api';

interface Brief {
  id: string;
  title: string;
  status: string;
  evidencePack: {
    promptText?: string;
    brandName?: string;
    brandMetadata?: {
      industry?: string;
      websiteUrl?: string;
      description?: string;
      productsServices?: string[];
      targetAudience?: string;
    };
    competitorsMentioned?: string[];
    sources?: Array<{ sourceId: string; url: string; title: string; domain: string }>;
  };
  versions: Array<{
    versionNo: number;
    content: Record<string, unknown>;
    generationModel: string | null;
    validationWarnings: string[];
  }>;
}

interface BrandOption {
  id: string;
  name: string;
  kind: 'PRIMARY' | 'COMPETITOR';
  industry?: string;
}

function renderContentValue(val: unknown): React.ReactNode {
  if (typeof val === 'string') {
    return <p className="whitespace-pre-wrap text-xs leading-relaxed text-[#E5DCEB]">{val}</p>;
  }
  if (Array.isArray(val)) {
    return (
      <ul className="space-y-1.5 text-xs text-[#E5DCEB]">
        {val.map((item, idx) => (
          <li key={idx} className="flex items-start gap-2">
            <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#DFFF4F]" />
            <span className="leading-relaxed">
              {typeof item === 'string' ? item : JSON.stringify(item)}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  if (val && typeof val === 'object') {
    return (
      <pre className="overflow-x-auto rounded-xl border border-[rgba(230,210,245,0.08)] bg-[#100D16]/75 p-3 font-mono text-[11px] text-[#B0A7B8]">
        {JSON.stringify(val, null, 2)}
      </pre>
    );
  }
  return <span className="text-xs text-[#B0A7B8]">{String(val ?? '')}</span>;
}

export function ContentStudioPage() {
  const { orgId } = useParams<{ orgId: string }>();
  const qc = useQueryClient();
  const [rawOpenIds, setRawOpenIds] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [selectedBrandId, setSelectedBrandId] = useState('');
  const [generateImmediately, setGenerateImmediately] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['briefs', orgId],
    queryFn: () => apiFetch<{ briefs: Brief[] }>(`/orgs/${orgId}/briefs`),
    enabled: Boolean(orgId),
  });

  const { data: brandsData } = useQuery({
    queryKey: ['brands', orgId],
    queryFn: () => apiFetch<{ brands: BrandOption[] }>(`/orgs/${orgId}/brands`),
    enabled: Boolean(orgId),
  });

  const brands = brandsData?.brands ?? [];

  const createBrief = useMutation({
    mutationFn: () =>
      apiFetch(`/orgs/${orgId}/briefs`, {
        method: 'POST',
        body: JSON.stringify({
          title: newTitle.trim(),
          brandId: selectedBrandId || undefined,
          generateImmediately,
        }),
      }),
    onSuccess: () => {
      setNewTitle('');
      setCreateError(null);
      void qc.invalidateQueries({ queryKey: ['briefs', orgId] });
    },
    onError: (err) =>
      setCreateError(err instanceof ApiError ? err.message : 'Failed to create content brief'),
  });

  const approve = useMutation({
    mutationFn: (id: string) => apiFetch(`/orgs/${orgId}/briefs/${id}/approve`, { method: 'POST' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['briefs', orgId] }),
  });

  const copyBrief = async (b: Brief) => {
    const latest = b.versions[0];
    const text = `# ${b.title}\n\n${JSON.stringify(latest?.content ?? {}, null, 2)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(b.id);
      setTimeout(() => setCopiedId((curr) => (curr === b.id ? null : curr)), 2000);
    } catch {
      // Clipboard API unavailable
    }
  };

  const briefs = data?.briefs ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Editorial & Evidence Workspace"
        title="Content Studio"
        subtitle="Evidence-backed content briefs generated strictly from verified benchmark & web evidence packs and brand metadata. Unverified external URLs are stripped automatically."
        actions={
          <Link
            to={`/app/${orgId}/opportunities`}
            className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold hover:border-[#DFFF4F]/45 hover:text-[#DFFF4F]"
          >
            <Sparkles className="h-3.5 w-3.5 text-[#DFFF4F]" />
            <span>Explore Opportunities</span>
          </Link>
        }
      />

      {/* Brand-Grounded Brief Composer */}
      <GlassPanel variant="elevated" className="p-5 sm:p-6">
        <div className="mb-3.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.09em] text-[#DFFF4F]">
          <Building2 className="h-3.5 w-3.5" />
          <span>Create Brand-Grounded Brief</span>
        </div>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (newTitle.trim().length < 3) return;
            createBrief.mutate();
          }}
          className="grid grid-cols-1 gap-3 md:grid-cols-12"
        >
          {createError && (
            <div className="rounded-xl border border-[#FF6B81]/35 bg-[#FF6B81]/12 px-3.5 py-2 text-xs text-[#FF8FA0] md:col-span-12">
              {createError}
            </div>
          )}
          <input
            required
            minLength={3}
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            placeholder="Brief title (e.g. Comparison guide: transparency, reliability, and enterprise onboarding)"
            className="glass-input rounded-xl px-3.5 py-2 text-xs md:col-span-6"
          />
          <select
            aria-label="Target brand for brief"
            value={selectedBrandId}
            onChange={(e) => setSelectedBrandId(e.target.value)}
            className="glass-input rounded-xl px-3 py-2 text-xs md:col-span-3"
          >
            <option value="">Primary workspace brand</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} {b.industry ? `(${b.industry})` : ''}
              </option>
            ))}
          </select>
          <div className="flex items-center justify-between gap-2 md:col-span-3">
            <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-[#B0A7B8]">
              <input
                type="checkbox"
                checked={generateImmediately}
                onChange={(e) => setGenerateImmediately(e.target.checked)}
                className="accent-[#DFFF4F]"
              />
              <span>AI draft</span>
            </label>
            <button
              type="submit"
              disabled={createBrief.isPending || newTitle.trim().length < 3}
              className="btn-lime inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>{createBrief.isPending ? 'Creating…' : 'Create Brief'}</span>
            </button>
          </div>
        </form>
      </GlassPanel>

      {isLoading ? (
        <LoadingSkeleton rows={2} />
      ) : (
        <div className="space-y-5">
          {briefs.map((b) => {
            const latest = b.versions[0];
            const contentEntries = Object.entries(latest?.content ?? {});
            const sources = b.evidencePack?.sources ?? [];
            const showRaw = Boolean(rawOpenIds[b.id]);

            return (
              <GlassPanel key={b.id} variant="elevated" className="overflow-hidden">
                <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[rgba(230,210,245,0.12)] px-6 py-4">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                          b.status === 'APPROVED'
                            ? 'border-[#DFFF4F]/40 bg-[#DFFF4F]/14 text-[#DFFF4F]'
                            : 'border-[#A3339B]/40 bg-[#51245F]/40 text-[#E0B3FF]'
                        }`}
                      >
                        {b.status}
                      </span>
                      <span className="font-mono text-[11px] text-[#81778B]">
                        v{latest?.versionNo ?? 1} · Model: {latest?.generationModel ?? 'manual'}
                      </span>
                    </div>
                    <h3 className="mt-2 font-display text-lg font-bold tracking-tight text-[#F5F1F7]">
                      {b.title}
                    </h3>
                    {b.evidencePack?.promptText && (
                      <p className="mt-1 text-xs text-[#B0A7B8]">
                        Target prompt: &ldquo;{b.evidencePack.promptText}&rdquo;
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => copyBrief(b)}
                      className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                    >
                      {copiedId === b.id ? <Check className="h-3.5 w-3.5 text-[#DFFF4F]" /> : <Copy className="h-3.5 w-3.5" />}
                      <span>{copiedId === b.id ? 'Copied' : 'Copy'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRawOpenIds((prev) => ({ ...prev, [b.id]: !prev[b.id] }))}
                      className="btn-glass inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium"
                    >
                      <Code2 className="h-3.5 w-3.5" />
                      <span>{showRaw ? 'Structured View' : 'Raw JSON'}</span>
                    </button>
                    {b.status !== 'APPROVED' && (
                      <button
                        type="button"
                        disabled={approve.isPending}
                        onClick={() => approve.mutate(b.id)}
                        className="btn-lime inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs disabled:opacity-50"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        <span>Approve Brief</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-5 p-6 lg:grid-cols-12">
                  {/* Left: Generated Brief Content */}
                  <div className="space-y-4 lg:col-span-8">
                    {latest?.validationWarnings && latest.validationWarnings.length > 0 && (
                      <div className="flex items-start gap-2.5 rounded-xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-200">
                        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
                        <div>
                          <span className="font-semibold">Validation warnings: </span>
                          {latest.validationWarnings.join('; ')}
                        </div>
                      </div>
                    )}

                    {showRaw || contentEntries.length === 0 ? (
                      <pre className="max-h-96 overflow-auto rounded-2xl border border-[rgba(230,210,245,0.1)] bg-[#100D16]/75 p-4 font-mono text-xs text-[#E5DCEB]">
                        {JSON.stringify(latest?.content ?? {}, null, 2)}
                      </pre>
                    ) : (
                      <div className="space-y-4">
                        {contentEntries.map(([key, val]) => (
                          <div key={key} className="glass-subtle rounded-2xl p-4">
                            <div className="mb-2 text-[10px] font-semibold uppercase tracking-[0.11em] text-[#DFFF4F]">
                              {key.replace(/([A-Z])/g, ' $1').replace(/_/g, ' ')}
                            </div>
                            {renderContentValue(val)}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Right: Brand Context + Grounded Evidence Pack */}
                  <div className="space-y-4 lg:col-span-4">
                    {(b.evidencePack?.brandName || b.evidencePack?.brandMetadata) && (
                      <div className="glass-subtle rounded-2xl p-4">
                        <div className="text-[10px] font-semibold uppercase tracking-[0.11em] text-[#DFFF4F]">
                          Brand Metadata Context
                        </div>
                        <div className="mt-2 space-y-1.5 text-xs">
                          <div className="font-semibold text-[#F5F1F7]">
                            {b.evidencePack.brandName}
                            {b.evidencePack.brandMetadata?.industry && (
                              <span className="ml-2 rounded-full border border-[#A3339B]/35 bg-[#51245F]/35 px-2 py-0.5 text-[10px] font-medium text-[#E0B3FF]">
                                {b.evidencePack.brandMetadata.industry}
                              </span>
                            )}
                          </div>
                          {b.evidencePack.brandMetadata?.targetAudience && (
                            <p className="text-[11px] text-[#B0A7B8]">
                              Audience: {b.evidencePack.brandMetadata.targetAudience}
                            </p>
                          )}
                          {(b.evidencePack.brandMetadata?.productsServices?.length ?? 0) > 0 && (
                            <div className="flex flex-wrap gap-1 pt-1">
                              {b.evidencePack.brandMetadata!.productsServices!.map((ps) => (
                                <span
                                  key={ps}
                                  className="rounded-full border border-[rgba(230,210,245,0.14)] bg-[#140E1C]/80 px-2 py-0.5 text-[10px] text-[#E5DCEB]"
                                >
                                  {ps}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="glass-subtle rounded-2xl p-4">
                      <div className="text-[10px] font-semibold uppercase tracking-[0.11em] text-[#E0B3FF]">
                        Verified Evidence Pack ({sources.length})
                      </div>
                      <p className="mt-1 text-[11px] text-[#81778B]">
                        Observed source URLs supporting this brief (distinct from generated recommendations).
                      </p>
                      <div className="mt-3 space-y-2">
                        {sources.map((s) => (
                          <a
                            key={s.sourceId || s.url}
                            href={s.url}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-start justify-between gap-2 rounded-xl border border-[rgba(230,210,245,0.1)] bg-[#140E1C]/75 p-2.5 text-xs transition-colors hover:border-[#DFFF4F]/35"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium text-[#F5F1F7]">{s.title || s.domain}</div>
                              <div className="truncate font-mono text-[10px] text-[#81778B]">{s.domain}</div>
                            </div>
                            <ExternalLink className="mt-0.5 h-3 w-3 shrink-0 text-[#81778B]" />
                          </a>
                        ))}
                        {sources.length === 0 && (
                          <p className="py-4 text-xs text-[#81778B]">
                            No external source URLs attached to this evidence pack.
                          </p>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </GlassPanel>
            );
          })}

          {briefs.length === 0 && (
            <GlassPanel className="flex flex-col items-center justify-center p-12 text-center">
              <FileText className="h-8 w-8 text-[#A3339B]" />
              <p className="mt-3 font-display text-base font-semibold text-[#F5F1F7]">No content briefs yet</p>
              <p className="mt-1 max-w-md text-xs text-[#81778B]">
                Open the Opportunities explorer and click &ldquo;Create Content Brief&rdquo; to generate an evidence-grounded editorial brief.
              </p>
              <Link
                to={`/app/${orgId}/opportunities`}
                className="btn-lime mt-5 inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs"
              >
                <span>Open Opportunities</span>
              </Link>
            </GlassPanel>
          )}
        </div>
      )}
    </div>
  );
}
