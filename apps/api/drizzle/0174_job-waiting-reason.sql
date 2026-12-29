ALTER TABLE "jobs" ADD COLUMN "waiting_reason" text;--> statement-breakpoint
CREATE INDEX "jobs_org_type_active_idx" ON "jobs" USING btree ("organization_id","type") WHERE "jobs"."status" = 'active';--> statement-breakpoint
ALTER TABLE "jobs" ADD CONSTRAINT "jobs_waiting_reason_check" CHECK ("jobs"."waiting_reason" IN ('org_limit'));