CREATE TABLE "period_set_periods" (
	"period_set_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"ordinal" integer NOT NULL,
	"fiscal_year" integer NOT NULL,
	"name" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	CONSTRAINT "period_set_periods_period_set_id_start_date_pk" PRIMARY KEY("period_set_id","start_date")
);
--> statement-breakpoint
CREATE TABLE "period_set_references" (
	"period_set_id" text NOT NULL,
	"organization_id" text NOT NULL,
	"referrer_type" text NOT NULL,
	"referrer_id" text NOT NULL,
	"created" bigint NOT NULL,
	CONSTRAINT "period_set_references_period_set_id_referrer_type_referrer_id_pk" PRIMARY KEY("period_set_id","referrer_type","referrer_id")
);
--> statement-breakpoint
CREATE TABLE "period_sets" (
	"id" text PRIMARY KEY NOT NULL,
	"created" bigint NOT NULL,
	"created_by" text NOT NULL,
	"updated" bigint,
	"updated_by" text,
	"deleted" bigint,
	"deleted_by" text,
	"organization_id" text NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"definition" jsonb NOT NULL,
	"is_fiscal_year" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "period_set_periods" ADD CONSTRAINT "period_set_periods_period_set_id_period_sets_id_fk" FOREIGN KEY ("period_set_id") REFERENCES "public"."period_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_set_periods" ADD CONSTRAINT "period_set_periods_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_set_references" ADD CONSTRAINT "period_set_references_period_set_id_period_sets_id_fk" FOREIGN KEY ("period_set_id") REFERENCES "public"."period_sets"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_set_references" ADD CONSTRAINT "period_set_references_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "period_sets" ADD CONSTRAINT "period_sets_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "period_set_periods_lookup_idx" ON "period_set_periods" USING btree ("organization_id","period_set_id","start_date","end_date");--> statement-breakpoint
CREATE INDEX "period_set_references_referrer_idx" ON "period_set_references" USING btree ("referrer_type","referrer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "period_sets_org_key_unique" ON "period_sets" USING btree ("organization_id","key") WHERE deleted IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "period_sets_org_fiscal_year_unique" ON "period_sets" USING btree ("organization_id") WHERE is_fiscal_year AND deleted IS NULL;--> statement-breakpoint
CREATE INDEX "period_sets_org_idx" ON "period_sets" USING btree ("organization_id") WHERE deleted IS NULL;