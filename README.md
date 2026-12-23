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

## Sentiment Model Governance & Current Coverage

GEOlytics currently runs **`geolytics-aspect-sentiment` (`v1.0.0`)** in production (Safetensors CPU inference inside `ml-service`), with the pretrained baseline (`distilbert-baseline`, `baseline-v1`) retained as an automatic hot-swappable fallback.

### Input Contract (`input_format_version = 1`)
Training and FastAPI inference (`ml-service/app/sentiment.py`) share the exact same target-conditioned input encoding:
- `segment_a`: `"{target_brand} | {ASPECT}"`
- `segment_b`: context text with the first case-insensitive word-bounded match of `target_brand` wrapped in `<t>...</t>`
- Canonical 4-class label map: `0: POSITIVE`, `1: NEGATIVE`, `2: NEUTRAL`, `3: MIXED`
- Post-hoc temperature scaling (`calibration_temperature` from `metadata.json`) applied to logits before softmax.

### Active V1 Model Scope & Limitations
- `geolytics-aspect-sentiment v1.0.0` was fine-tuned on 1,268 LLM-assisted payment-gateway examples (initial held-out test split `n = 209`: accuracy `79.90%`, macro-F1 `0.6798`, Mixed F1 `0.4211`).
- **Important coverage disclosure:** For brands outside payment infrastructure, V1 sentiment scores are surfaced with an explicit UI scope notice and must be treated as directional only — **not** validated general-purpose accuracy.
- A general-purpose cross-industry V3 model is currently undergoing training externally in Google Colab and has **not** been evaluated or integrated into production. No V3 performance improvements are claimed until independent evaluation and Gold Set validation are completed.

### Model Import & Activation (Platform Admins Only)
```bash
docker cp local-model-artifacts/incoming/<model_archive>.zip geo-ml-service-1:/artifacts/incoming/<model_archive>.zip
docker exec geo-ml-service-1 python -m app.cli import-model /artifacts/incoming/<model_archive>.zip
```
The import CLI enforces ZipSlip protection, rejects pickle weights (`.bin`/`.pt`/`.pkl`), verifies SHA-256 checksums, validates `DistilBertForSequenceClassification` and `input_format_version == 1`, stages files to `/artifacts/sentiment/`, and runs a CPU canary check.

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
