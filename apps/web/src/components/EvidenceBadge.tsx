import {
  EVIDENCE_METADATA,
  type ChangeStatus,
  type EvidenceType,
  type ModelRoutingStatus,
} from '@geolytics/shared';

const BADGE_STYLES: Record<EvidenceType, string> = {
  LLM_BENCHMARK: 'bg-[#8B5CF6]/12 text-[#C4B5FD] border-[#8B5CF6]/30',
  SEARCH_GROUNDING: 'bg-teal-500/10 text-teal-300 border-teal-500/25',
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
      {low ? ` · insufficient data; min ${min}` : ''}
    </span>
  );
}

export interface ChangeStatusBadgeProps {
  status: ChangeStatus;
  delta?: number | null;
  ciLower?: number | null;
  ciUpper?: number | null;
  formatAsPercent?: boolean;
  pValue?: number | null;
  adjustedPValue?: number | null;
  exploratory?: boolean;
}

export function ChangeStatusBadge({
  status,
  delta,
  ciLower,
  ciUpper,
  formatAsPercent = true,
  pValue,
  adjustedPValue,
  exploratory,
}: ChangeStatusBadgeProps) {
  const formatVal = (v: number) =>
    formatAsPercent ? `${v >= 0 ? '+' : ''}${(v * 100).toFixed(1)} pp` : `${v >= 0 ? '+' : ''}${v.toFixed(2)}`;

  const ciText =
    ciLower !== undefined && ciLower !== null && ciUpper !== undefined && ciUpper !== null
      ? `95% CI [${formatVal(ciLower)}, ${formatVal(ciUpper)}]`
      : null;

  const pText =
    adjustedPValue !== undefined && adjustedPValue !== null
      ? `q=${adjustedPValue.toFixed(3)}`
      : pValue !== undefined && pValue !== null
        ? `p=${pValue.toFixed(3)}`
        : null;

  const titleParts = [
    status === 'SUPPORTED'
      ? 'Statistically supported paired period change (95% CI excludes 0 and meets minimum effect size).'
      : status === 'INCONCLUSIVE'
        ? 'Inconclusive period difference: confidence interval includes 0 or effect size is below threshold.'
        : 'Insufficient paired evidence to assess period change.',
    ciText,
    pText,
    exploratory ? 'Exploratory (unadjusted for multiple comparisons).' : null,
  ].filter(Boolean);

  if (status === 'SUPPORTED') {
    const isPositive = (delta ?? 0) > 0;
    const isNegative = (delta ?? 0) < 0;
    const style = isPositive
      ? 'border-emerald-500/30 bg-emerald-500/12 text-emerald-300'
      : isNegative
        ? 'border-[#F43F5E]/30 bg-[#F43F5E]/12 text-[#FB7185]'
        : 'border-emerald-500/25 bg-emerald-500/10 text-emerald-300';

    return (
      <span
        title={titleParts.join(' · ')}
        data-change-status="SUPPORTED"
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums ${style}`}
      >
        {isPositive ? <span aria-label="Supported increase">↑</span> : null}
        {isNegative ? <span aria-label="Supported decrease">↓</span> : null}
        <span>{delta !== undefined && delta !== null ? formatVal(delta) : 'Supported'}</span>
        <span className="font-sans text-[10px] opacity-85">Supported</span>
      </span>
    );
  }

  if (status === 'INCONCLUSIVE') {
    return (
      <span
        title={titleParts.join(' · ')}
        data-change-status="INCONCLUSIVE"
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[#343446] bg-[#18181F] px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#A1A1B0]"
      >
        <span>~</span>
        <span>Inconclusive</span>
        {delta !== undefined && delta !== null ? (
          <span className="text-[10px] opacity-80">({formatVal(delta)})</span>
        ) : null}
      </span>
    );
  }

  return (
    <span
      title={titleParts.join(' · ')}
      data-change-status="INSUFFICIENT_EVIDENCE"
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-amber-500/25 bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-300"
    >
      <span>Insufficient evidence</span>
    </span>
  );
}

export function ModelRoutingBadge({
  routing,
  requestedModel,
  servedModel,
}: {
  routing?: ModelRoutingStatus | string | null;
  requestedModel?: string | null;
  servedModel?: string | null;
}) {
  const normalized = (routing ?? 'UNKNOWN').toUpperCase();
  const detail =
    requestedModel && servedModel
      ? `Requested: ${requestedModel} → Served: ${servedModel}`
      : servedModel
        ? `Served: ${servedModel}`
        : 'Model routing provenance';

  if (normalized === 'MISMATCH') {
    return (
      <span
        title={`Provider routed to a different model than requested. ${detail}`}
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[#F43F5E]/35 bg-[#F43F5E]/12 px-2 py-0.5 text-[10px] font-semibold text-[#FB7185]"
      >
        <span>Routing mismatch</span>
        {requestedModel && servedModel ? (
          <span className="font-mono text-[10px] opacity-90">
            ({requestedModel} → {servedModel})
          </span>
        ) : null}
      </span>
    );
  }

  if (normalized === 'VARIANT') {
    return (
      <span
        title={`Served a version/tag variant of the requested model. ${detail}`}
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-sky-500/25 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300"
      >
        <span>Model variant</span>
      </span>
    );
  }

  if (normalized === 'MATCH') {
    return (
      <span
        title={`Exact match between requested and served model. ${detail}`}
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300"
      >
        <span>Exact match</span>
      </span>
    );
  }

  return (
    <span
      title={detail}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded border border-[#343446] bg-[#18181F] px-2 py-0.5 text-[10px] font-medium text-[#717182]"
    >
      <span>Routing unknown</span>
    </span>
  );
}

export interface EvidenceSummaryData {
  promptCount?: number;
  successfulReps?: number;
  failedReps?: number;
  skippedBudgetReps?: number;
  skippedUnavailableReps?: number;
  providers?: string[];
  servedModels?: string[];
  requestedModels?: string[];
  routingMismatches?: number;
  minPromptsRequired?: number;
  minRepsRequired?: number;
}

export function EvidenceStrip({
  evidence,
  fallbackPromptCount,
  fallbackResponseCount,
  fallbackModels,
  className = '',
}: {
  evidence?: EvidenceSummaryData | null;
  fallbackPromptCount?: number;
  fallbackResponseCount?: number;
  fallbackModels?: string[];
  className?: string;
}) {
  const promptCount = evidence?.promptCount ?? fallbackPromptCount ?? 0;
  const successfulReps = evidence?.successfulReps ?? fallbackResponseCount ?? 0;
  const failedReps = evidence?.failedReps ?? 0;
  const skippedBudget = evidence?.skippedBudgetReps ?? 0;
  const skippedUnavailable = evidence?.skippedUnavailableReps ?? 0;
  const providers = evidence?.providers ?? [];
  const servedModels = evidence?.servedModels ?? fallbackModels ?? [];
  const routingMismatches = evidence?.routingMismatches ?? 0;
  const minPrompts = evidence?.minPromptsRequired ?? 5;

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[#262633] bg-[#121216] px-4 py-2.5 text-[11px] text-[#A1A1B0] ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <SampleSize n={promptCount} min={minPrompts} unit="prompts" />
        <span className="rounded border border-[#262633] bg-[#18181F] px-2 py-0.5 font-mono tabular-nums text-[#D4D4DE]">
          {successfulReps} ok
          {failedReps > 0 ? <span className="text-[#FB7185]"> · {failedReps} failed</span> : null}
          {skippedBudget > 0 ? <span className="text-amber-300"> · {skippedBudget} budget-skipped</span> : null}
          {skippedUnavailable > 0 ? (
            <span className="text-amber-300"> · {skippedUnavailable} unavailable</span>
          ) : null}
        </span>
        {providers.length > 0 && (
          <span className="rounded border border-[#262633] bg-[#18181F] px-2 py-0.5 font-mono text-[#A1A1B0]">
            Providers: {providers.join(', ')}
          </span>
        )}
        {servedModels.length > 0 && (
          <span
            className="max-w-xs truncate rounded border border-[#262633] bg-[#18181F] px-2 py-0.5 font-mono text-[#C4B5FD]"
            title={`Served models: ${servedModels.join(', ')}`}
          >
            Models ({servedModels.length}): {servedModels.slice(0, 2).join(', ')}
            {servedModels.length > 2 ? ` +${servedModels.length - 2}` : ''}
          </span>
        )}
        {routingMismatches > 0 && (
          <span className="rounded border border-[#F43F5E]/35 bg-[#F43F5E]/12 px-2 py-0.5 font-mono font-semibold text-[#FB7185]">
            {routingMismatches} routing mismatch{routingMismatches === 1 ? '' : 'es'}
          </span>
        )}
      </div>
      <div className="text-[11px] text-[#717182]">
        Measured via provider API; not consumer AI apps
      </div>
    </div>
  );
}
