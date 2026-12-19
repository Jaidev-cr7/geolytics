import { EVIDENCE_METADATA, type EvidenceType } from '@geolytics/shared';

const BADGE_STYLES: Record<EvidenceType, string> = {
  LLM_BENCHMARK: 'bg-[#8B5CF6]/12 text-[#C4B5FD] border-[#8B5CF6]/30',
  PROVIDER_CITATION: 'bg-emerald-500/10 text-emerald-300 border-emerald-500/25',
  MODEL_STATED_URL: 'bg-amber-500/10 text-amber-300 border-amber-500/25',
  WEB_SEARCH: 'bg-sky-500/10 text-sky-300 border-sky-500/25',
  DERIVED_ESTIMATE: 'bg-zinc-800 text-zinc-300 border-zinc-700',
  EXTERNAL_AI_SEARCH: 'bg-zinc-900 text-zinc-400 border-zinc-800',
};

export function EvidenceBadge({
  type,
  model,
}: {
  type: EvidenceType;
  model?: string;
}) {
  const meta = EVIDENCE_METADATA[type];
  return (
    <span
      title={`${meta.description} ${meta.disclaimer}`}
      className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium tracking-tight ${BADGE_STYLES[type]}`}
    >
      <span>{meta.shortLabel}</span>
      {model ? <span className="font-mono text-[10px] opacity-80">· {model}</span> : null}
    </span>
  );
}

export function SampleSize({
  n,
  min = 5,
  unit = 'observations',
}: {
  n: number;
  min?: number;
  unit?: string;
}) {
  const low = n < min;
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] tabular-nums ${
        low
          ? 'border-amber-500/25 bg-amber-500/10 text-amber-300'
          : 'border-[#27272E] bg-[#18181C] text-[#A1A1AA]'
      }`}
    >
      n={n} {unit}
      {low ? ` · min ${min}` : ''}
    </span>
  );
}
