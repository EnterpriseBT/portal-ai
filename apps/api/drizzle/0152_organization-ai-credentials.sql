CREATE TABLE "organization_ai_credentials" (
	"id" text PRIMARY KEY NOT NULL,
	"created" bigint NOT NULL,
	"created_by" text NOT NULL,
	"updated" bigint,
	"updated_by" text,
	"deleted" bigint,
	"deleted_by" text,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"provider" text NOT NULL,
	"region" text,
	"resource_name" text,
	"location" text,
	"project" text,
	"secrets" text NOT NULL,
	"key_hint" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"rejected_reason" text,
	"rejected_at" bigint
);
--> statement-breakpoint
ALTER TABLE "organization_ai_models" ADD COLUMN "credential_id" text;--> statement-breakpoint
ALTER TABLE "organization_ai_credentials" ADD CONSTRAINT "organization_ai_credentials_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_ai_credentials_org_name_unique" ON "organization_ai_credentials" USING btree ("organization_id","name") WHERE deleted IS NULL;--> statement-breakpoint
CREATE INDEX "organization_ai_credentials_org_idx" ON "organization_ai_credentials" USING btree ("organization_id") WHERE deleted IS NULL;--> statement-breakpoint
ALTER TABLE "organization_ai_models" ADD CONSTRAINT "organization_ai_models_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."organization_ai_credentials"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "organization_ai_models" ADD CONSTRAINT "organization_ai_models_org_account_credential_check" CHECK ("organization_ai_models"."deleted" IS NOT NULL OR ("organization_ai_models"."account" = 'org') = ("organization_ai_models"."credential_id" IS NOT NULL));