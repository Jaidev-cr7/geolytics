# GEOlytics — General-Purpose AI Search Visibility Intelligence Platform

GEOlytics is a full-stack, multi-tenant **AI Search Visibility Intelligence** platform designed for **any brand in any industry** — SaaS, cloud & developer tools, banking & financial services, healthcare, e-commerce & retail, automotive, travel, education, cybersecurity, consumer goods, and beyond.

It helps teams measure how their brand and competitors appear in **controlled LLM benchmark runs** (via direct Google Gemini API — `gemini-3.5-flash-lite` primary, `gemini-3.1-flash-lite` secondary) and **independent web-search evidence** (via self-hosted **SearXNG** on the internal Docker network; historical OpenRouter and Tavily records are preserved), run target-conditioned aspect sentiment analysis, track historical visibility trends with bootstrap confidence intervals, surface explainable GEO opportunities, generate brand-grounded content briefs, and run IP-pinned SSRF-guarded website GEO audits.

> **Measurement Framing:** GEOlytics strictly separates controlled LLM benchmark observations (`LLM_BENCHMARK`), provider-returned citations (`PROVIDER_CITATION`), unverified URLs stated in model text (`MODEL_STATED_URL`), search grounding (`SEARCH_GROUNDING`), and independent web-search results (`WEB_SEARCH`). It does **not** claim to measure consumer ChatGPT, Perplexity, Gemini, or Google AI Overview rankings, and it does not interpret prompt execution counts as consumer search volume.

---

## Core Product Workflow

**Monitor → Compare → Diagnose → Explain → Improve → Measure again**

1. **Multi-Tenant Authentication, Onboarding & RBAC:** Session-cookie + CSRF-protected authentication (with Redis-backed Forgot/Reset Password), organization workspaces, member roles (`ADMIN`, `ANALYST`, `VIEWER`), platform-admin model governance controls, and audit logging.
2. **Industry-Agnostic Brand & Competitor Management:** Register a primary brand and up to 25 competitors across any sector. Industry is flexible metadata — never a restriction. Configure official websites, descriptions, products & services, target countries, target audience, active/paused monitoring status, competitor-to-primary-brand relationships, and entity aliases (`NAME`, `PRODUCT`, `ABBREVIATION`, `MISSPELLING`, including ambiguous aliases with context keywords).
3. **Live Check & Brand-Independent Prompt Monitoring:** Execute immediate single-sample Live Checks (`n = 1`, explicitly marked as qualitative observations) or organize monitored buyer prompts by topic, persona, intent, and optional target brand. Run repeated controlled benchmark batches (default 3–5 reps, medium thinking, 1,200-token limit) via direct Google Gemini API (`gemini-3.5-flash-lite` primary, `gemini-3.1-flash-lite` secondary, strict requested-vs-served model routing without silent mid-run switching) and/or independent self-hosted **SearXNG** web searches (concurrency 1, ~1.5 s polite pacing, 24 h Redis caching, unresponsive-engine monitoring).
4. **Entity Extraction & Target-Conditioned Sentiment Analysis:**
   - Dynamic longest-match exact, alias, and fuzzy entity extraction with keyword disambiguation — works for any user-configured brand name or alias.
   - Multi-aspect detection (`PRICING`, `QUALITY`, `FEATURES`, `EASE_OF_USE`, `SUPPORT`, `RELIABILITY`, `PERFORMANCE`, `SECURITY_PRIVACY`, `INTEGRATIONS`, `GENERAL`).
   - Four-class target-brand & aspect-conditioned sentiment classification (`POSITIVE`, `NEGATIVE`, `NEUTRAL`, `MIXED`) via the internal FastAPI ML service, keeping the active production `v1.0.0` model and pretrained baseline fallback intact while general-purpose V3 model training proceeds separately.
5. **Visibility, Competitor & Historical Analytics:** Prompt-level averaged mention rate and share of voice with 2,000-resample seeded bootstrap 95% confidence intervals, paired period-over-period comparisons (`SUPPORTED`, `INCONCLUSIVE`, `INSUFFICIENT_EVIDENCE`) with Benjamini-Hochberg FDR adjustment, mention-level net sentiment, requested-vs-served model routing breakdowns, single-observation-safe historical trends, and source/domain ownership breakdowns.
6. **Opportunities & Brand-Grounded Content Studio:** Explainable prompt-gap opportunity detection and evidence-backed content brief generation grounded in verified benchmark excerpts, independent web search sources, and brand metadata (industry, products & services, target audience, competitors), with automatic stripping of unverified URLs.
7. **IP-Pinned SSRF-Guarded & JS-Rendered Website GEO Audits:** Static HTML and optional isolated Playwright/Chromium JS-rendered auditing across the primary brand domain and registered public competitor domains (`robots.txt`-compliant, IP-pinned DNS-rebinding protection across redirects, private-IP/localhost blocking), with canonical, heading, Schema.org, internal-linking checks, `OBSERVED` / `RECOMMENDATION` / `INFERRED` classification, and historical audit comparisons.
8. **Human Gold Set Evaluation & Model Governance:** Separate uncertainty-prioritized Active Learning exports and unbiased stratified Gold Set sampling, blind multi-reviewer annotation and adjudication with Cohen's kappa / Krippendorff's alpha, `/v1/evaluate` macro-F1 & calibration reporting, Gold Set promotion gating, safetensors-only model validation/import CLI, and versioned activation with baseline fallback.

---

## Architecture & Technology Stack

### Service Interaction Flow

1. **React Frontend (`apps/web`) → Nginx → Express API (`apps/api`):** The browser loads the dark-plum glassmorphism React SPA served by Nginx on port `8080`, which reverse-proxies `/api/v1/*` requests to the Express API over the internal Docker network with HttpOnly session-cookie and CSRF authentication.
2. **Express API (`apps/api`) → PostgreSQL & Redis:** Handles tenant-scoped CRUD, auth/RBAC, AES-256-GCM encrypted BYOK credentials, analytics queries, and enqueues asynchronous jobs onto BullMQ queues backed by Redis.
3. **BullMQ Worker (`apps/api`) → External Providers, Internal SearXNG & FastAPI ML Service (`ml-service`):** Executes queued Google Gemini API benchmark calls (with atomic Redis Lua budgets, distributed circuit breakers, and `Retry-After` backoff) and self-hosted SearXNG web searches (`http://searxng:8080`, concurrency 1, 1.5 s pacing, 24 h Redis cache), persists raw observations to PostgreSQL, and calls `http://ml-service:8000` (with `X-Internal-Token`) for entity extraction, aspect detection, embeddings, and 4-class sentiment inference.
4. **FastAPI ML Service (`ml-service`) → Persistent `ml_artifacts` Volume:** Runs CPU-only PyTorch/Transformers inference inside the internal Docker network, loads staged Safetensors checkpoints from `/artifacts/sentiment/`, persists the active model pointer in `/artifacts/sentiment/active_model.json`, and retains `distilbert-baseline (baseline-v1)` as a built-in fallback.

| Layer | Stack | Role |
|---|---|---|
| **Frontend (`apps/web`)** | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, React Router, Recharts, Lucide, Nginx | Premium dark glassmorphism multi-tenant SPA served on `http://localhost:8080` |
| **Backend API (`apps/api`)** | Node.js 20, Express, TypeScript, Prisma 5, Zod, Pino, Helmet | REST API (`/api/v1`), auth/CSRF, RBAC, BYOK encryption, provider budgets, Gold Set & model registry endpoints |
| **Background Worker (`apps/api`)** | BullMQ 5 + Redis 7 | Asynchronous Gemini benchmarks, SearXNG web searches, non-destructive entity/sentiment analysis, opportunity detection, static & Playwright website audits |
| **Database** | PostgreSQL 16 + `pgvector` | Normalized multi-tenant schema, industry-agnostic brand profiles, versioned mentions, citations, web sources, sentiment predictions, Gold Sets, model versions, audit logs |
| **ML Service (`ml-service`)** | Python 3.11, FastAPI, Uvicorn, PyTorch (CPU), Hugging Face Transformers, Safetensors | Internal-network NLP service (`/v1/entities/extract`, `/v1/aspects/detect`, `/v1/sentiment/predict`, `/v1/evaluate`, `/v1/embeddings`, `/v1/models/activate`) |
| **External & Search Providers** | Google Gemini API (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`), Self-Hosted SearXNG (`searxng/searxng:latest`, internal-only Docker) | Zero-cost controlled LLM benchmarks & independent web search (offline `fixture` mode supported; legacy OpenRouter & Tavily adapters/data preserved) |

### Repository Layout

```text
.
├── apps/
│   ├── api/                  # Express REST API, BullMQ worker, Prisma schema, migrations & tests
│   └── web/                  # React + Vite + Tailwind glassmorphism SPA + Nginx reverse proxy config
├── packages/
│   └── shared/               # Shared Zod schemas, enums, and domain types
├── infra/
│   └── searxng/              # Internal-only self-hosted SearXNG JSON configuration
├── ml-service/               # FastAPI ML service, model registry, /v1/evaluate, import CLI, pytest suite
├── ml-training/              # Reproducible Colab DistilBERT fine-tuning scripts, configs & tests
├── scripts/
│   ├── smoke.sh              # End-to-end offline fixture smoke test
│   └── probe-gemini.ts       # Controlled live Gemini capability & grounding probe
├── docker-compose.yml        # Full stack (postgres, redis, searxng, ml-service, api, worker, web, backup)
├── docker-compose.override.yml
├── docker-compose.test.yml
├── .env.example              # Safe template with fixture-mode defaults
└── README.md
```

---

## Local Setup & Docker Deployment

### Prerequisites
- Docker Engine & Docker Compose v2
- (Optional for local non-Docker development) Node.js `>= 20` and Python `3.11+`

### 1. Environment Variables

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

- **Offline fixture mode (default, zero API keys required):** Leave `PROVIDER_MODE=fixture`.
- **Live zero-cost mode (Google Gemini API + Self-Hosted SearXNG):** Edit `.env` and set:
  - `PROVIDER_MODE=live`
  - `DEFAULT_LLM_PROVIDER=gemini`
  - `DEFAULT_SEARCH_PROVIDER=searxng`
  - `GEMINI_API_KEY=<your-google-ai-studio-key>`
  - `GEMINI_MODEL=gemini-3.5-flash-lite`
  - `GEMINI_BENCHMARK_MODELS=gemini-3.5-flash-lite,gemini-3.1-flash-lite`
  - `GEMINI_THINKING_LEVEL=medium`
  - `DEFAULT_BENCHMARK_MAX_TOKENS=1200`
  - Strong random values for `SESSION_SECRET`, `MASTER_ENCRYPTION_KEY` (64 hex chars: `openssl rand -hex 32`), `ML_SERVICE_TOKEN`, `POSTGRES_PASSWORD`, and `REDIS_PASSWORD` (enforced on startup when `NODE_ENV=production`).
  - `PLATFORM_ADMIN_EMAILS=<your-admin-email>` (required to manage platform quotas and evaluate/activate ML models).
  - SearXNG starts automatically inside Docker (`http://searxng:8080`, no public ports exposed) with zero API keys required.

> Never commit `.env`, API keys, database dumps, collected datasets, or local model weights/ZIPs to Git.

### 2. Start the Stack & Apply Migrations

```bash
docker compose up -d --build
docker compose exec -T api npx prisma migrate deploy
```

Verify service health and readiness:

```bash
docker compose ps
curl -sS http://localhost:8080/api/v1/health/ready
```

Expected readiness response:

```json
{"status":"ok","checks":{"db":true,"redis":true,"ml":true}}
```

### 3. Brand Onboarding & First Benchmark

1. Open `http://localhost:8080` in your browser and register your workspace on `/register`.
2. Open **Brands & Profiles** (`/brand`) to register your primary brand (name, official website, industry metadata, products & services, target regions, target audience, and aliases) and any number of competitors (up to 25 per workspace).
3. Open **Prompts** (`/prompts`) to add buyer research questions (optionally associated with a specific brand) or jump directly into **Live Check** (`/live-check`) for an immediate single-sample inspection.
4. Launch repeated **Benchmark Runs** (`/runs`) across 3–5 repetitions, then inspect **Overview**, **Competitors & Sentiment**, **Visibility Trends**, **Sources & Domains**, **Opportunities**, **Content Studio**, and **Website Audits**.

---

## Sentiment Model Architecture, V3 General-Purpose Evaluation & Governance

GEOlytics runs **`geolytics-aspect-sentiment` (`v3.0.0`)** in production (Safetensors CPU inference inside `ml-service`, ~`18.7 ms` avg / `18.2 ms` median single-item latency on CPU), while preserving **`v1.0.0`** and the pretrained baseline (`distilbert-baseline`, `baseline-v1`) as immediate hot-swappable rollback options.

### Input Contract (`input_format_version = 1`)
Training and FastAPI inference (`ml-service/app/sentiment.py`) share the exact same dynamic target-conditioned input encoding (no fixed brand list):
- `segment_a`: `"{target_brand} | {ASPECT}"`
- `segment_b`: context text with the first case-insensitive word-bounded match of `target_brand` wrapped in `<t>...</t>`
- Canonical 4-class label map: `0: POSITIVE`, `1: NEGATIVE`, `2: NEUTRAL`, `3: MIXED`
- Post-hoc temperature scaling (`calibration_temperature = 1.3785` for V3) applied to logits before softmax.

### V3 Training Provenance & Head-to-Head Evaluation (`n = 3,837` Untouched Holdouts)
- **Winning candidate:** `cand_b_v1_warmstart_lr2e5` — warm-started from `geolytics-aspect-sentiment:v1.0.0` (`distilbert-base-uncased`, LR `2e-5`, 4 epochs, batch size 32, max length 256, temperature `1.3785`).
- **Dataset:** `10,293` accepted target-conditioned examples across **141 brands** and **32 industries** (`5,638` train / `818` validation / `772` seen-brand test / `1,755` unseen-brand test / `1,310` unseen-industry test), with zero URL/page/near-duplicate leakage across splits.
- **Annotation provenance:** Dual-model Gemini (`gemini-3.5-flash-lite` + `gemini-3.1-flash-lite`) adjudicated annotations (4-class agreement `89.02%`, Cohen's κ `0.8320`) — **not** independently human-verified ground truth.

| Holdout Strategy | Model | n | Accuracy | Macro-F1 (95% CI) | Neg Recall | Mixed Recall | ECE | Brier |
|---|---|---:|---:|---|---:|---:|---:|---:|
| **Seen-Brand, Unseen-Source** | V1 Production (frozen) | 772 | 53.76% | 0.4770 `[0.4381, 0.5191]` | 77.42% | 23.68% | 0.1420 | 0.6139 |
| **Seen-Brand, Unseen-Source** | V2 Baseline (frozen) | 772 | 71.50% | 0.6548 `[0.6069, 0.6988]` | 83.33% | 44.74% | 0.1921 | 0.4839 |
| **Seen-Brand, Unseen-Source** | **V3 (`v3.0.0`)** | 772 | **79.66%** | **0.7444** `[0.6984, 0.7864]` | **83.33%** | **57.89%** | **0.0495** | **0.2856** |
| **Unseen-Brand (28 brands)** | V1 Production (frozen) | 1,755 | 53.22% | 0.4813 `[0.4550, 0.5074]` | 75.54% | 32.98% | 0.1476 | 0.5999 |
| **Unseen-Brand (28 brands)** | V2 Baseline (frozen) | 1,755 | 70.71% | 0.6277 `[0.5984, 0.6565]` | 75.34% | 34.04% | 0.1838 | 0.4667 |
| **Unseen-Brand (28 brands)** | **V3 (`v3.0.0`)** | 1,755 | **80.28%** | **0.7305** `[0.7016, 0.7588]` | **83.37%** | **50.00%** | **0.0444** | **0.2805** |
| **Unseen-Industry (4 sectors)** | V1 Production (frozen) | 1,310 | 55.19% | 0.4867 `[0.4551, 0.5178]` | 74.16% | 32.20% | 0.1258 | 0.5874 |
| **Unseen-Industry (4 sectors)** | V2 Baseline (frozen) | 1,310 | 70.61% | 0.6391 `[0.6036, 0.6736]` | 77.51% | 44.07% | 0.1858 | 0.4671 |
| **Unseen-Industry (4 sectors)** | **V3 (`v3.0.0`)** | 1,310 | **80.99%** | **0.7495** `[0.7121, 0.7818]` | **83.49%** | **55.93%** | **0.0487** | **0.2754** |

- **Payment-domain retention:** `fintech_and_payments` Macro-F1 `0.7628` across combined test (`n = 143`), `0.7111` on seen-brand test (`n = 100`).
- **Historical V1/V2 note:** V1's original `0.6798` Macro-F1 (`n = 209` payment-only test) and V2's original `0.6589` Macro-F1 (`n = 541` payment-only test) were measured on different payment-only test splits; the table above is the controlled head-to-head comparison on identical general-purpose holdouts.

### Independent Human-Annotated Public Benchmark Evaluation (Frozen `v3.0.0`)
To evaluate `v3.0.0` independently of Gemini annotations, we ran zero-contamination evaluations (`0` exact text overlap with V3 training) on three publicly available human-annotated NLP test sets, preserving original human labels:

| Public Human Benchmark | Provenance & Role | n | Projected Acc / Macro-F1 | Raw 4-Class Acc | Opposing-Polarity Pairs (n) | Pair Exact Acc (4-Class) | Cross-Target Leakage | MIXED FP on Opposing Pairs |
|---|---|---:|---|---:|---:|---:|---:|---:|
| **MAMS-ATSA Test** | Jiang et al. EMNLP 2019 (Apache-2.0) — multi-target conflicting ABSA | 1,336 | `53.67%` / `0.5199` (3-class) | `50.37%` | 105 | `3.81%` | `48.57%` | `35.24%` |
| **SentiHood Test** | Saeidi et al. COLING 2016 — multi-entity targeted ABSA | 1,679 | `81.66%` / `0.7794` (2-class, ECE `0.0425`) | `50.51%` | 105 | `2.86%` | `46.67%` | `27.62%` |
| **PerSenT `random_test`** | Bastan et al. COLING 2020 — entity-disjoint news stance (supporting) | 579 | `29.53%` / `0.2947` (3-class) | `29.53%` | — | — | — | — |

### Known `v3.0.0` Comparative Target-Attribution Limitation (Root Cause & V3.1 Plan)
- **Observed failure:** On `"Alpha offers excellent customer support, while Beta has poor reliability."`, `v3.0.0` predicts `MIXED` for **both** `Alpha` (expected `POSITIVE`, conf `0.7461`) and `Beta` (expected `NEGATIVE`, conf `0.6311`). Across an 8-pair controlled diagnostic suite, `v3.0.0` scores `0.0%` pair-level accuracy (`68.75%` `MIXED` FP rate), while scoring `100%` (`4/4`) on single-target controls.
- **Root cause:** Only `16` of `5,638` V3.0 training rows (`0.28%`) were paired same-text opposing-polarity examples, compared to `362` `MIXED` rows (`6.4%`). The classifier learned a shortcut predicting `MIXED` whenever positive and negative cues co-occur anywhere in the passage.
- **V3.1 remediation status:** A leakage-free V3.1 warm-start training package (`geolytics_ml_training_v3_1_target_attribution.zip`, kept outside Git) combining V3.0 training data with official human-annotated `MAMS-ATSA` and `SentiHood` `train` splits (strictly `0` test overlap) has been prepared for GPU training. **`v3.0.0` remains active in production**; this limitation is **not** marked resolved until a trained V3.1 candidate passes both comparative attribution and generalisation acceptance criteria.

### Model Import, Activation & Rollback (Platform Admins Only)
```bash
docker cp local-model-artifacts/incoming/geolytics_sentiment_model_v3.0.0.zip geo-ml-service-1:/artifacts/incoming/geolytics_sentiment_model_v3.0.0.zip
docker exec geo-ml-service-1 python -m app.cli import-model /artifacts/incoming/geolytics_sentiment_model_v3.0.0.zip
```
The import CLI enforces ZipSlip protection, rejects pickle weights (`.bin`/`.pt`/`.pkl`), verifies SHA-256 checksums, validates `DistilBertForSequenceClassification` and `input_format_version == 1`, stages files to `/artifacts/sentiment/`, and runs an 8-item CPU canary check. Platform admins can activate or roll back between `v3.0.0`, `v1.0.0`, and `baseline-v1` via `POST /api/v1/orgs/:orgId/ml/models/:modelId/activate` (persisted across container restarts in `/artifacts/sentiment/active_model.json`).

---

## Testing & Verification

### Node.js / TypeScript Checks (Shared, API, Web)
```bash
npm install
npx --workspace=@geolytics/api prisma generate
npm run typecheck
npm run build
npm test
```

### End-to-End Offline Fixture Smoke Test
```bash
./scripts/smoke.sh
```

### Python ML Service Tests
```bash
docker cp ml-service/tests geo-ml-service-1:/tmp/tests
docker exec -e PYTHONPATH=/app geo-ml-service-1 python -m pytest /tmp/tests/test_ml_service.py -v
docker exec geo-ml-service-1 rm -rf /tmp/tests
```

### Common Docker Operations
```bash
# Check container health and recent logs
docker compose ps
docker compose logs --tail=50 api worker ml-service

# Check ML service health and active sentiment model
docker exec geo-ml-service-1 python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/health').read().decode())"

# Rebuild a single service without resetting volumes
docker compose up -d --build --no-deps web
```

---

## Current Limitations

- **V1 sentiment coverage outside payment infrastructure:** Active production model `v1.0.0` was trained on LLM-assisted payment-gateway data; general-purpose cross-industry sentiment validation awaits completion and Gold Set evaluation of V3.
- **Free-tier provider quotas & upstream search limits:** Google AI Studio free-tier quotas vary by account/model and can return HTTP `429`; self-hosted SearXNG enforces concurrency 1, ~1.5 s polite pacing, 24 h Redis caching, and `unresponsive_engines` monitoring without bypassing upstream rate limits or CAPTCHAs.
- **Measurement scope:** Direct Gemini API outputs represent controlled API benchmark runs, not consumer AI app rankings; SearXNG results represent aggregated public web-search results, not personalized SERP rankings.
