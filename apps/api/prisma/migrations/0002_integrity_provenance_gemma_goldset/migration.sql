-- GEOlytics Additive Migration 0002:
-- Measurement integrity, provenance, non-destructive re-analysis,
-- Google Gemini/Gemma provider support, multi-provider search runs,
-- org budgets & BYOK metadata, human Gold Set evaluation, and JS/competitor audits.
-- Non-destructive: preserves all historical observations, mentions, predictions, and model versions.

-- 1. Extend existing enums (additive only)
ALTER TYPE "ProviderRunStatus" ADD VALUE IF NOT EXISTS 'SKIPPED_PROVIDER_UNAVAILABLE';
ALTER TYPE "EvidenceType" ADD VALUE IF NOT EXISTS 'SEARCH_GROUNDING';
ALTER TYPE "ProviderName" ADD VALUE IF NOT EXISTS 'GEMINI';

-- 2. New enums
CREATE TYPE "MeasurementSurface" AS ENUM ('GENERATED_ANSWER', 'SEARCH_RESULTS');
CREATE TYPE "AnnotationPurpose" AS ENUM ('GOLD_EVALUATION', 'ACTIVE_LEARNING');
CREATE TYPE "AnnotationTaskStatus" AS ENUM ('PENDING', 'NEEDS_SECOND_REVIEW', 'NEEDS_ADJUDICATION', 'RESOLVED', 'EXCLUDED');
CREATE TYPE "LabelSource" AS ENUM ('HUMAN', 'LLM_ASSISTED');
CREATE TYPE "GoldSetStatus" AS ENUM ('DRAFT', 'FROZEN');
CREATE TYPE "AuditTargetKind" AS ENUM ('OWN', 'COMPETITOR');
CREATE TYPE "RenderMode" AS ENUM ('STATIC', 'JS_RENDERED');
CREATE TYPE "FindingAssertion" AS ENUM ('OBSERVED', 'RECOMMENDATION', 'INFERRED');

-- 3. BYOK key usage timestamp
ALTER TABLE "organization_api_keys"
  ADD COLUMN IF NOT EXISTS "last_used_at" TIMESTAMPTZ;

-- 4. LlmModel verified capability flags
ALTER TABLE "llm_models"
  ADD COLUMN IF NOT EXISTS "capabilities" JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 5. BenchmarkConfig (immutable, content-addressed)
CREATE TABLE "benchmark_configs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "config_hash" TEXT NOT NULL,
  "config" JSONB NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "benchmark_configs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "benchmark_configs_org_hash_key" UNIQUE ("organization_id", "config_hash"),
  CONSTRAINT "benchmark_configs_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);

-- 6. RunBatch link to BenchmarkConfig
ALTER TABLE "run_batches"
  ADD COLUMN IF NOT EXISTS "benchmark_config_id" UUID;

ALTER TABLE "run_batches"
  ADD CONSTRAINT "run_batches_benchmark_config_fkey"
  FOREIGN KEY ("benchmark_config_id") REFERENCES "benchmark_configs"("id") ON DELETE SET NULL;

-- 7. ProviderRun provenance fields (historical rows retain 'openrouter' + GENERATED_ANSWER)
ALTER TABLE "provider_runs"
  ADD COLUMN IF NOT EXISTS "provider_key" TEXT NOT NULL DEFAULT 'openrouter',
  ADD COLUMN IF NOT EXISTS "surface" "MeasurementSurface" NOT NULL DEFAULT 'GENERATED_ANSWER',
  ADD COLUMN IF NOT EXISTS "request_params" JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS "country" TEXT,
  ADD COLUMN IF NOT EXISTS "language" TEXT;

-- 8. AiResponse provenance, model routing mismatch, token usage, grounding metadata
ALTER TABLE "ai_responses"
  ADD COLUMN IF NOT EXISTS "model_routing" TEXT NOT NULL DEFAULT 'UNKNOWN',
  ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'openrouter',
  ADD COLUMN IF NOT EXISTS "api_version" TEXT,
  ADD COLUMN IF NOT EXISTS "prompt_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "completion_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "total_tokens" INTEGER,
  ADD COLUMN IF NOT EXISTS "grounding_metadata" JSONB,
  ADD COLUMN IF NOT EXISTS "requested_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "responded_at" TIMESTAMPTZ;

-- 9. ResponseFeature provenance & analyzer version + historical snapshots
ALTER TABLE "response_features"
  ADD COLUMN IF NOT EXISTS "requested_model" TEXT,
  ADD COLUMN IF NOT EXISTS "provider" TEXT NOT NULL DEFAULT 'openrouter',
  ADD COLUMN IF NOT EXISTS "analyzer_version" TEXT NOT NULL DEFAULT 'v1';

CREATE TABLE "response_feature_snapshots" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "ai_response_id" UUID NOT NULL,
  "analyzer_version" TEXT NOT NULL,
  "answer_format" "AnswerFormat" NOT NULL,
  "mentioned_brand_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "brand_ranks" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "mention_counts" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "word_count" INTEGER NOT NULL DEFAULT 0,
  "original_created_at" TIMESTAMPTZ NOT NULL,
  "superseded_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "response_feature_snapshots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "response_feature_snapshots_feature_fkey"
    FOREIGN KEY ("ai_response_id") REFERENCES "response_features"("ai_response_id") ON DELETE CASCADE
);

CREATE INDEX "response_feature_snapshots_resp_idx" ON "response_feature_snapshots"("ai_response_id");

-- 10. SearchRun multi-provider & repetition support
ALTER TABLE "search_runs"
  ADD COLUMN IF NOT EXISTS "provider_key" TEXT NOT NULL DEFAULT 'tavily',
  ADD COLUMN IF NOT EXISTS "repetition_index" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "analyzed_at" TIMESTAMPTZ;

ALTER TABLE "search_runs"
  DROP CONSTRAINT IF EXISTS "search_runs_batch_prompt_key";

ALTER TABLE "search_runs"
  ADD CONSTRAINT "search_runs_batch_prompt_provider_rep_key"
  UNIQUE ("run_batch_id", "prompt_id", "provider_key", "repetition_index");

-- 11. BrandMention non-destructive superseding + searchResult index
ALTER TABLE "brand_mentions"
  ADD COLUMN IF NOT EXISTS "superseded_at" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS "brand_mentions_search_result_idx" ON "brand_mentions"("search_result_id");
CREATE INDEX IF NOT EXISTS "brand_mentions_org_superseded_idx" ON "brand_mentions"("organization_id", "superseded_at");

-- 12. UsageRecord credential source, providerCalled, attempt, latency
ALTER TABLE "usage_records"
  ADD COLUMN IF NOT EXISTS "credential_source" TEXT NOT NULL DEFAULT 'platform',
  ADD COLUMN IF NOT EXISTS "provider_called" BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS "attempt" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "latency_ms" INTEGER;

-- 13. Per-organization provider budgets
CREATE TABLE "provider_budgets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "provider" "ProviderName" NOT NULL,
  "operation" TEXT NOT NULL,
  "period" TEXT NOT NULL,
  "limit_units" INTEGER NOT NULL,
  "updated_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "provider_budgets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_budgets_org_prov_op_period_key" UNIQUE ("organization_id", "provider", "operation", "period"),
  CONSTRAINT "provider_budgets_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);

-- 14. Human annotation, adjudication, Gold Sets & independent model evaluation
CREATE TABLE "annotation_tasks" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "purpose" "AnnotationPurpose" NOT NULL,
  "brand_mention_id" UUID NOT NULL,
  "aspect" "Aspect" NOT NULL DEFAULT 'GENERAL',
  "frozen_text" TEXT NOT NULL,
  "frozen_target" TEXT NOT NULL,
  "source_type" "MentionSourceType" NOT NULL,
  "source_ref" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "stratum_key" TEXT NOT NULL,
  "sampling_batch_id" UUID NOT NULL,
  "status" "AnnotationTaskStatus" NOT NULL DEFAULT 'PENDING',
  "final_label" "SentimentLabel",
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "annotation_tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "annotation_tasks_unique_mention" UNIQUE ("organization_id", "purpose", "brand_mention_id", "aspect"),
  CONSTRAINT "annotation_tasks_mention_fkey" FOREIGN KEY ("brand_mention_id") REFERENCES "brand_mentions"("id") ON DELETE RESTRICT
);

CREATE INDEX "annotation_tasks_org_purpose_status_idx" ON "annotation_tasks"("organization_id", "purpose", "status");

CREATE TABLE "annotation_labels" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "task_id" UUID NOT NULL,
  "reviewer_id" UUID NOT NULL,
  "review_round" INTEGER NOT NULL,
  "label" "SentimentLabel" NOT NULL,
  "confidence" INTEGER NOT NULL,
  "unsure" BOOLEAN NOT NULL DEFAULT FALSE,
  "comment" TEXT NOT NULL DEFAULT '',
  "source" "LabelSource" NOT NULL DEFAULT 'HUMAN',
  "supersedes_id" UUID,
  "model_prediction_shown" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "annotation_labels_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "annotation_labels_task_fkey" FOREIGN KEY ("task_id") REFERENCES "annotation_tasks"("id") ON DELETE CASCADE
);

CREATE INDEX "annotation_labels_task_idx" ON "annotation_labels"("task_id");
CREATE INDEX "annotation_labels_org_reviewer_idx" ON "annotation_labels"("organization_id", "reviewer_id");

CREATE TABLE "adjudications" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "task_id" UUID NOT NULL,
  "adjudicator_id" UUID NOT NULL,
  "label" "SentimentLabel" NOT NULL,
  "rationale" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "adjudications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "adjudications_task_key" UNIQUE ("task_id"),
  CONSTRAINT "adjudications_task_fkey" FOREIGN KEY ("task_id") REFERENCES "annotation_tasks"("id") ON DELETE CASCADE
);

CREATE TABLE "gold_sets" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "status" "GoldSetStatus" NOT NULL DEFAULT 'DRAFT',
  "description" TEXT NOT NULL DEFAULT '',
  "sampling_plan" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "agreement" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "content_sha256" TEXT,
  "frozen_at" TIMESTAMPTZ,
  "frozen_by" UUID,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "gold_sets_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gold_sets_org_name_ver_key" UNIQUE ("organization_id", "name", "version")
);

CREATE TABLE "gold_set_items" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "gold_set_id" UUID NOT NULL,
  "task_id" UUID NOT NULL,
  "label" "SentimentLabel" NOT NULL,
  "label_basis" TEXT NOT NULL,
  "text" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "aspect" "Aspect" NOT NULL,
  "stratum_key" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "gold_set_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "gold_set_items_set_task_key" UNIQUE ("gold_set_id", "task_id"),
  CONSTRAINT "gold_set_items_set_fkey" FOREIGN KEY ("gold_set_id") REFERENCES "gold_sets"("id") ON DELETE RESTRICT,
  CONSTRAINT "gold_set_items_task_fkey" FOREIGN KEY ("task_id") REFERENCES "annotation_tasks"("id") ON DELETE RESTRICT
);

CREATE TABLE "evaluation_runs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "gold_set_id" UUID NOT NULL,
  "model_version_id" UUID NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'COMPLETED',
  "coverage" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "metrics" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "predictions" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "evaluation_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "evaluation_runs_gold_set_fkey" FOREIGN KEY ("gold_set_id") REFERENCES "gold_sets"("id") ON DELETE RESTRICT,
  CONSTRAINT "evaluation_runs_model_fkey" FOREIGN KEY ("model_version_id") REFERENCES "model_versions"("id")
);

CREATE INDEX "evaluation_runs_set_model_idx" ON "evaluation_runs"("gold_set_id", "model_version_id");

-- 15. Website GEO Audit upgrades (JS rendering, competitor audits, assertions, schema validation)
ALTER TABLE "site_audits"
  ADD COLUMN IF NOT EXISTS "target_kind" "AuditTargetKind" NOT NULL DEFAULT 'OWN',
  ADD COLUMN IF NOT EXISTS "render_mode" "RenderMode" NOT NULL DEFAULT 'STATIC',
  ADD COLUMN IF NOT EXISTS "baseline_audit_id" UUID;

ALTER TABLE "audit_pages"
  ADD COLUMN IF NOT EXISTS "internal_links_in" INTEGER,
  ADD COLUMN IF NOT EXISTS "canonical_url" TEXT,
  ADD COLUMN IF NOT EXISTS "raw_word_count" INTEGER,
  ADD COLUMN IF NOT EXISTS "schema_errors" JSONB NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE "audit_findings"
  ADD COLUMN IF NOT EXISTS "assertion_type" "FindingAssertion" NOT NULL DEFAULT 'OBSERVED';
