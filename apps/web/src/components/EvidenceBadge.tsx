import {
  EVIDENCE_METADATA,
  type ChangeStatus,
  type EvidenceType,
  type ModelRoutingStatus,
} from '@geolytics/shared';

const BADGE_STYLES: Record<EvidenceType, string> = {
  LLM_BENCHMARK: 'bg-[#783A91]/24 text-[#E6C6FF] border-[#A3339B]/40',
  SEARCH_GROUNDING: 'bg-teal-400/12 text-teal-200 border-teal-400/30',
  PROVIDER_CITATION: 'bg-[#C8F560]/12 text-[#D9FA84] border-[#C8F560]/30',
  MODEL_STATED_URL: 'bg-amber-400/12 text-amber-200 border-amber-400/30',
  WEB_SEARCH: 'bg-[#5CE1E6]/12 text-[#8EF0F5] border-[#5CE1E6]/30',
  DERIVED_ESTIMATE: 'bg-[#31203A]/70 text-[#D7CBE3] border-[#E6D2F5]/20',
  EXTERNAL_AI_SEARCH: 'bg-[#1B1422]/80 text-[#B0A7B8] border-[#E6D2F5]/14',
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
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-medium tracking-tight backdrop-blur-md ${BADGE_STYLES[type]}`}
    >
      <span>{meta.shortLabel}</span>
      {model ? <span className="font-mono text-[10px] opacity-85">· {model}</span> : null}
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
      className={`inline-flex items-center border px-2.5 py-0.5 font-mono text-[11px] tabular-nums backdrop-blur-sm ${
        low
          ? 'rounded-lg border-amber-400/30 bg-amber-400/10 text-amber-200'
          : 'rounded-full border-[#E6D2F5]/15 bg-[#1B1422]/75 text-[#B0A7B8]'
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
      ? 'border-[#DFFF4F]/35 bg-[#DFFF4F]/14 text-[#DFFF4F]'
      : isNegative
        ? 'border-[#FF6B81]/35 bg-[#FF6B81]/14 text-[#FF8FA0]'
        : 'border-[#C8F560]/30 bg-[#C8F560]/12 text-[#D9FA84]';

    return (
      <span
        title={titleParts.join(' · ')}
        data-change-status="SUPPORTED"
        className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium tabular-nums ${style}`}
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
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#E6D2F5]/16 bg-[#24142C]/70 px-2.5 py-0.5 font-mono text-[11px] font-medium tabular-nums text-[#B0A7B8]"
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
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-amber-400/30 bg-amber-400/12 px-2.5 py-0.5 text-[11px] font-medium text-amber-200"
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
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#FF6B81]/35 bg-[#FF6B81]/14 px-2.5 py-0.5 text-[10px] font-semibold text-[#FF8FA0]"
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
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#5CE1E6]/30 bg-[#5CE1E6]/12 px-2.5 py-0.5 text-[10px] font-medium text-[#8EF0F5]"
      >
        <span>Model variant</span>
      </span>
    );
  }

  if (normalized === 'MATCH') {
    return (
      <span
        title={`Exact match between requested and served model. ${detail}`}
        className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#C8F560]/30 bg-[#C8F560]/12 px-2.5 py-0.5 text-[10px] font-medium text-[#D9FA84]"
      >
        <span>Exact match</span>
      </span>
    );
  }

  return (
    <span
      title={detail}
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-[#E6D2F5]/16 bg-[#24142C]/65 px-2.5 py-0.5 text-[10px] font-medium text-[#81778B]"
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
      className={`glass-subtle flex flex-wrap items-center justify-between gap-2.5 rounded-2xl px-4 py-2.5 text-[11px] text-[#B0A7B8] ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <SampleSize n={promptCount} min={minPrompts} unit="prompts" />
        <span className="rounded-full border border-[#E6D2F5]/14 bg-[#24142C]/70 px-2.5 py-0.5 font-mono tabular-nums text-[#F5F1F7]">
          {successfulReps} ok
          {failedReps > 0 ? <span className="text-[#FF8FA0]"> · {failedReps} failed</span> : null}
          {skippedBudget > 0 ? <span className="text-amber-200"> · {skippedBudget} budget-skipped</span> : null}
          {skippedUnavailable > 0 ? (
            <span className="text-amber-200"> · {skippedUnavailable} unavailable</span>
          ) : null}
        </span>
        {providers.length > 0 && (
          <span className="rounded-full border border-[#E6D2F5]/14 bg-[#24142C]/65 px-2.5 py-0.5 font-mono text-[#B0A7B8]">
            Providers: {providers.join(', ')}
          </span>
        )}
        {servedModels.length > 0 && (
          <span
            className="max-w-xs truncate rounded-full border border-[#A3339B]/35 bg-[#51245F]/35 px-2.5 py-0.5 font-mono text-[#E6C6FF]"
            title={`Served models: ${servedModels.join(', ')}`}
          >
            Models ({servedModels.length}): {servedModels.slice(0, 2).join(', ')}
            {servedModels.length > 2 ? ` +${servedModels.length - 2}` : ''}
          </span>
        )}
        {routingMismatches > 0 && (
          <span className="rounded-full border border-[#FF6B81]/35 bg-[#FF6B81]/14 px-2.5 py-0.5 font-mono font-semibold text-[#FF8FA0]">
            {routingMismatches} routing mismatch{routingMismatches === 1 ? '' : 'es'}
          </span>
        )}
      </div>
      <div className="text-[11px] text-[#81778B]">
        Measured via provider API; not consumer AI apps
      </div>
    </div>
  );
}
