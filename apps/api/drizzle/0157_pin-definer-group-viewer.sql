-- #1248: a pin runs as a user, a group, or each viewer (`viewer`, no id).
-- `role` is dropped from the definer types: nothing ever wrote it (checked
-- locally and on app-dev before this migration). Fail closed rather than
-- strand a pin on a type the app no longer reads.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "portal_results" WHERE "definer_principal_type" NOT IN ('user', 'group', 'viewer')) THEN
    RAISE EXCEPTION 'portal_results has a definer type other than user/group/viewer; resolve it before #1248';
  END IF;
END $$;
--> statement-breakpoint
CREATE TABLE "pin_viewer_sources" (
	"id" text PRIMARY KEY NOT NULL,
	"created" bigint NOT NULL,
	"created_by" text NOT NULL,
	"updated" bigint,
	"updated_by" text,
	"deleted" bigint,
	"deleted_by" text,
	"organization_id" text NOT NULL,
	"portal_result_id" text NOT NULL,
	"user_id" text NOT NULL,
	"view_key" text NOT NULL,
	"curated_view_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "portal_results" ALTER COLUMN "definer_principal_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pin_viewer_sources" ADD CONSTRAINT "pin_viewer_sources_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_viewer_sources" ADD CONSTRAINT "pin_viewer_sources_portal_result_id_portal_results_id_fk" FOREIGN KEY ("portal_result_id") REFERENCES "public"."portal_results"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pin_viewer_sources" ADD CONSTRAINT "pin_viewer_sources_curated_view_id_curated_views_id_fk" FOREIGN KEY ("curated_view_id") REFERENCES "public"."curated_views"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pin_viewer_sources_choice_unique" ON "pin_viewer_sources" USING btree ("portal_result_id","user_id","view_key") WHERE deleted IS NULL;--> statement-breakpoint
ALTER TABLE "portal_results" ADD CONSTRAINT "portal_results_definer_id_chk" CHECK (("portal_results"."definer_principal_type" = 'viewer') = ("portal_results"."definer_principal_id" IS NULL));