# GEOlytics — Improvement Roadmap, Verification & Security Checklist

This document tracks the phased engineering upgrade addressing all 17 audit findings (Phases 1–8), documents the additive database migration and verification criteria, provides a concrete security checklist, outlines Phase 9+ product expansion, and gives a realistic product-readiness assessment.

---

## 1. Phased Implementation Roadmap

### Completed / Current Upgrade Scope (Phases 1–8)

| Phase | Scope & Primary Deliverables | Key Files |
|---|---|---|
| **Phase 1: Schema, Provenance & Secret Hardening** | Additive Prisma migration `0002_integrity_provenance_gemma_goldset` (zero destructive drops); production secret startup guard (`isPlaceholderSecret`); shared enums (`SEARCH_GROUNDING`, `CHANGE_STATUSES`, `MODEL_ROUTING_STATUSES`, `ANNOTATION_PURPOSES`, `AUDIT_TARGET_KINDS`, `RENDER_MODES`, `FINDING_ASSERTIONS`, `BYOK_PROVIDERS`) & Zod schemas; IP-pinned SSRF guard (`pinnedFetch`). | `apps/api/prisma/schema.prisma`, `apps/api/prisma/migrations/0002_integrity_provenance_gemma_goldset/migration.sql`, `apps/api/src/config/env.ts`, `apps/api/src/lib/ssrf-guard.ts`, `packages/shared/src/enums.ts`, `packages/shared/src/schemas.ts` |
| **Phase 2: Direct Google Gemini API & Self-Hosted SearXNG Migration** | First-party `GeminiProvider` via `@google/genai` SDK defaulting to `gemini-3.5-flash-lite` (primary) and `gemini-3.1-flash-lite` (secondary) with `thinkingLevel: "medium"`, 1,200-token output limit, strict no-silent-model-switching, and `classifyModelRouting` (`MATCH \| VARIANT \| MISMATCH \| UNKNOWN`); self-hosted `SearxngProvider` (`searxng/searxng:latest` internal-only Docker, concurrency 1, 1.5s pacing, 24h Redis cache, `unresponsive_engines` monitoring) replacing Tavily for new default searches via additive migration `0003_searxng_search_provider`; historical OpenRouter & Tavily records preserved. | `apps/api/src/modules/providers/types.ts`, `apps/api/src/modules/providers/gemini.ts`, `apps/api/src/modules/providers/searxng.ts`, `infra/searxng/settings.yml`, `apps/api/prisma/migrations/0003_searxng_search_provider/migration.sql`, `apps/api/src/modules/providers/seed.ts`, `scripts/probe-gemini.ts` |
| **Phase 3: Multi-Tenant BYOK, Atomic Budgets & Resilient Execution** | AES-256-GCM BYOK CRUD (`GET/PUT/DELETE /providers/keys`); per-org `ProviderBudget` overrides (`GET/PUT /providers/budgets`); atomic Redis Lua `reserveBudget`/`commitReservation`/`refundReservation`; `DistributedCircuitBreaker` marking `SKIPPED_PROVIDER_UNAVAILABLE` without wasting retries; `Retry-After` bounded jitter backoff in BullMQ; bulk `createMany` batch creation; `BenchmarkConfig` full content hashing; `POST /runs/:batchId/resume`; uncached benchmark repetitions; non-destructive `processAnalyzeResponse` (`supersededAt` + `ResponseFeatureSnapshot`); entity/sentiment analysis on `SearchResult` rows. | `apps/api/src/modules/providers/credentials.ts`, `apps/api/src/modules/providers/budget.ts`, `apps/api/src/modules/providers/router.ts`, `apps/api/src/modules/runs/router.ts`, `apps/api/src/modules/responses/router.ts`, `apps/api/src/modules/content/router.ts`, `apps/api/src/jobs/processors.ts`, `apps/api/src/worker.ts` |
| **Phase 4: Statistical Inference & Analytics Integrity** | Deterministic `mulberry32` seeded 2,000-resample percentile bootstrap CIs (`bootstrapProportionCi`, `bootstrapShareOfVoiceCi`), paired period comparisons (`SUPPORTED \| INCONCLUSIVE \| INSUFFICIENT_EVIDENCE`), Benjamini-Hochberg FDR control; macro-averaged unconditional prominence & valid-rank-only conditional prominence; mention-level net sentiment separated from aspect-level `byAspect`; consistent filter propagation across all analytics endpoints; prompt-level repetition averaging in opportunity scoring. | `apps/api/src/modules/analytics/stats.ts`, `apps/api/src/modules/analytics/metrics.ts`, `apps/api/src/modules/analytics/router.ts`, `apps/api/src/modules/opportunities/router.ts` |
| **Phase 5: Human Gold Set, Blind Annotation & ML Evaluation** | Unbiased stratified `sampleForGoldEvaluation` vs. `sampleForActiveLearning` across complete eligible dataset; blind first-pass `AnnotationTask` / append-only `AnnotationLabel` / `Adjudication` / versioned immutable `GoldSet` workflow; `cohensKappa` & `krippendorffsAlpha`; non-mutating `ml-service` `POST /v1/evaluate` (`evaluation.py`) with accuracy/Macro-F1 CIs, confusion matrix, brand/aspect error slices, 10-bin ECE, Brier score, and paired baseline comparison; frozen Gold Set promotion gate on `POST /ml/models/:modelId/activate`. | `apps/api/src/modules/annotations/sampling.ts`, `apps/api/src/modules/annotations/agreement.ts`, `apps/api/src/modules/annotations/router.ts`, `apps/api/src/modules/ml/client.ts`, `ml-service/app/evaluation.py`, `ml-service/app/main.py` |
| **Phase 6: Hardened Website Audits, JS Renderer & Diff Comparison** | IP-pinned `pinnedFetch` on every hop in `auditor.ts`; canonical, heading-hierarchy, Schema.org property, and inbound-link/orphan checks; `FindingAssertion` (`OBSERVED \| RECOMMENDATION \| INFERRED`); competitor public audits (`AuditTargetKind`) with stricter page caps and polite delays; optional isolated Playwright renderer (`renderer.ts` + hardened Docker `renderer` profile) with request-policy SSRF blocking; `compareSiteAudits` (`GET /audits/:auditId/compare/:otherAuditId`). | `apps/api/src/modules/audits/auditor.ts`, `apps/api/src/modules/audits/renderer.ts`, `apps/api/src/modules/audits/compare.ts`, `apps/api/src/modules/audits/router.ts`, `docker-compose.yml` |
| **Phase 7: Frontend Transparency, Workbench & UI Alignment** | Fixed `EvidenceBadge.test.tsx`; added `SEARCH_GROUNDING` badge, `ChangeStatusBadge`, `EvidenceStrip`, `ModelRoutingBadge`; surfaced bootstrap CIs, mention-level vs. aspect-level sentiment, routing mismatches, API-not-consumer framing, batch resume button, competitor/JS audit controls & diff view, org BYOK management, Gemini probe control, and interactive blind human annotation & Gold Set workbench. | `apps/web/src/components/EvidenceBadge.tsx`, `apps/web/src/lib/api.ts`, `apps/web/src/pages/*` |
| **Phase 8: Documentation & Comprehensive Regression Test Suite** | Architecture/audit/methodology/provider/roadmap documentation plus targeted Vitest and Pytest regression suites covering integrity, statistics, providers, Gold Sets, audits, and ML evaluation. | `docs/PRODUCT_GAP_AUDIT.md`, `docs/MEASUREMENT_METHODOLOGY.md`, `docs/PROVIDER_INTEGRATION_DESIGN.md`, `docs/IMPROVEMENT_ROADMAP.md`, `apps/api/test/*.test.ts`, `ml-service/tests/test_ml_service.py` |

### Future Roadmap (Phase 9+)

| Phase | Target Capabilities | Key Requirements & Guardrails |
|---|---|---|
| **Phase 9A: Business Impact Attribution (GA4 & GSC)** | Read-only OAuth integration with **Google Search Console** and **Google Analytics 4**; daily organic clicks, impressions, CTR, AI-referrer sessions (`chatgpt.com`, `perplexity.ai`, `gemini.google.com`), and conversion overlays mapped to `ContentBrief` publication dates. | Strictly separate `BUSINESS_ANALYTICS` surface; encrypted OAuth refresh tokens via AES-256-GCM; explicit correlation-not-causation disclaimers. |
| **Phase 9B: Additional First-Party Providers** | Native `LlmProvider` / `SearchProvider` adapters for **OpenAI Responses API** (with optional web search tool), **Anthropic Claude Messages API**, and **Perplexity Sonar API** (with native structured citations). | Reuse `ProviderCapabilities`, `classifyModelRouting`, BYOK credentials, atomic Redis Lua budgets, and `SEARCH_GROUNDING` / `PROVIDER_CITATION` separation. |
| **Phase 9C: Scheduled Cadence & Alerting** | UI-configured BullMQ repeatable benchmark schedules (`RunTrigger = SCHEDULED`), pre-flight quota checks, webhook/email notifications for `SUPPORTED` visibility shifts or circuit-breaker outages. | Alert only on `SUPPORTED` changes passing Benjamini-Hochberg FDR control to prevent alert fatigue. |
| **Phase 9D: Citation Reachability & Coreference NLP** | Optional IP-pinned SSRF-safe citation reachability checker (`CitationVerifyStatus`) and sentence-window pronoun coreference for brand sentiment, gated by frozen human Gold Set evaluation. | Must beat active sentiment/entity baseline on a frozen Gold Set before promotion. |

---

## 2. Database Migration & Compatibility (`0002_integrity_provenance_gemma_goldset`)

Location: `apps/api/prisma/migrations/0002_integrity_provenance_gemma_goldset/migration.sql`

- **Strictly Additive & Non-Destructive:** Contains zero `DROP TABLE` or `DELETE` statements on historical observations, `brand_mentions`, `sentiment_predictions`, `llm_models`, or `model_versions`.
- **Enum Extensions:** `ProviderRunStatus += SKIPPED_PROVIDER_UNAVAILABLE`; `EvidenceType += SEARCH_GROUNDING`; `ProviderName += GEMINI`; plus new enums `MeasurementSurface`, `AnnotationPurpose`, `AnnotationTaskStatus`, `LabelSource`, `GoldSetStatus`, `AuditTargetKind`, `RenderMode`, `FindingAssertion`.
- **New Tables:** `benchmark_configs`, `response_feature_snapshots`, `provider_budgets`, `annotation_tasks`, `annotation_labels`, `adjudications`, `gold_sets`, `gold_set_items`, `evaluation_runs`.
- **Historical Defaults:** Existing rows in `provider_runs`, `ai_responses`, and `response_features` safely default `provider` / `provider_key` to `'openrouter'`; existing `search_runs` default `provider_key` to `'tavily'` and `repetition_index` to `0`; existing `brand_mentions` have `superseded_at = NULL` (active); existing `site_audits` default to `target_kind = 'OWN'` and `render_mode = 'STATIC'`.
- **Search Run Constraint Update:** Replaces `search_runs_batch_prompt_key` with `search_runs_batch_prompt_provider_rep_key` on `(run_batch_id, prompt_id, provider_key, repetition_index)` to support multi-provider and multi-repetition web searches.

---

## 3. Verification Criteria

Before any release is considered ready, the following automated verification suite must pass cleanly:

1. **Prisma Schema Validation:**
   ```bash
   DATABASE_URL="postgresql://x:x@localhost:5432/x" npx --workspace=@geolytics/api prisma validate
   ```
2. **Workspace TypeScript Typechecks & Production Builds:**
   ```bash
   npm run typecheck
   npm run build
   ```
3. **Node / TypeScript Unit & Integration Tests (`@geolytics/shared`, `@geolytics/api`, `@geolytics/web`):**
   ```bash
   npm test
   ```
   Covering:
   - `apps/api/test/core.test.ts`: core auth, domain normalization, classifiers, existing regression checks.
   - `apps/api/test/integrity.test.ts`: production secret rejection, non-destructive re-analysis, `BenchmarkConfig` hashing, `classifyModelRouting`, IP-pinned SSRF lookup.
   - `apps/api/test/stats.test.ts`: prompt-level averaging, seeded 2,000-resample bootstrap CIs, prominence denominators & missing ranks, paired period comparison (`SUPPORTED` / `INCONCLUSIVE` / `INSUFFICIENT_EVIDENCE`), Benjamini-Hochberg FDR, mention-level net sentiment.
   - `apps/api/test/providers.test.ts`: `GeminiProvider` (mocked SDK including `systemInstruction` fallback & grounding chunk extraction), `probeGeminiCapabilities`, atomic budget reserve/commit/refund & failed-call accounting, `DistributedCircuitBreaker`, `computeRetryDelayMs`, AES-256-GCM BYOK encrypt/decrypt.
   - `apps/api/test/goldset.test.ts`: unbiased stratified Gold Set sampling vs. Active Learning sampling across complete dataset, Cohen's $\kappa$, Krippendorff's $\alpha$, low-agreement warnings.
   - `apps/api/test/audits.test.ts`: canonical/schema/heading/assertionType HTML checks, `evaluateRendererRequestPolicy` SSRF blocking, `compareSiteAudits` diff.
   - `apps/web/src/components/EvidenceBadge.test.tsx`: evidence badges, `ChangeStatusBadge`, sample-size thresholds.
4. **Python ML Service & Training Tests:**
   ```bash
   ML_MODE=stub pytest ml-service/tests
   PYTHONPATH=ml-training pytest ml-training/tests
   ```
   Verifying `ml-service/app/evaluation.py`, `POST /v1/evaluate` non-mutating behavior, ECE/Brier calibration, and `ml-service` inference/import safety.
5. **Live Gemini / Gemma Probe (executed `2026-12-20`):**
   ```bash
   npx tsx scripts/probe-gemini.ts --model gemma-4-26b-a4b-it
   ```
   **Recorded Live Verification (`2026-12-20T16:27:10.650Z`):**
   - **Direct generation (`gemma-4-26b-a4b-it`):** Verified live (`supported: true`, `servedModel: "gemma-4-26b-a4b-it"`, `modelRouting: "MATCH"`, `latencyMs: 21574`, `promptTokens: 18`).
   - **Google Search grounding (`tools: [{ googleSearch: {} }]`):** Returned HTTP `503` (`UPSTREAM_ERROR`, `supported: false`, 0 citations / 0 queries). Grounding therefore remains unverified with `GEMINI_GROUNDING_ENABLED=false`, and Tavily remains preserved as the optional independent `WEB_SEARCH` provider.

---

## 4. Security Checklist

| Control Area | Implemented Safeguard | Verification Point |
|---|---|---|
| **Production Secret Hygiene** | `loadEnv()` rejects missing, placeholder (`change_me*`, `dev_*`, `replace_me*`), repeating-character, or short values for `SESSION_SECRET` ($\ge 32$ chars), `MASTER_ENCRYPTION_KEY` (64 hex chars), and `ML_SERVICE_TOKEN` ($\ge 24$ chars) whenever `NODE_ENV=production`. | `apps/api/src/config/env.ts` |
| **BYOK & Secret Log Redaction** | Organization API keys encrypted at rest with AES-256-GCM (random 96-bit IV + auth tag); API responses return only `last4` and metadata; Pino logger redacts `*.GEMINI_API_KEY`, `req.headers["x-goog-api-key"]`, `*.OPENROUTER_API_KEY`, `*.TAVILY_API_KEY`, and `*.apiKey`; never logged or exposed to non-admin members. | `apps/api/src/lib/crypto.ts`, `apps/api/src/lib/logger.ts`, `apps/api/src/modules/providers/credentials.ts` |
| **Tenant Isolation & RBAC** | Every `/api/v1/orgs/:orgId/*` route enforces `requireAuth → requireCsrf → requireOrgContext`; platform-wide provider status, Gemini probe, and ML model activation require `requireRole('ADMIN')` + `requirePlatformAdmin`; audit comparison enforces org ownership on both audits. | `apps/api/src/app.ts`, `apps/api/src/middleware/` |
| **IP-Pinned SSRF & DNS Rebinding Protection** | `validateOutboundUrl` rejects non-http(s), embedded credentials, non-80/443 ports, IP literals, `.local`/`.internal`, unregistered domains, and private/loopback/link-local/CGNAT/reserved IPv4 & IPv6 ranges. `pinnedFetch` binds the `undici` `Agent` TCP socket to the validated IP via `createPinnedLookup` while preserving TLS SNI and certificate hostname checks on every hop (max 3 manual redirects). | `apps/api/src/lib/ssrf-guard.ts`, `apps/api/src/modules/audits/auditor.ts` |
| **Isolated Playwright JS Renderer** | Disabled by default (`AUDIT_JS_RENDER_ENABLED=false`). When enabled, executes inside an isolated context (`serviceWorkers: 'block'`, `acceptDownloads: false`, zero cookies/storage) with `page.route('**/*', ...)` intercepting every request via `evaluateRendererRequestPolicy` (allowing only `document`, `script`, `xhr`, `fetch`, `stylesheet` over `GET`/`HEAD`; blocking non-http(s), WebSockets, media/downloads, unregistered hosts, and private IPs), routing allowed subrequests through `pinnedFetch` without cookies/auth headers, and enforcing per-page request (`RENDERER_DEFAULT_MAX_REQUESTS = 50`), byte, and timeout caps (or delegating to `RENDERER_SERVICE_URL`). Optional Docker `renderer` service runs under `profiles: ["renderer"]` with `read_only: true`, `no-new-privileges:true`, `mem_limit: 512m`, `cpus: "0.5"`, isolated from Postgres/Redis. | `apps/api/src/modules/audits/renderer.ts`, `docker-compose.yml` |
| **ML Artifact Safety** | `ml-service` import CLI enforces ZipSlip protection, rejects pickle formats (`.bin`/`.pt`/`.pkl`), verifies SHA-256 checksums, requires `safetensors` + `DistilBertForSequenceClassification` allow-list + `trust_remote_code=False`, and authenticates internal calls via timing-safe `X-Internal-Token`. | `ml-service/app/main.py`, `ml-service/app/sentiment.py` |
| **CSV Formula Injection & Audit Trail** | Annotation CSV exports neutralize leading `=`, `+`, `-`, `@`, `\t`, `\r` cells; critical mutations (run triggers, BYOK updates, model activation/overrides, brief approvals, audits) write to `audit_events`. | `apps/api/src/modules/annotations/router.ts`, `apps/api/src/modules/audit-log/service.ts` |

---

## 5. Realistic Product-Readiness Assessment & Remaining Limitations

### What Is Production-Ready Today
- **Measurement Integrity & Reproducibility:** Non-destructive re-analysis, immutable `BenchmarkConfig` hashing, requested-vs-served routing detection, prompt-level repetition averaging, seeded 2,000-resample bootstrap CIs, paired period comparisons with Benjamini-Hochberg FDR control, and strict evidence-type separation make GEOlytics statistically defensible for controlled LLM benchmarking.
- **Multi-Tenant Provider Operations:** Direct Google Gemini / Gemma support (`@google/genai`), encrypted org BYOK keys, atomic Redis Lua budgets, per-org budget overrides, distributed circuit breakers, `Retry-After` jittered backoff, and partial-batch resumption eliminate the primary single-tenant and reliability bottlenecks.
- **Security Posture:** Production secret enforcement, IP-pinned SSRF/DNS-rebinding mitigation, hardened optional JS rendering, and RBAC/CSRF/audit logging meet solid baseline SaaS security expectations.
- **ML Evaluation Infrastructure:** Blind double-review annotation, IAA ($\kappa$/$\alpha$), immutable frozen Gold Sets, calibration metrics (ECE/Brier), and Gold Set promotion gating provide the full governance loop needed to validate sentiment models honestly.

### Remaining Limitations to Communicate Clearly
1. **`geolytics-aspect-sentiment v1.0.0` Still Awaits Human Gold Set Verification:** The infrastructure to create a frozen human-verified Gold Set and run `POST /ml/models/:modelId/evaluate` is now built, but organizations must actually annotate and freeze a representative human Gold Set (recommended $\ge 250$ double-reviewed items with $\kappa \ge 0.60$) before treating sentiment accuracy as human-verified. Until then, v1.0.0's `0.6798` Macro-F1 / `79.90%` accuracy remains an LLM-assisted development benchmark, and minority `MIXED` sentiment (`0.4211` F1) remains challenging.
2. **Google Search Grounding Requires Billing Tier (Replaced by Self-Hosted SearXNG for Zero-Cost `WEB_SEARCH`):** Controlled live probing on `2026-12-21` confirmed `gemini-3.5-flash-lite` and `gemini-3.1-flash-lite` achieve 100% pass rate (3.0–4.4s avg, exact `MATCH` routing; `thinkingLevel: "medium"` verified live on both models), while Google Search grounding returned `429 QUOTA_EXHAUSTED` across all tested free-tier Gemini models. Accordingly, `GEMINI_GROUNDING_ENABLED` remains `false`, self-hosted **SearXNG** (internal Docker, concurrency 1, 1.5s pacing, 24h Redis cache) is the default zero-cost `WEB_SEARCH` provider, and historical Tavily records/adapters are preserved without being used for new searches. Upstream search engines queried by SearXNG can still rate-limit high-volume bursts from a single IP, so polite pacing and `unresponsive_engines` monitoring remain required.
3. **API Benchmarks Do Not Measure Consumer AI App Rankings or Traffic Impact:** Controlled API measurements cannot replicate consumer ChatGPT/Gemini/Perplexity personalization or Google AI Overviews, and GA4/GSC business attribution is deferred to Phase 9.
4. **Crawl Scope Bounds:** Website GEO audits remain intentionally bounded (`maxPages <= 25` for own sites, `<= 10` for public competitor domains, respecting `robots.txt`) to remain polite and resource-safe; full enterprise site crawling (thousands of URLs) is out of scope.
5. **Single-Region Execution:** Prompt `country` and `language` metadata are recorded and injected into prompt text / Tavily locale parameters where supported, but API requests originate from the host server's egress region rather than geo-distributed residential proxies.
