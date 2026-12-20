# GEOlytics — Provider Integration & Resilience Design

This document specifies GEOlytics' multi-provider adapter architecture, direct Google Gemini / Gemma integration (`gemma-4-26b-a4b-it`), search-grounding capability probe design, and distributed reliability/budget/BYOK controls.

---

## 1. Adapter Interfaces & Capability Descriptors

All external LLM and web-search adapters implement typed contracts defined in `apps/api/src/modules/providers/types.ts`:

### 1.1 `LlmProvider` & `SearchProvider` Contracts

```ts
export interface ProviderCapabilities {
  readonly provider: string;
  readonly surface: 'GENERATED_ANSWER' | 'SEARCH_RESULTS';
  readonly supportsGrounding: boolean;
  readonly supportsCitations: boolean;
  readonly supportsSeed: boolean;
  readonly supportsLocale: boolean;
  readonly maxRps: number;
  readonly pricingModel: string;
}

export interface LlmProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  generate(req: LlmRequest): Promise<LlmResult>;
}

export interface SearchProvider {
  readonly name: string;
  readonly capabilities: ProviderCapabilities;
  search(req: SearchRequest): Promise<SearchResult>;
}
```

Key design properties:
- **Explicit Surface Binding:** Every adapter declares `surface: 'GENERATED_ANSWER' | 'SEARCH_RESULTS'`, reinforcing the strict invariant that generated LLM answers and search engine results are never pooled.
- **Full Provenance in `LlmResult`:** Every call returns `provider`, `apiVersion`, `requestedModel`, `servedModel`, `modelRouting`, `usage` (`promptTokens`, `completionTokens`, `totalTokens`, `costUsd`), `providerCitations` (tagged `PROVIDER_CITATION` or `SEARCH_GROUNDING`), `groundingMetadata`, `requestedAt`, `respondedAt`, `latencyMs`, `providerRequestId`, `effectiveParams`, and raw provider JSON.
- **BYOK Injection (`req.apiKey`):** Both `LlmRequest` and `SearchRequest` accept an optional decrypted `apiKey` and `credentialSource: 'platform' | 'byok'`, allowing adapters to remain stateless while executing either platform-billed or organization-BYOK calls.
- **Factory Resolution (`apps/api/src/modules/providers/budget.ts`):**
  - `getLlmProvider(providerKey, mode)` routes `'gemini'` (default) → `GeminiProvider`, `'openrouter'` → `OpenRouterProvider`, and `PROVIDER_MODE=fixture` → `FixtureLlmProvider`.
  - `getSearchProvider(providerKey, mode)` routes `'tavily'` → `TavilyProvider`, and `PROVIDER_MODE=fixture` → `FixtureSearchProvider`.

### 1.2 Requested vs. Served Model Routing Taxonomy

Proxy routers and versioned aliases can serve a different model identifier than requested. `classifyModelRouting(requestedModel, servedModel)` in `apps/api/src/modules/providers/types.ts` classifies every response into one of four `ModelRoutingStatus` values persisted on `AiResponse.modelRouting`:

| Status | Classification Rule | Interpretation & Handling |
|---|---|---|
| `MATCH` | Case-insensitive equality after stripping optional `models/` prefix | Exact requested model served. |
| `VARIANT` | Matches after stripping `:free` / `:beta` / `:extended` / `:nitro` tags, provider namespace prefix (e.g., `google/gemma-4-26b-a4b-it` vs. `gemma-4-26b-a4b-it`), or version/date suffix (`gemma-4-26b-a4b-it-001`) | Same base model family/checkpoint with provider suffix or minor snapshot tag. |
| `MISMATCH` | Distinct model identifier returned | Upstream substituted a different model. Recorded in `AiResponse.modelRouting`, counted in `BrandModelMetrics.routingMismatchCount` and `evidence.routingMismatches`, and surfaced via `ModelRoutingBadge` in the UI. Never silently merged with matching runs. |
| `UNKNOWN` | `servedModel` missing or empty in upstream response | Upstream omitted served model metadata; flagged transparently. |

---

## 2. Direct Google Gemini / Gemma Integration (`gemma-4-26b-a4b-it`)

### 2.1 SDK & Provider Configuration

Implemented in `apps/api/src/modules/providers/gemini.ts` using the official **`@google/genai`** SDK (`^3.12.0`):

- **Default Benchmark Provider:** `DEFAULT_LLM_PROVIDER=gemini` with default model `GEMINI_MODEL=gemma-4-26b-a4b-it` (overridable via `GEMINI_BENCHMARK_MODELS` and `GEMINI_GENERATION_MODEL`).
- **Explicit Retry Ownership:** The SDK client is instantiated with `httpOptions: { timeout: timeoutMs, retryOptions: { attempts: 1 } }`, disabling hidden SDK retries so BullMQ, atomic budget reservations, and the distributed circuit breaker control every upstream attempt explicitly.
- **Gemma `systemInstruction` Compatibility Fallback:** Some Gemma variants on Google AI Studio reject `config.systemInstruction` (`developer instruction is not enabled`). `GeminiProvider.generate()` attempts standard `systemInstruction` first; only on that specific rejection does it retry strictly on the **exact same model** by prefixing the system instruction onto the first user turn, recording `effectiveParams.systemPromptPlacement = 'user_prefix' | 'system_instruction'`. It never substitutes another model.
- **Token Usage Accounting (Thinking Tokens):** Gemma 4 can emit thinking tokens (`usageMetadata.thoughtsTokenCount`) alongside candidate output tokens (`candidatesTokenCount`); `GeminiProvider` sums `candidatesTokenCount + thoughtsTokenCount` (falling back to `totalTokenCount - promptTokens` when both are 0 and `totalTokenCount > promptTokens`) so completion usage is not under-reported.
- **Error Classification (`classifyGeminiError`):** Maps `@google/genai` `ApiError` statuses and messages into typed `ProviderError` kinds (`AUTH_FAILED`, `QUOTA_EXHAUSTED`, `RATE_LIMITED` with parsed `retryAfterMs`, `MODEL_UNAVAILABLE`, `INVALID_REQUEST`, `CONTENT_FILTERED`, `TIMEOUT`, `NETWORK`, `UPSTREAM_ERROR`).
- **Preserving Historical OpenRouter Provenance:**
  - Migration `0002_integrity_provenance_gemma_goldset` defaults historical `provider_runs.provider_key`, `ai_responses.provider`, and `response_features.provider` to `'openrouter'` so existing data retains accurate provenance.
  - `apps/api/src/modules/providers/seed.ts` seeds configured Gemini/Gemma models (`provider = 'gemini'`) as enabled while keeping OpenRouter models optional (enabled when `OPENROUTER_API_KEY` is present or already seeded, never deleting historical `LlmModel` rows).

---

## 3. Google Search Grounding vs. Independent Web Search (Tavily)

### 3.1 Architectural Separation

GEOlytics draws a hard boundary between:
1. **Ungrounded LLM Benchmark Answers (`LLM_BENCHMARK`):** Model parametric output with `useGrounding: false`.
2. **Search-Grounded Evidence (`SEARCH_GROUNDING`):** `groundingMetadata.groundingChunks` and `webSearchQueries` returned when a model explicitly supports `tools: [{ googleSearch: {} }]` and `useGrounding: true` is enabled.
3. **Independent Web Search (`WEB_SEARCH`):** Ranked documents retrieved independently via Tavily (`TavilyProvider`, `SearchRun` / `SearchResult` / `WebSource`), analyzed for `BrandMention(sourceType = 'SEARCH_RESULT')` and sentiment without touching LLM quota.

### 3.2 Explicit Capability Probe Architecture & Live Probe Verification (`2026-12-20`)

Because Google AI Studio model capabilities (especially `tools: [{ googleSearch: {} }]` on open-weights models like `gemma-4-26b-a4b-it`) vary by model and API release, GEOlytics **never assumes** grounding support:

- **`LlmModel.capabilities` JSON column** stores probe-verified flags (e.g., `googleSearchGrounding: true | false`), defaulting `GeminiProvider.capabilities.supportsGrounding = false` and `GEMINI_GROUNDING_ENABLED=false` until verified.
- **`probeGeminiCapabilities({ apiKey, model })`** in `apps/api/src/modules/providers/gemini.ts` executes a controlled **2-request probe**:
  1. **Generation probe:** Calls `generate()` with `useGrounding: false`, `temperature: 0`, `maxTokens: 64`, recording `supported`, `servedModel`, `modelRouting`, `latencyMs`, and token counts.
  2. **Search grounding probe:** Calls `generate()` with `useGrounding: true` (`tools: [{ googleSearch: {} }]`), verifying whether actual `groundingChunks` citations or `webSearchQueries` are returned (returning `supported: false` with `UNSUPPORTED_OR_EMPTY` if the model accepts the call without grounding evidence, or capturing the typed `ProviderError`).
- **Two Entry Points:**
  1. **Standalone CLI (`scripts/probe-gemini.ts`):** Uses `GEMINI_API_KEY` and `GEMINI_MODEL` from environment, runs `probeGeminiCapabilities()`, prints structured JSON verification output, and never prints secrets.
  2. **Platform-Admin Endpoint (`POST /api/v1/orgs/:orgId/providers/gemini/probe`):** Invokes `probeGeminiCapabilities()`, updates `LlmModel.capabilities` and health metadata in PostgreSQL, and returns the probe report.

#### Recorded Controlled Live Probe Result (`2026-12-20T16:27:10.650Z`)

A controlled live probe was executed via `scripts/probe-gemini.ts --model gemma-4-26b-a4b-it` against the Google Gemini API:

- **Direct Generation (`gemma-4-26b-a4b-it`):** **Verified live** (`supported: true`, `servedModel: "gemma-4-26b-a4b-it"`, `modelRouting: "MATCH"`, `latencyMs: 21574`, `promptTokens: 18`).
- **Google Search Grounding (`tools: [{ googleSearch: {} }]`):** **Unverified** (`supported: false`, `returnedCitations: 0`, `webSearchQueries: []`, returned HTTP `503` classified as `UPSTREAM_ERROR`).
- **Operational Decision:** Direct `gemma-4-26b-a4b-it` is verified for `LLM_BENCHMARK` generation; `GEMINI_GROUNDING_ENABLED` remains `false` (grounding unverified on `gemma-4-26b-a4b-it`), and Tavily remains preserved as the optional independent `WEB_SEARCH` provider.

### 3.3 Strict Non-Fabrication & Separate Grounding Quota Rules

- **Never Fabricate Search Evidence:** If `googleSearchGrounding.supported === false` on `gemma-4-26b-a4b-it` (or any model), GEOlytics **never** fabricates `SEARCH_GROUNDING` citations and **never** treats ungrounded Gemma text answers as web search evidence. Teams requiring web search evidence use Tavily (`WEB_SEARCH`) or a grounding-capable Gemini model whose probe succeeded.
- **Separate Grounding Quota:** Grounded Gemini requests are billed/limited separately from standard text generation on Google AI Studio. GEOlytics enforces a dedicated `GEMINI_GROUNDING_DAILY_LIMIT` (default `50`) and supports per-org `ProviderBudget` overrides for `operation = 'grounding'`.

---

## 4. Resilience, Budgets, BYOK & Execution Controls

### 4.1 Atomic Redis Lua Budget Reservation (Reserve / Commit / Refund)

To eliminate TOCTOU race conditions under concurrent workers (Audit Finding #11), `apps/api/src/modules/providers/budget.ts` replaces check-then-increment with a three-phase atomic lifecycle:

1. **`reserveBudget({ orgId, provider, operation, units, credentialSource })`:**
   - Executes a single atomic **Redis Lua script** that checks all applicable period limits (e.g., daily global + operation reserve for Gemini/OpenRouter, daily + monthly credit limits for Tavily, grounding daily limit for `grounding`) and increments the counters **only if** every limit passes, setting key TTLs and returning `{ reserved, reservationId, reason?, limits }`.
   - In `NODE_ENV=test` (or Redis fallback), executes an identical synchronous in-memory atomic equivalent.
   - **Per-Org `ProviderBudget` Overrides:** Checks `provider_budgets` for `(organizationId, provider, operation, period)` overrides; absent rows fall back to platform env defaults (`GEMINI_DAILY_REQUEST_LIMIT`, `OPENROUTER_DAILY_REQUEST_LIMIT`, `TAVILY_DAILY_CREDIT_LIMIT`, `TAVILY_MONTHLY_CREDIT_LIMIT`, etc.).
   - **BYOK Policy:** Organization BYOK credentials bypass shared platform quota caps while still honoring any organization-configured `ProviderBudget` overrides.
2. **`commitReservation(reservationId)`:** Finalizes reserved units once the upstream provider was actually called—**including failed upstream calls** (429/5xx/timeout) that may still count toward upstream provider rate/quota limits. Records a `UsageRecord` with `credentialSource` (`'platform' | 'byok'`), `providerCalled: true`, `attempt`, and `latencyMs`.
3. **`refundReservation(reservationId)`:** Atomically decrements reserved counters **only** when the upstream call was **not** attempted (e.g., pre-call validation failure, fixture/cache hit before network call, or circuit breaker tripped before calling upstream).

### 4.2 AES-256-GCM BYOK Credential Resolution

Implemented in `apps/api/src/modules/providers/credentials.ts` using `encryptSecret` / `decryptSecret` (`apps/api/src/lib/crypto.ts`):

- **At-Rest Encryption:** Each key is encrypted with `aes-256-gcm` using a fresh random 96-bit IV (`crypto.randomBytes(12)`) and the 32-byte `MASTER_ENCRYPTION_KEY`, storing `ciphertext`, `iv`, `authTag`, `keyVersion`, and `last4` in `organization_api_keys` (`OrganizationApiKey`).
- **Resolution Precedence (`resolveProviderCredential`):**
  1. If `PROVIDER_MODE=fixture`, returns `{ apiKey: null, source: 'none' }`.
  2. Checks `organization_api_keys` for `(organizationId, provider)`; if present, decrypts in memory, best-effort updates `lastUsedAt`, and returns `{ apiKey, source: 'byok', last4 }`.
  3. Falls back to platform environment variable (`GEMINI_API_KEY`, `OPENROUTER_API_KEY`, or `TAVILY_API_KEY`) unless `ALLOW_BYOK_ONLY=true`.
- **Zero Plaintext Exposure:** Org-admin CRUD endpoints (`GET /providers/keys`, `PUT /providers/keys`, `DELETE /providers/keys/:provider`) return only `{ id, provider, last4, keyVersion, lastUsedAt, createdAt, updatedAt }` — plaintext keys are never returned in API responses or logged.

### 4.3 Distributed Redis Circuit Breaker

`DistributedCircuitBreaker` in `apps/api/src/modules/providers/budget.ts` stores failure counters and open-until timestamps in Redis keys `cb:<provider>:<model>` (with an in-memory fallback in `NODE_ENV=test`), sharing outage state across all worker processes and replicas:

- **Pre-Call Check & Zero Wasted Retries:** At the start of `processLlmExecute`, the worker calls `await circuitBreaker.isOpen(breakerKey)`. If open, the worker immediately marks `ProviderRun.status = 'SKIPPED_PROVIDER_UNAVAILABLE'` with `errorKind = 'CIRCUIT_OPEN'` and **returns cleanly** without throwing—consuming zero BullMQ retry attempts and zero budget units.
- **State Transitions:** `recordSuccess()` resets the breaker; consecutive upstream failures reaching the trip threshold open the breaker for its cooldown window; `GET /providers/status` surfaces live circuit-breaker health to platform admins.

### 4.4 `Retry-After` Bounded Backoff with Jitter

`computeRetryDelayMs(attempt, retryAfterMs)` in `apps/api/src/modules/providers/types.ts`:
- Honors upstream `Retry-After` headers/hints when present (clamped to `[1_000 ms, 120_000 ms]`), otherwise uses exponential backoff (`min(60_000, 2000 * 2^attempt)`).
- Applies **±20% uniform jitter** (`0.8 + random * 0.4`) to prevent thundering-herd retry spikes.
- Wired into `apps/api/src/worker.ts` via BullMQ's custom backoff strategy so retryable `ProviderError`s (`RATE_LIMITED`, `TIMEOUT`, `NETWORK`, `UPSTREAM_ERROR`) wait the computed delay, while non-retryable errors (`AUTH_FAILED`, `QUOTA_EXHAUSTED`, `MODEL_UNAVAILABLE`, `INVALID_REQUEST`, `CONTENT_FILTERED`) throw `UnrecoverableError` immediately.

### 4.5 Batch Creation, Uncached Benchmark Repetitions & Batch Resumption

- **Bulk Batch Creation (`POST /api/v1/orgs/:orgId/runs`):** Pre-generates UUIDs (`crypto.randomUUID()`) and inserts `ProviderRun` and `SearchRun` rows via `createMany`, avoiding N+1 row-by-row inserts inside the transaction.
- **Uncached Benchmark Repetitions:** LLM benchmark calls are **never** cached, so each repetition (`repetitionIndex = 0..R-1`) represents an independent stochastic sample. For web search (`processSearchExecute`), repetition `0` may hit the 24-hour Tavily Redis cache to conserve credits, while `repetitionIndex > 0` sets `SearchRequest.bypassCache = true` so multi-repetition search runs measure fresh variance.
- **Idempotent Batch Resumption (`POST /api/v1/orgs/:orgId/runs/:batchId/resume`):** Re-queues **only** retryable `FAILED` or `SKIPPED_PROVIDER_UNAVAILABLE` runs in a `PARTIAL` or `FAILED` batch (resetting them to `PENDING`), **never** duplicating or re-running `SUCCEEDED` runs, and attaches a fresh `batch.finalize` parent job to recompute final batch counts (`llmTotal`, `llmSucceeded`, `llmFailed`, `llmSkippedBudget`, `llmSkippedUnavailable`, `searchTotal`, `searchSucceeded`, `searchFailed`, `searchSkippedBudget`, `searchCacheHits`).
