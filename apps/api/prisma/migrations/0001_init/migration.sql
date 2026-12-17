-- GEOlytics Initial Migration (PostgreSQL 16 + pgvector)
-- Reproducible SQL migration including extensions, enums, tables, and indexes.

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

-- Enums
CREATE TYPE "OrgRole" AS ENUM ('ADMIN', 'ANALYST', 'VIEWER');
CREATE TYPE "BrandKind" AS ENUM ('PRIMARY', 'COMPETITOR');
CREATE TYPE "AliasType" AS ENUM ('NAME', 'PRODUCT', 'ABBREVIATION', 'MISSPELLING');
CREATE TYPE "TopicSource" AS ENUM ('MANUAL', 'CLUSTER_SUGGESTED');
CREATE TYPE "SearchIntent" AS ENUM ('INFORMATIONAL', 'COMMERCIAL_INVESTIGATION', 'TRANSACTIONAL', 'NAVIGATIONAL', 'LOCAL', 'COMPARISON');
CREATE TYPE "RunTrigger" AS ENUM ('MANUAL', 'SCHEDULED');
CREATE TYPE "RunBatchStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED');
CREATE TYPE "ProviderRunStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'SKIPPED_BUDGET', 'CANCELLED');
CREATE TYPE "AnalysisStatus" AS ENUM ('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED');
CREATE TYPE "EvidenceType" AS ENUM ('LLM_BENCHMARK', 'PROVIDER_CITATION', 'MODEL_STATED_URL', 'WEB_SEARCH', 'DERIVED_ESTIMATE', 'EXTERNAL_AI_SEARCH');
CREATE TYPE "CitationVerifyStatus" AS ENUM ('UNCHECKED', 'REACHABLE', 'UNREACHABLE');
CREATE TYPE "AnswerFormat" AS ENUM ('RANKED_LIST', 'BULLETED_LIST', 'COMPARISON_TABLE', 'STEP_BY_STEP', 'PROSE_EXPLANATION', 'DEFINITION', 'REFUSAL_OR_HEDGE');
CREATE TYPE "SourceCategory" AS ENUM ('REVIEW_PLATFORM', 'FORUM_COMMUNITY', 'NEWS_MEDIA', 'BLOG_ARTICLE', 'LISTICLE_COMPARISON', 'DOCUMENTATION', 'VENDOR_PRODUCT_PAGE', 'MARKETPLACE', 'VIDEO_SOCIAL', 'ACADEMIC_GOV', 'OTHER');
CREATE TYPE "SourceOwnership" AS ENUM ('OWNED', 'COMPETITOR', 'THIRD_PARTY');
CREATE TYPE "MentionSourceType" AS ENUM ('AI_RESPONSE', 'SEARCH_RESULT');
CREATE TYPE "MatchType" AS ENUM ('EXACT', 'ALIAS', 'FUZZY', 'DISAMBIGUATED');
CREATE TYPE "Aspect" AS ENUM ('PRICING', 'QUALITY', 'FEATURES', 'EASE_OF_USE', 'SUPPORT', 'RELIABILITY', 'PERFORMANCE', 'SECURITY_PRIVACY', 'INTEGRATIONS', 'GENERAL');
CREATE TYPE "SentimentLabel" AS ENUM ('POSITIVE', 'NEGATIVE', 'NEUTRAL', 'MIXED');
CREATE TYPE "ModelTask" AS ENUM ('SENTIMENT', 'EMBEDDING', 'ENTITY');
CREATE TYPE "ModelKind" AS ENUM ('BASELINE', 'CUSTOM');
CREATE TYPE "ModelStatus" AS ENUM ('STAGED', 'ACTIVE', 'RETIRED', 'REJECTED');
CREATE TYPE "OpportunityType" AS ENUM ('PROMPT_GAP', 'TOPIC_GAP', 'CONTENT_GAP', 'SOURCE_OPPORTUNITY', 'SENTIMENT_RISK');
CREATE TYPE "OpportunityStatus" AS ENUM ('NEW', 'IN_REVIEW', 'ACCEPTED', 'IN_PROGRESS', 'DONE', 'DISMISSED');
CREATE TYPE "BriefStatus" AS ENUM ('DRAFT', 'IN_REVIEW', 'APPROVED', 'REJECTED');
CREATE TYPE "AuditStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED');
CREATE TYPE "AuditCategory" AS ENUM ('TECHNICAL', 'CONTENT', 'STRUCTURED_DATA', 'LINKING', 'FRESHNESS', 'COVERAGE');
CREATE TYPE "AuditSeverity" AS ENUM ('HIGH', 'MEDIUM', 'LOW', 'INFO');
CREATE TYPE "ProviderName" AS ENUM ('OPENROUTER', 'TAVILY', 'ML');

-- Identity & Tenancy
CREATE TABLE "users" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "email" TEXT NOT NULL,
  "password_hash" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "email_verified_at" TIMESTAMPTZ,
  "failed_login_count" INTEGER NOT NULL DEFAULT 0,
  "locked_until" TIMESTAMPTZ,
  "last_login_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "users_email_key" UNIQUE ("email")
);

CREATE TABLE "sessions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "user_id" UUID NOT NULL,
  "token_hash" TEXT NOT NULL,
  "active_org_id" UUID,
  "csrf_secret" TEXT NOT NULL,
  "ip" TEXT,
  "user_agent" TEXT,
  "expires_at" TIMESTAMPTZ NOT NULL,
  "revoked_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sessions_token_hash_key" UNIQUE ("token_hash"),
  CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

CREATE TABLE "organizations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "name" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "settings" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "organizations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organizations_slug_key" UNIQUE ("slug")
);

CREATE TABLE "organization_members" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "role" "OrgRole" NOT NULL DEFAULT 'ANALYST',
  "joined_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "organization_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organization_members_org_user_key" UNIQUE ("organization_id", "user_id"),
  CONSTRAINT "organization_members_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "organization_members_user_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
);
CREATE INDEX "organization_members_user_id_idx" ON "organization_members"("user_id");

CREATE TABLE "organization_api_keys" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "provider" "ProviderName" NOT NULL,
  "ciphertext" TEXT NOT NULL,
  "iv" TEXT NOT NULL,
  "auth_tag" TEXT NOT NULL,
  "key_version" INTEGER NOT NULL DEFAULT 1,
  "last4" TEXT NOT NULL,
  "created_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "organization_api_keys_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "organization_api_keys_org_provider_key" UNIQUE ("organization_id", "provider")
);

-- Brands
CREATE TABLE "brands" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "kind" "BrandKind" NOT NULL DEFAULT 'PRIMARY',
  "primary_brand_id" UUID,
  "name" TEXT NOT NULL,
  "website_url" TEXT NOT NULL,
  "industry" TEXT NOT NULL DEFAULT '',
  "description" TEXT NOT NULL DEFAULT '',
  "target_countries" TEXT[] NOT NULL DEFAULT ARRAY['US']::TEXT[],
  "target_audience" TEXT NOT NULL DEFAULT '',
  "description_embedding" vector(384),
  "deleted_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "brands_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "brands_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "brands_primary_fkey" FOREIGN KEY ("primary_brand_id") REFERENCES "brands"("id")
);
CREATE INDEX "brands_org_kind_idx" ON "brands"("organization_id", "kind");

CREATE TABLE "brand_aliases" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "alias" TEXT NOT NULL,
  "alias_type" "AliasType" NOT NULL DEFAULT 'NAME',
  "case_sensitive" BOOLEAN NOT NULL DEFAULT FALSE,
  "is_ambiguous" BOOLEAN NOT NULL DEFAULT FALSE,
  "context_keywords" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "brand_aliases_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "brand_aliases_brand_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE
);
CREATE INDEX "brand_aliases_org_idx" ON "brand_aliases"("organization_id");
CREATE INDEX "brand_aliases_brand_idx" ON "brand_aliases"("brand_id");

CREATE TABLE "brand_domains" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "domain" TEXT NOT NULL,
  "is_primary" BOOLEAN NOT NULL DEFAULT TRUE,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "brand_domains_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "brand_domains_org_domain_key" UNIQUE ("organization_id", "domain"),
  CONSTRAINT "brand_domains_brand_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE
);

-- Prompts, Topics, Personas
CREATE TABLE "topics" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "source" "TopicSource" NOT NULL DEFAULT 'MANUAL',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "topics_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "topics_org_name_key" UNIQUE ("organization_id", "name"),
  CONSTRAINT "topics_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);

CREATE TABLE "personas" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "expertise_level" TEXT NOT NULL DEFAULT 'intermediate',
  "goals" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "personas_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "personas_org_name_key" UNIQUE ("organization_id", "name"),
  CONSTRAINT "personas_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);

CREATE TABLE "prompts" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "text" TEXT NOT NULL,
  "text_hash" TEXT NOT NULL,
  "topic_id" UUID,
  "persona_id" UUID,
  "intent" "SearchIntent",
  "intent_suggested" "SearchIntent",
  "intent_confidence" DOUBLE PRECISION,
  "country" TEXT NOT NULL DEFAULT 'US',
  "language" TEXT NOT NULL DEFAULT 'en',
  "business_relevance" INTEGER NOT NULL DEFAULT 3,
  "persona_injection" BOOLEAN NOT NULL DEFAULT FALSE,
  "is_active" BOOLEAN NOT NULL DEFAULT TRUE,
  "deleted_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "prompts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "prompts_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "prompts_topic_fkey" FOREIGN KEY ("topic_id") REFERENCES "topics"("id") ON DELETE SET NULL,
  CONSTRAINT "prompts_persona_fkey" FOREIGN KEY ("persona_id") REFERENCES "personas"("id") ON DELETE SET NULL
);
CREATE INDEX "prompts_org_active_idx" ON "prompts"("organization_id", "is_active");
CREATE INDEX "prompts_org_topic_idx" ON "prompts"("organization_id", "topic_id");

CREATE TABLE "prompt_embeddings" (
  "prompt_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "model_name" TEXT NOT NULL,
  "text_hash" TEXT NOT NULL,
  "embedding" vector(384) NOT NULL,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "prompt_embeddings_pkey" PRIMARY KEY ("prompt_id"),
  CONSTRAINT "prompt_embeddings_prompt_fkey" FOREIGN KEY ("prompt_id") REFERENCES "prompts"("id") ON DELETE CASCADE
);
CREATE INDEX "prompt_embeddings_org_idx" ON "prompt_embeddings"("organization_id");
CREATE INDEX "prompt_embeddings_hnsw_idx" ON "prompt_embeddings" USING hnsw ("embedding" vector_cosine_ops);

-- Models & Runs
CREATE TABLE "llm_models" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "provider" TEXT NOT NULL DEFAULT 'openrouter',
  "model_identifier" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "is_free" BOOLEAN NOT NULL DEFAULT TRUE,
  "enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "context_length" INTEGER,
  "last_health_check_at" TIMESTAMPTZ,
  "last_health_status" TEXT,
  "deprecated_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "llm_models_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "llm_models_provider_model_key" UNIQUE ("provider", "model_identifier")
);

CREATE TABLE "run_batches" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "trigger" "RunTrigger" NOT NULL DEFAULT 'MANUAL',
  "triggered_by" UUID,
  "status" "RunBatchStatus" NOT NULL DEFAULT 'QUEUED',
  "config" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "benchmark_config_hash" TEXT NOT NULL,
  "idempotency_key" TEXT,
  "counts" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "started_at" TIMESTAMPTZ,
  "finished_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "run_batches_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "run_batches_org_idemp_key" UNIQUE ("organization_id", "idempotency_key"),
  CONSTRAINT "run_batches_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);
CREATE INDEX "run_batches_org_created_idx" ON "run_batches"("organization_id", "created_at" DESC);

CREATE TABLE "provider_runs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "run_batch_id" UUID NOT NULL,
  "prompt_id" UUID NOT NULL,
  "prompt_text_hash" TEXT NOT NULL,
  "final_prompt_text" TEXT NOT NULL,
  "llm_model_id" UUID NOT NULL,
  "repetition_index" INTEGER NOT NULL DEFAULT 0,
  "status" "ProviderRunStatus" NOT NULL DEFAULT 'PENDING',
  "attempt_count" INTEGER NOT NULL DEFAULT 0,
  "error_kind" TEXT,
  "error_message" TEXT,
  "started_at" TIMESTAMPTZ,
  "finished_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "provider_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "provider_runs_unique_slot" UNIQUE ("run_batch_id", "prompt_id", "llm_model_id", "repetition_index"),
  CONSTRAINT "provider_runs_batch_fkey" FOREIGN KEY ("run_batch_id") REFERENCES "run_batches"("id") ON DELETE CASCADE,
  CONSTRAINT "provider_runs_prompt_fkey" FOREIGN KEY ("prompt_id") REFERENCES "prompts"("id") ON DELETE CASCADE,
  CONSTRAINT "provider_runs_model_fkey" FOREIGN KEY ("llm_model_id") REFERENCES "llm_models"("id")
);
CREATE INDEX "provider_runs_org_prompt_idx" ON "provider_runs"("organization_id", "prompt_id", "created_at");
CREATE INDEX "provider_runs_status_idx" ON "provider_runs"("status");

CREATE TABLE "ai_responses" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "provider_run_id" UUID NOT NULL,
  "prompt_id" UUID NOT NULL,
  "requested_model" TEXT NOT NULL,
  "served_model" TEXT NOT NULL,
  "text_raw" TEXT NOT NULL,
  "text_plain" TEXT NOT NULL,
  "finish_reason" TEXT,
  "temperature" DOUBLE PRECISION NOT NULL DEFAULT 0.7,
  "latency_ms" INTEGER NOT NULL,
  "provider_request_id" TEXT,
  "raw_response" JSONB NOT NULL,
  "analysis_status" "AnalysisStatus" NOT NULL DEFAULT 'PENDING',
  "analyzer_version" TEXT NOT NULL DEFAULT 'v1',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "ai_responses_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ai_responses_run_key" UNIQUE ("provider_run_id"),
  CONSTRAINT "ai_responses_run_fkey" FOREIGN KEY ("provider_run_id") REFERENCES "provider_runs"("id") ON DELETE CASCADE,
  CONSTRAINT "ai_responses_prompt_fkey" FOREIGN KEY ("prompt_id") REFERENCES "prompts"("id") ON DELETE CASCADE
);
CREATE INDEX "ai_responses_org_prompt_idx" ON "ai_responses"("organization_id", "prompt_id", "created_at");
CREATE INDEX "ai_responses_org_model_idx" ON "ai_responses"("organization_id", "served_model", "created_at");

CREATE TABLE "response_citations" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "ai_response_id" UUID NOT NULL,
  "evidence_type" "EvidenceType" NOT NULL,
  "url" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "title" TEXT,
  "char_start" INTEGER,
  "verified" "CitationVerifyStatus" NOT NULL DEFAULT 'UNCHECKED',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "response_citations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "response_citations_resp_fkey" FOREIGN KEY ("ai_response_id") REFERENCES "ai_responses"("id") ON DELETE CASCADE
);
CREATE INDEX "response_citations_resp_idx" ON "response_citations"("ai_response_id");
CREATE INDEX "response_citations_org_domain_idx" ON "response_citations"("organization_id", "domain");

CREATE TABLE "response_features" (
  "ai_response_id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "prompt_id" UUID NOT NULL,
  "served_model" TEXT NOT NULL,
  "run_date" DATE NOT NULL,
  "answer_format" "AnswerFormat" NOT NULL,
  "mentioned_brand_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "brand_ranks" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "mention_counts" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "word_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "response_features_pkey" PRIMARY KEY ("ai_response_id"),
  CONSTRAINT "response_features_resp_fkey" FOREIGN KEY ("ai_response_id") REFERENCES "ai_responses"("id") ON DELETE CASCADE
);
CREATE INDEX "response_features_org_date_model_idx" ON "response_features"("organization_id", "run_date", "served_model");
CREATE INDEX "response_features_org_date_fmt_idx" ON "response_features"("organization_id", "run_date", "answer_format");
CREATE INDEX "response_features_brands_gin_idx" ON "response_features" USING GIN ("mentioned_brand_ids");

CREATE TABLE "search_runs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "run_batch_id" UUID NOT NULL,
  "prompt_id" UUID NOT NULL,
  "query_text" TEXT NOT NULL,
  "params" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "status" "ProviderRunStatus" NOT NULL DEFAULT 'PENDING',
  "cache_hit" BOOLEAN NOT NULL DEFAULT FALSE,
  "credits_used" INTEGER NOT NULL DEFAULT 0,
  "error_kind" TEXT,
  "error_message" TEXT,
  "raw_response" JSONB,
  "latency_ms" INTEGER,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "search_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "search_runs_batch_prompt_key" UNIQUE ("run_batch_id", "prompt_id"),
  CONSTRAINT "search_runs_batch_fkey" FOREIGN KEY ("run_batch_id") REFERENCES "run_batches"("id") ON DELETE CASCADE,
  CONSTRAINT "search_runs_prompt_fkey" FOREIGN KEY ("prompt_id") REFERENCES "prompts"("id") ON DELETE CASCADE
);
CREATE INDEX "search_runs_org_prompt_idx" ON "search_runs"("organization_id", "prompt_id", "created_at");

CREATE TABLE "web_sources" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "url_normalized" TEXT NOT NULL,
  "url_hash" TEXT NOT NULL,
  "domain" TEXT NOT NULL,
  "host" TEXT NOT NULL,
  "title" TEXT NOT NULL DEFAULT '',
  "source_category" "SourceCategory" NOT NULL DEFAULT 'OTHER',
  "first_seen_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "web_sources_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "web_sources_url_hash_key" UNIQUE ("url_hash")
);
CREATE INDEX "web_sources_domain_idx" ON "web_sources"("domain");

CREATE TABLE "search_results" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "search_run_id" UUID NOT NULL,
  "web_source_id" UUID NOT NULL,
  "rank" INTEGER NOT NULL,
  "score" DOUBLE PRECISION,
  "snippet" TEXT NOT NULL DEFAULT '',
  "published_date" TEXT,
  "ownership" "SourceOwnership" NOT NULL DEFAULT 'THIRD_PARTY',
  "owner_brand_id" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "search_results_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "search_results_run_rank_key" UNIQUE ("search_run_id", "rank"),
  CONSTRAINT "search_results_run_fkey" FOREIGN KEY ("search_run_id") REFERENCES "search_runs"("id") ON DELETE CASCADE,
  CONSTRAINT "search_results_src_fkey" FOREIGN KEY ("web_source_id") REFERENCES "web_sources"("id"),
  CONSTRAINT "search_results_brand_fkey" FOREIGN KEY ("owner_brand_id") REFERENCES "brands"("id") ON DELETE SET NULL
);
CREATE INDEX "search_results_org_src_idx" ON "search_results"("organization_id", "web_source_id");

-- NLP & Models
CREATE TABLE "brand_mentions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "alias_id" UUID,
  "source_type" "MentionSourceType" NOT NULL,
  "ai_response_id" UUID,
  "search_result_id" UUID,
  "matched_text" TEXT NOT NULL,
  "char_start" INTEGER NOT NULL,
  "char_end" INTEGER NOT NULL,
  "sentence_text" TEXT NOT NULL,
  "context_text" TEXT NOT NULL,
  "match_type" "MatchType" NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL,
  "is_accepted" BOOLEAN NOT NULL DEFAULT TRUE,
  "extractor_version" TEXT NOT NULL DEFAULT 'v1',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "brand_mentions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "brand_mentions_brand_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE,
  CONSTRAINT "brand_mentions_resp_fkey" FOREIGN KEY ("ai_response_id") REFERENCES "ai_responses"("id") ON DELETE CASCADE,
  CONSTRAINT "brand_mentions_sr_fkey" FOREIGN KEY ("search_result_id") REFERENCES "search_results"("id") ON DELETE CASCADE,
  CONSTRAINT "brand_mentions_source_xor" CHECK (
    ("ai_response_id" IS NOT NULL AND "search_result_id" IS NULL)
    OR ("ai_response_id" IS NULL AND "search_result_id" IS NOT NULL)
  )
);
CREATE INDEX "brand_mentions_org_brand_idx" ON "brand_mentions"("organization_id", "brand_id");
CREATE INDEX "brand_mentions_resp_idx" ON "brand_mentions"("ai_response_id");

CREATE TABLE "model_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "task" "ModelTask" NOT NULL,
  "name" TEXT NOT NULL,
  "version" TEXT NOT NULL,
  "kind" "ModelKind" NOT NULL,
  "base_model" TEXT NOT NULL,
  "artifact_path" TEXT,
  "artifact_sha256" TEXT,
  "label_map" JSONB NOT NULL,
  "input_format_version" INTEGER NOT NULL DEFAULT 1,
  "metrics" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "baseline_comparison" JSONB,
  "status" "ModelStatus" NOT NULL DEFAULT 'STAGED',
  "activated_at" TIMESTAMPTZ,
  "activated_by" UUID,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "model_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "model_versions_task_name_ver_key" UNIQUE ("task", "name", "version")
);
CREATE UNIQUE INDEX "model_versions_active_task_idx" ON "model_versions"("task") WHERE "status" = 'ACTIVE';

CREATE TABLE "sentiment_predictions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "brand_mention_id" UUID NOT NULL,
  "model_version_id" UUID NOT NULL,
  "aspect" "Aspect" NOT NULL DEFAULT 'GENERAL',
  "label" "SentimentLabel" NOT NULL,
  "probabilities" JSONB NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL,
  "input_text_hash" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "sentiment_predictions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "sentiment_predictions_unique" UNIQUE ("brand_mention_id", "aspect", "model_version_id"),
  CONSTRAINT "sentiment_predictions_mention_fkey" FOREIGN KEY ("brand_mention_id") REFERENCES "brand_mentions"("id") ON DELETE CASCADE,
  CONSTRAINT "sentiment_predictions_model_fkey" FOREIGN KEY ("model_version_id") REFERENCES "model_versions"("id")
);
CREATE INDEX "sentiment_predictions_org_model_label_idx" ON "sentiment_predictions"("organization_id", "model_version_id", "label");

CREATE TABLE "annotation_exports" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "created_by" UUID NOT NULL,
  "sample_count" INTEGER NOT NULL,
  "strategy" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "file_sha256" TEXT NOT NULL,
  "mention_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "annotation_exports_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "annotation_exports_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);
CREATE INDEX "annotation_exports_org_created_idx" ON "annotation_exports"("organization_id", "created_at" DESC);

-- Opportunities & Content
CREATE TABLE "opportunities" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "type" "OpportunityType" NOT NULL,
  "subject_key" TEXT NOT NULL,
  "prompt_id" UUID,
  "topic_id" UUID,
  "domain" TEXT,
  "title" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "score" DOUBLE PRECISION NOT NULL,
  "score_breakdown" JSONB NOT NULL,
  "scoring_version" INTEGER NOT NULL DEFAULT 1,
  "status" "OpportunityStatus" NOT NULL DEFAULT 'NEW',
  "dismissed_reason" TEXT,
  "last_scored_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "opportunities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "opportunities_org_type_subject_key" UNIQUE ("organization_id", "type", "subject_key"),
  CONSTRAINT "opportunities_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "opportunities_prompt_fkey" FOREIGN KEY ("prompt_id") REFERENCES "prompts"("id") ON DELETE SET NULL
);
CREATE INDEX "opportunities_org_status_score_idx" ON "opportunities"("organization_id", "status", "score" DESC);

CREATE TABLE "opportunity_evidence" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "opportunity_id" UUID NOT NULL,
  "evidence_type" "EvidenceType" NOT NULL,
  "ai_response_id" UUID,
  "search_result_id" UUID,
  "brand_mention_id" UUID,
  "excerpt" TEXT NOT NULL,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "opportunity_evidence_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "opportunity_evidence_opp_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "opportunities"("id") ON DELETE CASCADE
);
CREATE INDEX "opportunity_evidence_opp_idx" ON "opportunity_evidence"("opportunity_id");

CREATE TABLE "opportunity_reviews" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "opportunity_id" UUID NOT NULL,
  "actor_id" UUID NOT NULL,
  "from_status" "OpportunityStatus" NOT NULL,
  "to_status" "OpportunityStatus" NOT NULL,
  "note" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "opportunity_reviews_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "opportunity_reviews_opp_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "opportunities"("id") ON DELETE CASCADE,
  CONSTRAINT "opportunity_reviews_actor_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id")
);
CREATE INDEX "opportunity_reviews_opp_created_idx" ON "opportunity_reviews"("opportunity_id", "created_at");

CREATE TABLE "content_briefs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "opportunity_id" UUID,
  "persona_id" UUID,
  "title" TEXT NOT NULL,
  "status" "BriefStatus" NOT NULL DEFAULT 'DRAFT',
  "current_version_no" INTEGER NOT NULL DEFAULT 1,
  "evidence_pack" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by" UUID NOT NULL,
  "approved_by" UUID,
  "approved_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "content_briefs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_briefs_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "content_briefs_opp_fkey" FOREIGN KEY ("opportunity_id") REFERENCES "opportunities"("id") ON DELETE SET NULL
);
CREATE INDEX "content_briefs_org_status_idx" ON "content_briefs"("organization_id", "status");

CREATE TABLE "content_brief_versions" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "brief_id" UUID NOT NULL,
  "version_no" INTEGER NOT NULL,
  "content" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "generation_model" TEXT,
  "validation_warnings" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "created_by" UUID NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "content_brief_versions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "content_brief_versions_brief_ver_key" UNIQUE ("brief_id", "version_no"),
  CONSTRAINT "content_brief_versions_brief_fkey" FOREIGN KEY ("brief_id") REFERENCES "content_briefs"("id") ON DELETE CASCADE
);

-- Website Audits
CREATE TABLE "site_audits" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "brand_id" UUID NOT NULL,
  "root_url" TEXT NOT NULL,
  "status" "AuditStatus" NOT NULL DEFAULT 'QUEUED',
  "max_pages" INTEGER NOT NULL DEFAULT 25,
  "pages_crawled" INTEGER NOT NULL DEFAULT 0,
  "pages_skipped" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "summary_scores" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "started_at" TIMESTAMPTZ,
  "finished_at" TIMESTAMPTZ,
  "error" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "site_audits_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "site_audits_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE,
  CONSTRAINT "site_audits_brand_fkey" FOREIGN KEY ("brand_id") REFERENCES "brands"("id") ON DELETE CASCADE
);
CREATE INDEX "site_audits_org_created_idx" ON "site_audits"("organization_id", "created_at" DESC);

CREATE TABLE "audit_pages" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "site_audit_id" UUID NOT NULL,
  "url" TEXT NOT NULL,
  "status_code" INTEGER NOT NULL,
  "content_type" TEXT NOT NULL DEFAULT '',
  "depth" INTEGER NOT NULL DEFAULT 0,
  "title" TEXT NOT NULL DEFAULT '',
  "meta_description" TEXT NOT NULL DEFAULT '',
  "h1_count" INTEGER NOT NULL DEFAULT 0,
  "headings" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "word_count" INTEGER NOT NULL DEFAULT 0,
  "jsonld_types" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "internal_links_out" INTEGER NOT NULL DEFAULT 0,
  "last_modified" TEXT,
  "fetched_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "content_hash" TEXT NOT NULL DEFAULT '',
  "text_excerpt" TEXT NOT NULL DEFAULT '',
  CONSTRAINT "audit_pages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_pages_audit_url_key" UNIQUE ("site_audit_id", "url"),
  CONSTRAINT "audit_pages_audit_fkey" FOREIGN KEY ("site_audit_id") REFERENCES "site_audits"("id") ON DELETE CASCADE
);

CREATE TABLE "audit_findings" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "site_audit_id" UUID NOT NULL,
  "audit_page_id" UUID,
  "code" TEXT NOT NULL,
  "category" "AuditCategory" NOT NULL,
  "severity" "AuditSeverity" NOT NULL,
  "message" TEXT NOT NULL,
  "recommendation" TEXT NOT NULL,
  "evidence" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "audit_findings_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_findings_audit_fkey" FOREIGN KEY ("site_audit_id") REFERENCES "site_audits"("id") ON DELETE CASCADE,
  CONSTRAINT "audit_findings_page_fkey" FOREIGN KEY ("audit_page_id") REFERENCES "audit_pages"("id") ON DELETE CASCADE
);
CREATE INDEX "audit_findings_audit_sev_idx" ON "audit_findings"("site_audit_id", "severity");

-- Usage & Audit Events
CREATE TABLE "usage_records" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "provider" "ProviderName" NOT NULL,
  "operation" TEXT NOT NULL,
  "model" TEXT,
  "units" INTEGER NOT NULL DEFAULT 1,
  "prompt_tokens" INTEGER NOT NULL DEFAULT 0,
  "completion_tokens" INTEGER NOT NULL DEFAULT 0,
  "cost_usd" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "reference_id" UUID,
  "status" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "usage_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "usage_records_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE
);
CREATE INDEX "usage_records_org_prov_created_idx" ON "usage_records"("organization_id", "provider", "created_at");

CREATE TABLE "audit_events" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID,
  "actor_user_id" UUID,
  "action" TEXT NOT NULL,
  "target_type" TEXT NOT NULL,
  "target_id" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "ip" TEXT,
  "user_agent" TEXT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "audit_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "audit_events_org_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL,
  CONSTRAINT "audit_events_actor_fkey" FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE SET NULL
);
CREATE INDEX "audit_events_org_created_idx" ON "audit_events"("organization_id", "created_at" DESC);
CREATE INDEX "audit_events_actor_idx" ON "audit_events"("actor_user_id");
