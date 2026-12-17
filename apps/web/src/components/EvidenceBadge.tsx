import { EVIDENCE_METADATA, type EvidenceType } from '@geolytics/shared';

const BADGE_STYLES: Record<EvidenceType, string> = {
  LLM_BENCHMARK: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  PROVIDER_CITATION: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  MODEL_STATED_URL: 'bg-amber-50 text-amber-900 border-amber-200',
  WEB_SEARCH: 'bg-sky-50 text-sky-800 border-sky-200',
  DERIVED_ESTIMATE: 'bg-purple-50 text-purple-800 border-purple-200',
  EXTERNAL_AI_SEARCH: 'bg-slate-100 text-slate-600 border-slate-200',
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
      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium ${BADGE_STYLES[type]}`}
    >
      <span>{meta.shortLabel}</span>
      {model ? <span className="opacity-75">· {model}</span> : null}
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
      className={`inline-flex items-center rounded px-2 py-0.5 text-xs font-medium ${
        low ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'
      }`}
    >
      n = {n} {unit}
      {low ? ` (insufficient data; min ${min})` : ''}
    </span>
  );
}
