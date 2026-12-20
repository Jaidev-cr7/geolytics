import type {
  AnnotationPurpose,
  AuditTargetKind,
  ByokProvider,
  ChangeStatus,
  FindingAssertion,
  RenderMode,
  SentimentLabel,
} from '@geolytics/shared';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) ?? '/api/v1';

let csrfToken: string | null = null;

export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const method = (init.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD' && csrfToken) {
    headers.set('X-CSRF-Token', csrfToken);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers,
    credentials: 'include',
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};

  if (!res.ok) {
    const errObj = (data.error ?? {}) as { code?: string; message?: string; details?: unknown };
    throw new ApiError(
      res.status,
      errObj.code ?? 'API_ERROR',
      errObj.message ?? `Request failed (${res.status})`,
      errObj.details,
    );
  }

  return data as T;
}

// ============================================================================
// Typed API Helpers — Providers, BYOK Keys, Budgets, Gemini Probe
// ============================================================================

export interface ByokKeySummary {
  id?: string;
  provider: ByokProvider;
  last4: string;
  keyVersion?: number;
  lastUsedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProviderBudgetOverride {
  id?: string;
  provider: ByokProvider;
  operation: 'benchmark' | 'generation' | 'search' | 'grounding';
  period: 'DAY' | 'MONTH';
  limitUnits: number;
  updatedAt?: string;
}

export interface GeminiProbeResult {
  probe?: {
    model?: string;
    probedAt?: string;
    generation?: {
      supported: boolean;
      servedModel?: string | null;
      modelRouting?: string | null;
      latencyMs?: number;
      errorKind?: string | null;
      errorMessage?: string | null;
    };
    googleSearchGrounding?: {
      supported: boolean;
      returnedCitations?: boolean;
      citationCount?: number;
      errorKind?: string | null;
      errorMessage?: string | null;
    };
  };
  model?: string;
  basicGenerationOk?: boolean;
  basicGeneration?: { ok: boolean; servedModel?: string; latencyMs?: number; error?: string };
  groundingSupported?: boolean;
  googleSearchGrounding?: { supported: boolean; citationsCount?: number; error?: string };
  capabilities?: Record<string, unknown>;
  probedAt?: string;
  note?: string;
}

export function getProviderKeys(orgId: string) {
  return apiFetch<{ keys: ByokKeySummary[] }>(`/orgs/${orgId}/providers/keys`);
}

export function upsertProviderKey(orgId: string, input: { provider: ByokProvider; apiKey: string }) {
  return apiFetch<{ key: ByokKeySummary }>(`/orgs/${orgId}/providers/keys`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function deleteProviderKey(orgId: string, provider: ByokProvider) {
  return apiFetch<void>(`/orgs/${orgId}/providers/keys/${provider}`, {
    method: 'DELETE',
  });
}

export function getProviderBudgets(orgId: string) {
  return apiFetch<{
    overrides?: ProviderBudgetOverride[];
    budgets?: ProviderBudgetOverride[];
    effective?: Record<string, unknown>;
  }>(`/orgs/${orgId}/providers/budgets`);
}

export function upsertProviderBudget(
  orgId: string,
  input: {
    provider: ByokProvider;
    operation: 'benchmark' | 'generation' | 'search' | 'grounding';
    period: 'DAY' | 'MONTH';
    limitUnits: number;
  },
) {
  return apiFetch<{ budget: ProviderBudgetOverride }>(`/orgs/${orgId}/providers/budgets`, {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function probeGeminiCapabilities(orgId: string, model?: string) {
  return apiFetch<GeminiProbeResult>(`/orgs/${orgId}/providers/gemini/probe`, {
    method: 'POST',
    body: JSON.stringify(model ? { model } : {}),
  });
}

// ============================================================================
// Typed API Helpers — Benchmark Runs & Batch Resume
// ============================================================================

export interface ResumeBatchResponse {
  batchId?: string;
  batch?: { id: string; status: string };
  resumedLlmRuns?: number;
  resumedSearchRuns?: number;
  requeuedLlm?: number;
  requeuedSearch?: number;
  requeuedProviderRuns?: number;
  requeuedSearchRuns?: number;
  message?: string;
}

export function resumeRunBatch(orgId: string, batchId: string) {
  return apiFetch<ResumeBatchResponse>(`/orgs/${orgId}/runs/${batchId}/resume`, {
    method: 'POST',
  });
}

// ============================================================================
// Typed API Helpers — Human Annotation, Gold Sets & ML Evaluations
// ============================================================================

export interface AnnotationLabelRecord {
  id: string;
  reviewerId: string;
  reviewRound: number;
  label: SentimentLabel;
  confidence: number;
  unsure: boolean;
  comment: string;
  supersedesId?: string | null;
  modelPredictionShown?: boolean;
  createdAt: string;
}

export interface ModelPredictionReveal {
  label: SentimentLabel | string;
  aspect?: string;
  confidence: number;
  modelName?: string;
  modelVersion?: string;
}

export interface AnnotationTaskRecord {
  id: string;
  purpose: AnnotationPurpose;
  brandMentionId: string;
  aspect: string;
  frozenText: string;
  frozenTarget: string;
  sourceType: 'AI_RESPONSE' | 'SEARCH_RESULT' | string;
  sourceRef?: Record<string, unknown>;
  stratumKey: string;
  samplingBatchId: string;
  status: 'PENDING' | 'NEEDS_SECOND_REVIEW' | 'NEEDS_ADJUDICATION' | 'RESOLVED' | 'EXCLUDED' | string;
  finalLabel: SentimentLabel | null;
  createdAt: string;
  labels?: AnnotationLabelRecord[];
  adjudication?: {
    id: string;
    label: SentimentLabel;
    rationale: string;
    adjudicatorId: string;
    createdAt: string;
  } | null;
  modelPrediction?: ModelPredictionReveal | null;
  myLabel?: AnnotationLabelRecord | null;
  latestLabels?: AnnotationLabelRecord[];
  blind?: boolean;
  blindMode?: boolean;
  userHasLabeled?: boolean;
  distinctReviewerCount?: number;
  labelCount?: number;
}

export interface AgreementSummary {
  method?: string;
  cohensKappa?: number | null;
  krippendorffsAlpha?: number | null;
  doubleReviewedCount?: number;
  agreementRate?: number | null;
  perClassAgreement?: Record<string, number>;
  lowAgreementWarning?: boolean;
  guidance?: string;
}

export interface GoldSetRecord {
  id: string;
  name: string;
  version: number;
  status: 'DRAFT' | 'FROZEN' | string;
  description: string;
  samplingPlan?: Record<string, unknown>;
  agreement?: AgreementSummary;
  contentSha256?: string | null;
  frozenAt?: string | null;
  createdAt: string;
  _count?: { items: number; evaluationRuns?: number };
  itemCount?: number;
}

export interface EvaluationMetricsPayload {
  accuracy?: number;
  accuracyCi?: { lower: number; upper: number } | [number, number];
  accuracy_ci?: { lower: number; upper: number } | [number, number];
  macroF1?: number;
  macro_f1?: number;
  macroF1Ci?: { lower: number; upper: number } | [number, number];
  macro_f1_ci?: { lower: number; upper: number } | [number, number];
  perClass?: Record<string, { precision: number; recall: number; f1: number; support: number }>;
  per_class?: Record<string, { precision: number; recall: number; f1: number; support: number }>;
  confusionMatrix?: Record<string, Record<string, number>>;
  confusion_matrix?: Record<string, Record<string, number>>;
  calibration?: {
    ece?: number;
    brierScore?: number;
    brier_score?: number;
    bins?: Array<{ bin: string; avgConfidence: number; accuracy: number; count: number }>;
  };
  pairedBaselineComparison?: {
    deltaMacroF1?: number;
    delta_macro_f1?: number;
    ciLower?: number;
    ciUpper?: number;
    ci_lower?: number;
    ci_upper?: number;
  };
  paired_baseline_comparison?: {
    delta_macro_f1?: number;
    ci_lower?: number;
    ci_upper?: number;
  };
}

export interface EvaluationRunRecord {
  id: string;
  goldSetId: string;
  modelVersionId: string;
  status: string;
  coverage?: { totalItems?: number; evaluatedItems?: number };
  metrics: EvaluationMetricsPayload;
  createdAt: string;
  goldSet?: { id: string; name: string; version: number; status: string };
  modelVersion?: { id: string; name: string; version: string; kind: string; status: string };
}

export function exportAnnotations(
  orgId: string,
  input: {
    targetCount: number;
    includeSearchSnippets: boolean;
    purpose: AnnotationPurpose;
    seed?: number;
  },
) {
  return apiFetch<{ exportRecord: { sampleCount: number; strategy?: Record<string, unknown> }; csv: string }>(
    `/orgs/${orgId}/annotations/export`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function sampleAnnotationTasks(
  orgId: string,
  input: {
    purpose: AnnotationPurpose;
    targetCount: number;
    includeSearchSnippets?: boolean;
    minPerClass?: number;
    seed?: number;
  },
) {
  return apiFetch<{
    samplingBatchId?: string;
    createdCount?: number;
    tasks?: AnnotationTaskRecord[];
    samplingPlan?: Record<string, unknown>;
  }>(`/orgs/${orgId}/annotations/tasks/sample`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function listAnnotationTasks(
  orgId: string,
  params: { purpose?: AnnotationPurpose; status?: string; blind?: boolean } = {},
) {
  const qs = new URLSearchParams();
  if (params.purpose) qs.set('purpose', params.purpose);
  if (params.status) qs.set('status', params.status);
  if (params.blind !== undefined) qs.set('blind', String(params.blind));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return apiFetch<{ tasks: AnnotationTaskRecord[]; total?: number }>(
    `/orgs/${orgId}/annotations/tasks${suffix}`,
  );
}

export function getAnnotationTask(orgId: string, taskId: string, blind = true) {
  return apiFetch<{
    task: AnnotationTaskRecord;
    modelPrediction?: ModelPredictionReveal | null;
    revealed?: boolean;
  }>(`/orgs/${orgId}/annotations/tasks/${taskId}?blind=${String(blind)}`);
}

export function submitAnnotationLabel(
  orgId: string,
  taskId: string,
  input: { label: SentimentLabel; confidence: number; unsure?: boolean; comment?: string },
) {
  return apiFetch<{
    label: AnnotationLabelRecord;
    task?: AnnotationTaskRecord;
    modelPrediction?: ModelPredictionReveal | null;
  }>(`/orgs/${orgId}/annotations/tasks/${taskId}/labels`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function adjudicateAnnotationTask(
  orgId: string,
  taskId: string,
  input: { label: SentimentLabel; rationale?: string },
) {
  return apiFetch<{
    adjudication: { id: string; label: SentimentLabel; rationale: string };
    task?: AnnotationTaskRecord;
  }>(`/orgs/${orgId}/annotations/tasks/${taskId}/adjudicate`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createGoldSet(
  orgId: string,
  input: { name: string; description?: string; taskIds?: string[]; requireDoubleReview?: boolean },
) {
  return apiFetch<{ goldSet: GoldSetRecord; agreement?: AgreementSummary }>(
    `/orgs/${orgId}/annotations/gold-sets`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export function listGoldSets(orgId: string) {
  return apiFetch<{ goldSets: GoldSetRecord[] }>(`/orgs/${orgId}/annotations/gold-sets`);
}

export function getGoldSet(orgId: string, goldSetId: string) {
  return apiFetch<{ goldSet: GoldSetRecord; items?: unknown[]; evaluationRuns?: EvaluationRunRecord[] }>(
    `/orgs/${orgId}/annotations/gold-sets/${goldSetId}`,
  );
}

export function freezeGoldSet(orgId: string, goldSetId: string) {
  return apiFetch<{ goldSet: GoldSetRecord }>(`/orgs/${orgId}/annotations/gold-sets/${goldSetId}/freeze`, {
    method: 'POST',
  });
}

export function evaluateModelOnGoldSet(orgId: string, modelId: string, goldSetId: string) {
  return apiFetch<{ evaluationRun: EvaluationRunRecord }>(`/orgs/${orgId}/ml/models/${modelId}/evaluate`, {
    method: 'POST',
    body: JSON.stringify({ goldSetId }),
  });
}

export function listModelEvaluations(orgId: string) {
  return apiFetch<{ evaluations?: EvaluationRunRecord[]; evaluationRuns?: EvaluationRunRecord[] }>(
    `/orgs/${orgId}/ml/evaluations`,
  );
}

export function activateMlModel(
  orgId: string,
  modelId: string,
  input: { goldSetId?: string; overrideJustification?: string } = {},
) {
  return apiFetch<{ model?: { id: string; status: string } }>(`/orgs/${orgId}/ml/models/${modelId}/activate`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

// ============================================================================
// Typed API Helpers — Website Audits & Comparison
// ============================================================================

export interface AuditPageRecord {
  id: string;
  url: string;
  statusCode: number;
  title: string;
  metaDescription?: string;
  h1Count: number;
  wordCount: number;
  rawWordCount?: number | null;
  canonicalUrl?: string | null;
  jsonldTypes?: string[];
  schemaErrors?: Array<string | { message?: string; type?: string; code?: string }>;
  internalLinksOut?: number;
  internalLinksIn?: number | null;
  depth?: number;
}

export interface AuditFindingRecord {
  id: string;
  code: string;
  category: string;
  severity: 'HIGH' | 'MEDIUM' | 'LOW' | 'INFO' | string;
  assertionType?: FindingAssertion | string;
  message: string;
  recommendation: string;
  evidence?: Record<string, unknown>;
  auditPage?: { url: string } | null;
}

export interface SiteAuditRecord {
  id: string;
  brandId?: string;
  brand?: { id: string; name: string; kind: string } | null;
  rootUrl: string;
  status: string;
  maxPages?: number;
  targetKind?: AuditTargetKind | string;
  renderMode?: RenderMode | string;
  baselineAuditId?: string | null;
  pagesCrawled: number;
  summaryScores: {
    overallHeuristicScore?: number;
    highSeverityFindings?: number;
    categoryScores?: Record<string, number>;
    structuredDataCoverage?: number;
    [key: string]: unknown;
  };
  error?: string | null;
  createdAt: string;
  finishedAt?: string | null;
  pages?: AuditPageRecord[];
  findings?: AuditFindingRecord[];
}

export interface AuditComparisonResult {
  comparisonKind?: 'HISTORICAL' | 'COMPETITOR' | string;
  baseline?: { id: string; rootUrl: string; targetKind?: string; overallScore?: number; createdAt?: string | null };
  target?: { id: string; rootUrl: string; targetKind?: string; overallScore?: number; createdAt?: string | null };
  baselineAudit?: { id: string; rootUrl: string; targetKind?: string; createdAt?: string };
  targetAudit?: { id: string; rootUrl: string; targetKind?: string; createdAt?: string };
  deltas?: {
    overallScoreDelta: number;
    pagesCrawledDelta: number;
    structuredDataCoverageDelta: number;
    totalFindingsDelta?: number;
    highSeverityFindingsDelta?: number;
    mediumSeverityFindingsDelta?: number;
  };
  structuredData?: {
    baselineCoverage: number;
    targetCoverage: number;
    coverageDelta: number;
    addedSchemaTypes?: string[];
    removedSchemaTypes?: string[];
  };
  categoryScores?: Record<
    string,
    { category: string; baselineScore: number; targetScore: number; delta: number }
  >;
  scoreDelta?: number;
  pageCountDelta?: number;
  structuredDataCoverageDelta?: number;
  categoryScoreDeltas?: Record<string, { baseline?: number; target?: number; delta: number } | number>;
  newFindings?: Array<{ code: string; severity: string; category?: string; message: string; assertionType?: string }>;
  resolvedFindings?: Array<{ code: string; severity: string; category?: string; message: string; assertionType?: string }>;
  persistentFindings?: Array<{ code: string; severity: string; category?: string; message: string; assertionType?: string }>;
  comparison?: AuditComparisonResult;
}

export function startSiteAudit(
  orgId: string,
  input: {
    brandId: string;
    maxPages?: number;
    targetKind?: AuditTargetKind;
    renderMode?: RenderMode;
    baselineAuditId?: string;
  },
) {
  return apiFetch<{ audit: SiteAuditRecord }>(`/orgs/${orgId}/audits`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getSiteAuditDetail(orgId: string, auditId: string) {
  return apiFetch<{ audit: SiteAuditRecord }>(`/orgs/${orgId}/audits/${auditId}`);
}

export function compareSiteAuditsApi(orgId: string, auditId: string, otherAuditId: string) {
  return apiFetch<AuditComparisonResult>(`/orgs/${orgId}/audits/${auditId}/compare/${otherAuditId}`);
}

export interface PeriodComparisonData {
  brandId?: string;
  servedModel?: string;
  status: ChangeStatus;
  delta?: number | null;
  pointDelta?: number | null;
  ciLower?: number | null;
  ciUpper?: number | null;
  ci?: { lower: number; upper: number } | [number, number] | null;
  pValue?: number | null;
  adjustedPValue?: number | null;
  exploratory?: boolean;
  pairedPrompts?: number;
  pairedPromptCount?: number;
  reason?: string;
}

export interface PeriodComparisonGridPayload {
  comparisons: PeriodComparisonData[];
  baselinePeriod?: { from: string | null; to: string | null };
  currentPeriod?: { from: string | null; to: string | null };
  multipleComparisonMethod?: string;
}
