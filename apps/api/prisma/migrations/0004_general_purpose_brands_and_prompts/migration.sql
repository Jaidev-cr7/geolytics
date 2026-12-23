-- Additive migration for general-purpose, industry-agnostic brand profiles and brand-associated prompts.
-- Preserves all historical brand, competitor, prompt, mention, and sentiment records.

ALTER TABLE "brands"
  ADD COLUMN IF NOT EXISTS "products_services" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "monitoring_active" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "metadata" JSONB NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE "prompts"
  ADD COLUMN IF NOT EXISTS "target_brand_id" UUID;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'prompts_target_brand_id_fkey'
  ) THEN
    ALTER TABLE "prompts"
      ADD CONSTRAINT "prompts_target_brand_id_fkey"
      FOREIGN KEY ("target_brand_id")
      REFERENCES "brands"("id")
      ON DELETE SET NULL
      ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "prompts_organization_id_target_brand_id_idx"
  ON "prompts"("organization_id", "target_brand_id");
