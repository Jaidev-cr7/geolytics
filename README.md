# GEOlytics — Generative Engine Optimization Intelligence Platform

GEOlytics is a full-stack, multi-tenant **Generative Engine Optimization (GEO)** intelligence platform with a dedicated Python FastAPI ML service and a reproducible Google Colab DistilBERT fine-tuning pipeline.

It helps teams measure how their brand and competitors appear in **controlled LLM benchmark runs** (via direct Google Gemini API — `gemini-3.5-flash-lite` primary, `gemini-3.1-flash-lite` secondary) and **independent web-search evidence** (via self-hosted **SearXNG** on the internal Docker network; historical OpenRouter and Tavily records are preserved), run aspect-based entity sentiment analysis, track historical visibility trends with bootstrap confidence intervals, surface explainable GEO opportunities, generate evidence-backed content briefs, and run IP-pinned SSRF-guarded website GEO audits.

> **Measurement Framing:** GEOlytics strictly separates controlled LLM benchmark observations (`LLM_BENCHMARK`), provider-returned citations (`PROVIDER_CITATION`), unverified URLs stated in model text (`MODEL_STATED_URL`), and independent web-search results (`WEB_SEARCH`). It does **not** claim to measure consumer ChatGPT, Perplexity, Gemini, or Google AI Overview rankings, and it does not interpret prompt execution counts as consumer search volume.

---

## Key Features & Application Workflow

1. **Multi-Tenant Authentication & RBAC:** Session-cookie + CSRF-protected authentication, organization workspaces, member roles (`ADMIN`, `ANALYST`, `VIEWER`), platform-admin model promotion controls, and audit logging.
2. **Brand & Competitor Configuration:** Register a primary brand and competitors with official URLs, product descriptions, and alias rules (exact, case-sensitive, ambiguous + context keywords).
3. **Benchmark Prompt Library & Execution:** Create and organize prompts by topic and intent, run controlled repeated batches (default 3–5 reps, minimal thinking, 1,200-token limit) via direct Google Gemini API (`gemini-3.5-flash-lite` primary, `gemini-3.1-flash-lite` secondary, strict requested-vs-served model routing without silent mid-run model switching) and/or independent self-hosted **SearXNG** web searches (concurrency 1, 1.5s polite pacing, 24h Redis caching, unresponsive-engine monitoring).
4. **Entity Extraction & Aspect-Based Sentiment Analysis:**
   - Longest-match exact/alias/fuzzy entity extraction with disambiguation.
   - Multi-aspect detection (`PRICING`, `SUPPORT`, `EASE_OF_USE`, `FEATURES`, `PERFORMANCE`, `SECURITY_PRIVACY`, `INTEGRATIONS`, `RELIABILITY`, `GENERAL`).
   - Target-brand & aspect-conditioned 4-class sentiment classification (`POSITIVE`, `NEGATIVE`, `NEUTRAL`, `MIXED`) via the FastAPI ML service, supporting both the pretrained DistilBERT baseline and hot-swappable custom fine-tuned DistilBERT checkpoints.
5. **Analytics & Competitor Intelligence:** Visibility rate, share of voice, sentiment distribution by brand and aspect, competitor comparisons, historical trend series (daily/weekly), and source/domain citation breakdowns.
6. **Opportunities & Content Briefs:** Explainable GEO opportunity detection and evidence-backed content brief generation.
7. **SSRF-Guarded Website GEO Audits:** Static HTML crawler limited to the registered primary brand domain (up to 25 pages, `robots.txt`-compliant, private-IP/SSRF-protected) checking metadata, headings, structured data, and crawlability.
8. **Annotation Export & Custom Model Registry:** Uncertainty-prioritized CSV export for labelling, reproducible Colab DistilBERT fine-tuning (`ml-training/`), safetensors-only model validation/import CLI, and versioned activation with baseline fallback.

---

## Architecture & Technology Stack

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for detailed architecture, database ER design, and metric definitions.

### Service Interaction Flow

1. **React Frontend (`apps/web`) → Nginx → Express API (`apps/api`):** The browser loads the React SPA served by Nginx on port `8080`, which reverse-proxies `/api/v1/*` requests to the Express API over the internal Docker network with session-cookie and CSRF authentication.
2. **Express API (`apps/api`) → PostgreSQL & Redis:** The API handles tenant-scoped CRUD, auth/RBAC, analytics queries, and enqueues asynchronous jobs (LLM benchmarks, Tavily searches, mention analysis, opportunity detection, website audits) onto BullMQ queues backed by Redis.
3. **BullMQ Worker (`apps/api`) → External Providers, Internal SearXNG & FastAPI ML Service (`ml-service`):** The worker executes queued Google Gemini API benchmark calls (with atomic Redis Lua budgets, distributed circuit breakers, and `Retry-After` backoff) and self-hosted SearXNG web searches (`http://searxng:8080`, concurrency 1, 1.5s pacing, 24h Redis cache), persists raw observations to PostgreSQL, and calls the internal FastAPI ML service (`http://ml-service:8000` with `X-Internal-Token`) for entity extraction, aspect detection, embeddings, and 4-class sentiment inference using the active model.
4. **FastAPI ML Service (`ml-service`) → Persistent `ml_artifacts` Volume:** Runs CPU-only PyTorch/Transformers inference inside the internal Docker network, loads staged Safetensors checkpoints from `/artifacts/sentiment/`, persists the active model pointer in `/artifacts/sentiment/active_model.json`, and retains `distilbert-baseline (baseline-v1)` as a built-in fallback.

| Layer | Stack | Role |
|---|---|---|
| **Frontend (`apps/web`)** | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, React Router, Recharts, Nginx | Multi-tenant SPA served on `http://localhost:8080` |
| **Backend API (`apps/api`)** | Node.js 20, Express, TypeScript, Prisma 5, Zod, Pino, Helmet | REST API (`/api/v1`), auth/CSRF, RBAC, provider budget controls, model registry endpoints |
| **Background Worker (`apps/api`)** | BullMQ 5 + Redis 7 | Asynchronous LLM execution, Tavily search runs, entity/sentiment analysis, opportunity detection, website audits |
| **Database** | PostgreSQL 16 + `pgvector` | Normalized multi-tenant schema, mentions, citations, web sources, sentiment predictions, model versions, audit logs |
| **ML Service (`ml-service`)** | Python 3.11, FastAPI, Uvicorn, PyTorch (CPU), Hugging Face Transformers, Safetensors | Internal-network NLP service (`/v1/entities/extract`, `/v1/aspects/detect`, `/v1/sentiment/predict`, `/v1/embeddings`, `/v1/models/activate`) |
| **ML Training (`ml-training`)** | Python, PyTorch, Hugging Face Transformers, scikit-learn, Jupyter | Colab GPU DistilBERT fine-tuning, grouped stratified splitting, temperature scaling, evaluation & safetensors export |
| **External & Search Providers** | Google Gemini API (`gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`), Self-Hosted SearXNG (`searxng/searxng:latest`, internal-only Docker) | Zero-cost controlled LLM benchmarks & independent web search (offline `fixture` mode supported; legacy OpenRouter & Tavily adapters/data preserved) |

### Repository Layout

```text
.
├── apps/
│   ├── api/                  # Express REST API, BullMQ worker, Prisma schema & migrations
│   └── web/                  # React + Vite + Tailwind SPA + Nginx reverse proxy config
├── packages/
│   └── shared/               # Shared Zod schemas, enums, and domain types
├── ml-service/               # FastAPI ML service, model registry, import CLI, pytest suite
├── ml-training/              # Colab DistilBERT fine-tuning scripts, notebook, configs & tests
├── scripts/
│   └── smoke.sh              # End-to-end offline fixture smoke test
├── docs/
│   └── ARCHITECTURE.md       # System architecture & security notes
├── docker-compose.yml        # Full stack (postgres, redis, ml-service, api, worker, web, backup)
├── docker-compose.override.yml
├── docker-compose.test.yml
├── .env.example              # Safe template with fixture-mode defaults
└── README.md
```

---

## Docker Installation & Startup

### Prerequisites
- Docker Engine & Docker Compose v2
- (Optional for local non-Docker development) Node.js `>= 20` and Python `3.11+`

### 1. Configure Environment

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
  - `GEMINI_THINKING_LEVEL=minimal`
  - `DEFAULT_BENCHMARK_MAX_TOKENS=1200`
  - Strong random values for `SESSION_SECRET`, `MASTER_ENCRYPTION_KEY` (64 hex chars: `openssl rand -hex 32`), `ML_SERVICE_TOKEN`, `POSTGRES_PASSWORD`, and `REDIS_PASSWORD` (enforced on startup when `NODE_ENV=production`).
  - `PLATFORM_ADMIN_EMAILS=<your-admin-email>` (required to manage platform quotas and evaluate/activate ML models).
  - SearXNG starts automatically inside Docker (`http://searxng:8080`, no public ports exposed) with zero API keys required.

> Never commit `.env`, API keys, database dumps, or local model weights to Git.

### 2. Start the Stack

```bash
docker compose up -d --build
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

### 3. Registration & Initial Setup

1. Open `http://localhost:8080` in your browser.
2. Register your first account on `/register` (use an email listed in `PLATFORM_ADMIN_EMAILS` if you plan to manage/activate ML models) and create your organization workspace.
3. Navigate to **Brand** to configure your primary brand (name, official domain/URL, description, and aliases) and competitors.
4. Navigate to **Prompts** to create benchmark prompts across topics.
5. Navigate to **Runs** to execute benchmark and/or Tavily search runs, then inspect **Dashboard**, **Trends**, **Sources**, **Opportunities**, **Content**, and **Audits**.

---

## Custom ML Model Integration & Inference Architecture

GEOlytics currently integrates **`geolytics-aspect-sentiment` (`v1.0.0`)** as its active four-class sentiment model (`Positive`, `Negative`, `Neutral`, and `Mixed`), while preserving the pretrained 3-class DistilBERT baseline (`distilbert-baseline`, version `baseline-v1`, backed by `lxyuan/distilbert-base-multilingual-cased-sentiments-student` + `apply_mixed_rule`) as a hot-swappable fallback.

### Model Training & Dataset Overview
- **Base architecture:** `distilbert-base-uncased` (`DistilBertForSequenceClassification`, 4-class head).
- **Training dataset:** 1,268 target-aware sentiment annotations generated through an LLM-assisted annotation workflow across OpenRouter benchmark observations and Tavily web-search evidence, split into grouped stratified train/validation/test sets (`861` train / `198` validation / `209` test) to prevent passage and source leakage.
- **Training environment & export:** Fine-tuned on a Google Colab GPU runtime with class-weighted cross-entropy and post-hoc temperature scaling (`calibration_temperature = 1.2102`), then exported as a Safetensors-only model archive (`geolytics_sentiment_model_v1.0.0.zip`) with SHA-256 checksums, tokenizer files, label map, and evaluation metadata.

### Initial Held-Out Evaluation Results (`n = 209` test samples)

These figures reflect the initial held-out test split evaluation of `geolytics-aspect-sentiment v1.0.0` on the LLM-assisted sentiment annotations. They are reported as initial evaluation results rather than proof of superiority over the baseline or independently verified real-world sentiment accuracy.

| Metric | Value |
|---|---|
| Test Samples | `209` |
| Test Accuracy | `79.90%` |
| Test Macro-F1 | `0.6798` |
| Positive F1 | `0.6667` |
| Negative F1 | `0.7442` |
| Neutral F1 | `0.8872` |
| Mixed F1 | `0.4211` |

### Input Contract (`input_format_version = 1`)
Training (`ml-training/src/preprocessing.py`) and FastAPI inference (`ml-service/app/sentiment.py`) share the exact same target-conditioned input encoding:
- `segment_a`: `"{target_brand} | {ASPECT}"`
- `segment_b`: context text with the first case-insensitive match of `target_brand` wrapped in `<t>...</t>`
- Canonical 4-class label map: `0: POSITIVE`, `1: NEGATIVE`, `2: NEUTRAL`, `3: MIXED`
- Temperature scaling (`calibration_temperature` from `metadata.json`) applied to logits before softmax.

### Docker CPU Inference, Import & Activation Workflow

The custom model runs inside `geo-ml-service-1` using CPU-only PyTorch inference (no CUDA required), with staged files and active state persisted on the `ml_artifacts` Docker volume.

1. **Export candidates (for future retraining):** In GEOlytics (**Settings → ML & Annotations**), export unlabelled brand-mention candidates as CSV and annotate them (`positive`, `negative`, `neutral`, `mixed`).
2. **Train in Google Colab:** Upload `ml-training/` and the annotated dataset to Google Colab (T4 GPU), run `ml-training/notebooks/geolytics_sentiment_training.ipynb` (or the scripts in `ml-training/src/`), and download `geolytics_sentiment_model_<version>.zip`.
3. **Stage & validate inside `ml-service`:**
   ```bash
   docker cp local-model-artifacts/incoming/geolytics_sentiment_model_v1.0.0.zip geo-ml-service-1:/artifacts/incoming/geolytics_sentiment_model_v1.0.0.zip
   docker exec geo-ml-service-1 python -m app.cli import-model /artifacts/incoming/geolytics_sentiment_model_v1.0.0.zip
   ```
   The import CLI enforces ZipSlip protection, rejects pickle weights (`.bin`/`.pt`/`.pkl`), verifies SHA-256 `checksums.txt`, checks the `DistilBertForSequenceClassification` architecture allow-list and `input_format_version == 1`, stages files to `/artifacts/sentiment/<name>-<version>/`, and runs an 8-item CPU canary check.
4. **Activate & persist:** Register and activate the staged model through **Settings → ML & Annotations** (or `POST /api/v1/orgs/:orgId/ml/models/:modelId/activate` as a platform admin). The ML service writes the active model selection to `/artifacts/sentiment/active_model.json` and automatically reloads it on container restart, falling back to `distilbert-baseline (baseline-v1)` if the custom artifact is missing or fails to load.

> Local trained model ZIPs, checkpoints, and private collection exports are excluded from Git via `.gitignore` and stored locally under `local-model-artifacts/` and Docker's `ml_artifacts` volume.

---

## Testing & Troubleshooting

### Automated Smoke Test (Offline Fixture Mode)
```bash
./scripts/smoke.sh
```

### Node.js / TypeScript Checks (Shared, API, Web)
```bash
npm install
npx --workspace=@geolytics/api prisma generate
npm run typecheck
npm run build
npm test
```

### Python ML Service & Training Tests
```bash
# Inside the running ml-service container:
docker cp ml-service/tests geo-ml-service-1:/tmp/tests
docker exec -e PYTHONPATH=/app geo-ml-service-1 python -m pytest /tmp/tests/test_ml_service.py -v
docker exec geo-ml-service-1 rm -rf /tmp/tests

# Or in a local Python virtualenv:
python3 -m venv .venv
source .venv/bin/activate
pip install -r ml-service/requirements.txt -r ml-training/requirements.txt
ML_MODE=stub pytest ml-service/tests
PYTHONPATH=ml-training pytest ml-training/tests
```

### Common Troubleshooting Commands
```bash
# Check container health and recent logs
docker compose ps
docker compose logs --tail=50 api worker ml-service

# Check ML service health and active sentiment model
docker exec geo-ml-service-1 python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/health').read().decode())"

# Restart only ml-service (preserves staged models and active selection on ml_artifacts volume)
docker restart geo-ml-service-1

# Rebuild a single service without touching other containers
docker compose up -d --build --no-deps ml-service
```

---

## Current Limitations & Known Issues

- **Free-tier provider quotas:** OpenRouter `:free` models share upstream provider capacity and can return HTTP `429` rate limits; Tavily free accounts are capped at 1,000 credits/month (GEOlytics caches queries for 24h and enforces configurable daily/monthly limits).
- **Measurement scope:** OpenRouter outputs represent controlled benchmark runs, not consumer AI product rankings; Tavily results represent Tavily's web index, not Google SERP rankings.
- **Website GEO audit scope:** Performs static HTML analysis on the registered primary brand domain (up to 25 pages, honoring `robots.txt`). Client-side JS rendering and competitor site crawling are not implemented.
- **Custom sentiment model evaluation scope:** `geolytics-aspect-sentiment v1.0.0` was trained and initially evaluated on 1,268 LLM-assisted sentiment annotations rather than independently audited labels. Single-sentence opposing-polarity brand comparisons remain challenging (especially for the minority `Mixed` class, initial F1 `0.4211`).
- **Non-blocking warning:** `ml-service` logs a Pydantic v2 `UserWarning` for the `model_version` field on `SentimentRequest` due to Pydantic's `model_` protected namespace; inference is unaffected.
