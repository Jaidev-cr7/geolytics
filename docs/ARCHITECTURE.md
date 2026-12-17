# GEOlytics — Architecture & Data-Flow Documentation

## 1. System Architecture

GEOlytics is organized as a **modular monolith** (`apps/api` running as two processes: `api` and `worker`) paired with one isolated **Python FastAPI ML service** (`ml-service`), a **React + TypeScript + Vite SPA** (`apps/web`), **PostgreSQL 16 + pgvector**, and **Redis 7 + BullMQ**.

```mermaid
flowchart LR
  B["Browser (React SPA)"] -->|"HTTPS + HttpOnly Cookie + CSRF"| N["nginx (web)"]
  N -->|"/api/v1/*"| A["Node Express API"]
  A --> P[("PostgreSQL 16 + pgvector")]
  A -->|enqueue| R[("Redis 7 + BullMQ")]
  W["Node BullMQ Worker"] -->|consume| R
  W --> P
  W -->|"X-Internal-Token"| M["FastAPI ML Service"]
  A -->|"X-Internal-Token"| M
  M --> ART[("Model Artifacts Volume")]
  W -->|"OpenRouter Adapter + Budget"| OR["OpenRouter API"]
  W -->|"Tavily Adapter + 24h Cache"| TV["Tavily API"]
  W -->|"SSRF-Guarded Crawler"| SITE["Registered Brand Site"]
```

### Key Architectural Invariants
1. **Strict Evidence-Type Separation:** Every observation and metric carries an explicit `EvidenceType`: `LLM_BENCHMARK`, `PROVIDER_CITATION`, `MODEL_STATED_URL`, `WEB_SEARCH`, or `DERIVED_ESTIMATE`. Metrics are never pooled across evidence types.
2. **Zero-Cost Default & Single-Model Readiness:** 1 available `:free` OpenRouter model is sufficient; a 2nd model is optional. No paid OpenAI/Anthropic credentials or credit purchases are required.
3. **No Silent Model Substitution:** Benchmark runs never substitute a different model if the requested model is unavailable.
4. **Organization-Level Data Isolation:** Every organization-scoped route runs `requireAuth -> requireCsrf -> requireOrgContext`. Non-members receive `404` to avoid existence leaks.

---

## 2. Benchmark & Analysis Data Flow

```mermaid
sequenceDiagram
  participant U as User
  participant API as Express API
  participant Q as Redis / BullMQ
  participant W as Worker
  participant OR as OpenRouter
  participant TV as Tavily
  participant ML as FastAPI ML
  participant DB as PostgreSQL

  U->>API: POST /api/v1/orgs/:orgId/runs
  API->>DB: Budget check + create run_batch, provider_runs, search_runs (PENDING)
  API->>Q: FlowProducer (batch.finalize parent + llm.execute & search.execute children)
  API-->>U: 202 Accepted
  par Independent LLM Branch
    W->>OR: chat/completions (retryable vs unrecoverable)
    OR-->>W: answer + usage
    W->>DB: ai_responses + usage_records
    W->>Q: analysis.response
  and Independent Web Search Branch
    W->>TV: search (24h Redis cache first)
    TV-->>W: ranked web results
    W->>DB: web_sources + search_results + usage_records
  end
  W->>ML: /v1/entities/extract, /v1/aspects/detect, /v1/sentiment/predict
  ML-->>W: mentions + aspect sentiment predictions
  W->>DB: brand_mentions, sentiment_predictions, response_citations, response_features
  W->>Q: batch.finalize -> opportunities.score
```

---

## 3. ML Training & Model Import Lifecycle

1. **Export:** Admin triggers `POST /api/v1/orgs/:orgId/annotations/export` → stratified CSV of real `brand_mentions` with an empty `label` column.
2. **Annotate:** Human annotator labels 300–800 rows (`positive`, `negative`, `neutral`, `mixed`).
3. **Train in Google Colab:** Upload `geolytics_ml_training.zip` + labelled CSV to Colab (T4 GPU) and run `notebooks/geolytics_sentiment_training.ipynb`.
4. **Validate & Stage:** Copy the exported `geolytics_sentiment_model_<version>.zip` to `ml-service/artifacts/incoming/` and run `python -m app.cli import-model`. Validation checks path traversal, SHA-256 checksums, label map, architecture allow-list, safetensors-only loading (`.bin` rejected), and 8 canary predictions.
5. **Promotion Gate:** Imported models start `STAGED` and activate only if held-out test macro-F1 beats the pretrained baseline (or with explicit admin override logged to `audit_events`).
