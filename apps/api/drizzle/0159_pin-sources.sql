ALTER TABLE "portal_results" ALTER COLUMN "station_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_results" ADD COLUMN "curated_view_id" text;--> statement-breakpoint
ALTER TABLE "portal_results" ADD COLUMN "connector_entity_id" text;--> statement-breakpoint
ALTER TABLE "portal_results" ADD CONSTRAINT "portal_results_curated_view_id_curated_views_id_fk" FOREIGN KEY ("curated_view_id") REFERENCES "public"."curated_views"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_results" ADD CONSTRAINT "portal_results_connector_entity_id_connector_entities_id_fk" FOREIGN KEY ("connector_entity_id") REFERENCES "public"."connector_entities"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "portal_results_curated_view_idx" ON "portal_results" USING btree ("curated_view_id") WHERE deleted IS NULL;--> statement-breakpoint
CREATE INDEX "portal_results_connector_entity_idx" ON "portal_results" USING btree ("connector_entity_id") WHERE deleted IS NULL;--> statement-breakpoint
ALTER TABLE "portal_results" ADD CONSTRAINT "portal_results_one_source_chk" CHECK (num_nonnulls("portal_results"."station_id", "portal_results"."curated_view_id", "portal_results"."connector_entity_id") = 1);