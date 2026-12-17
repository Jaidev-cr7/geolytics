# GEOlytics — Generative Engine Optimization Intelligence Platform

GEOlytics is a full-stack, multi-tenant **Generative Engine Optimization (GEO)** intelligence platform with a dedicated Python FastAPI ML service and a reproducible Google Colab DistilBERT fine-tuning pipeline.

It helps teams measure how their brand and competitors appear in **controlled LLM benchmark runs** (via OpenRouter) and **independent web-search evidence** (via Tavily), run aspect-based entity sentiment analysis, track historical visibility trends, surface explainable GEO opportunities, generate evidence-backed content briefs, and run SSRF-guarded website GEO audits.

> **Measurement Framing:** GEOlytics strictly separates controlled LLM benchmark observations (`LLM_BENCHMARK`), provider-returned citations (`PROVIDER_CITATION`), unverified URLs stated in model text (`MODEL_STATED_URL`), and independent web-search results (`WEB_SEARCH`). It does **not** claim to measure consumer ChatGPT, Perplexity, Gemini, or Google AI Overview rankings, and it does not interpret prompt execution counts as consumer search volume.

---

## Key Features & Application Workflow

1. **Multi-Tenant Authentication & RBAC:** Session-cookie + CSRF-protected authentication, organization workspaces, member roles (`ADMIN`, `ANALYST`, `VIEWER`), platform-admin model promotion controls, and audit logging.
2. **Brand & Competitor Configuration:** Register a primary brand and competitors with official URLs, product descriptions, and alias rules (exact, case-sensitive, ambiguous + context keywords).
3. **Benchmark Prompt Library & Execution:** Create and organize prompts by topic and intent, run controlled batches via OpenRouter (with daily budget & RPM enforcement) and/or independent Tavily web searches (including Tavily-only batches without consuming OpenRouter quota).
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

| Layer | Stack | Role |
|---|---|---|
| **Frontend (`apps/web`)** | React 18, TypeScript, Vite, Tailwind CSS, TanStack Query, React Router, Recharts, Nginx | Multi-tenant SPA served on `http://localhost:8080` |
| **Backend API (`apps/api`)** | Node.js 20, Express, TypeScript, Prisma 5, Zod, Pino, Helmet | REST API (`/api/v1`), auth/CSRF, RBAC, provider budget controls, model registry endpoints |
| **Background Worker (`apps/api`)** | BullMQ 5 + Redis 7 | Asynchronous LLM execution, Tavily search runs, entity/sentiment analysis, opportunity detection, website audits |
| **Database** | PostgreSQL 16 + `pgvector` | Normalized multi-tenant schema, mentions, citations, web sources, sentiment predictions, model versions, audit logs |
| **ML Service (`ml-service`)** | Python 3.11, FastAPI, Uvicorn, PyTorch (CPU), Hugging Face Transformers, Safetensors | Internal-network NLP service (`/v1/entities/extract`, `/v1/aspects/detect`, `/v1/sentiment/predict`, `/v1/embeddings`, `/v1/models/activate`) |
| **ML Training (`ml-training`)** | Python, PyTorch, Hugging Face Transformers, scikit-learn, Jupyter | Colab GPU DistilBERT fine-tuning, grouped stratified splitting, temperature scaling, evaluation & safetensors export |
| **External Providers** | OpenRouter API, Tavily Search API | Controlled LLM benchmarks & independent web search (offline `fixture` mode supported by default) |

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
- **Live mode (OpenRouter + Tavily):** Edit `.env` and set:
  - `PROVIDER_MODE=live`
  - `OPENROUTER_API_KEY=<your-openrouter-key>`
  - `TAVILY_API_KEY=<your-tavily-key>`
  - `OPENROUTER_BENCHMARK_MODELS=<model-id>` (e.g. `google/gemma-4-26b-a4b-it:free` or `meta-llama/llama-3.3-70b-instruct:free`)
  - Strong random values for `SESSION_SECRET`, `MASTER_ENCRYPTION_KEY` (64 hex chars: `openssl rand -hex 32`), `ML_SERVICE_TOKEN`, `POSTGRES_PASSWORD`, and `REDIS_PASSWORD`.
  - `PLATFORM_ADMIN_EMAILS=<your-admin-email>` (required to activate custom ML models).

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

GEOlytics ships with a pretrained 3-class DistilBERT baseline (`distilbert-baseline`, version `baseline-v1`, backed by `lxyuan/distilbert-base-multilingual-cased-sentiments-student`) paired with a documented probability-threshold mixed-sentiment rule (`apply_mixed_rule`). It also supports importing and hot-swapping a custom 4-class DistilBERT checkpoint fine-tuned on your workspace's domain data.

### Input Contract (`input_format_version = 1`)
Training (`ml-training/src/preprocessing.py`) and FastAPI inference (`ml-service/app/sentiment.py`) share the exact same target-conditioned input encoding:
- `segment_a`: `"{target_brand} | {ASPECT}"`
- `segment_b`: context text with the first case-insensitive match of `target_brand` wrapped in `<t>...</t>`
- Canonical 4-class label map: `0: POSITIVE`, `1: NEGATIVE`, `2: NEUTRAL`, `3: MIXED`
- Optional temperature scaling (`calibration_temperature` from `metadata.json`) applied to logits before softmax.

### Training in Google Colab & Importing into Docker

1. **Export candidates:** In GEOlytics (**Settings → ML & Annotations**), export unlabelled brand-mention candidates as CSV and label them (`positive`, `negative`, `neutral`, `mixed`).
2. **Train on Colab GPU:** Upload `ml-training/` (or a packaged archive) and your labelled dataset to Google Colab (T4 GPU), run `notebooks/geolytics_sentiment_training.ipynb` (or the `ml-training/src/` scripts), and download the exported `geolytics_sentiment_model_<version>.zip`.
3. **Stage & validate inside `ml-service`:**
   ```bash
   docker cp local-model-artifacts/incoming/geolytics_sentiment_model_v1.0.0.zip geo-ml-service-1:/artifacts/incoming/geolytics_sentiment_model_v1.0.0.zip
   docker exec geo-ml-service-1 python -m app.cli import-model /artifacts/incoming/geolytics_sentiment_model_v1.0.0.zip
   ```
   The import CLI enforces ZipSlip protection, rejects pickle weights (`.bin`/`.pt`/`.pkl`), verifies SHA-256 `checksums.txt`, checks the `DistilBertForSequenceClassification` architecture allow-list and `input_format_version == 1`, stages files to the persistent `/artifacts/sentiment/<name>-<version>/` volume, and runs an 8-item CPU canary check.
4. **Activate & persist:** Register/activate the staged model through **Settings → ML & Annotations** (or `POST /api/v1/orgs/:orgId/ml/models/:modelId/activate` as a platform admin). The ML service persists the active model selection to `/artifacts/sentiment/active_model.json` and automatically reloads it on container restart, falling back safely to `distilbert-baseline (baseline-v1)` if the custom artifact is unavailable.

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
- **Custom sentiment model quality:** Fine-tuned DistilBERT accuracy depends on training label quality and volume. Models trained on automatically generated LLM pseudo-labels rather than human-verified ground truth should be treated as provisional, and single-sentence opposing-polarity brand comparisons remain challenging (especially for the minority `MIXED` class).
- **Non-blocking warning:** `ml-service` logs a Pydantic v2 `UserWarning` for the `model_version` field on `SentimentRequest` due to Pydantic's `model_` protected namespace; inference is unaffected.
