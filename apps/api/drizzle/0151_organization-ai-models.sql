CREATE TABLE "organization_ai_models" (
	"id" text PRIMARY KEY NOT NULL,
	"created" bigint NOT NULL,
	"created_by" text NOT NULL,
	"updated" bigint,
	"updated_by" text,
	"deleted" bigint,
	"deleted_by" text,
	"organization_id" text NOT NULL,
	"role" text NOT NULL,
	"model_id" text NOT NULL,
	"account" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "portal_messages" ADD COLUMN "model" jsonb;--> statement-breakpoint
ALTER TABLE "organization_ai_models" ADD CONSTRAINT "organization_ai_models_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "organization_ai_models_org_role_unique" ON "organization_ai_models" USING btree ("organization_id","role") WHERE deleted IS NULL;