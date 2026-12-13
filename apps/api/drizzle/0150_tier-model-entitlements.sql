ALTER TABLE "tiers" ADD COLUMN "allowed_models" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "tiers" ADD COLUMN "byo_model_credentials" boolean DEFAULT false NOT NULL;