CREATE TABLE "invitation_emails" (
	"id" text PRIMARY KEY NOT NULL,
	"created" bigint NOT NULL,
	"created_by" text NOT NULL,
	"updated" bigint,
	"updated_by" text,
	"deleted" bigint,
	"deleted_by" text,
	"organization_id" text NOT NULL,
	"invitation_id" text NOT NULL,
	"provider" text NOT NULL,
	"status" text NOT NULL,
	"provider_message_id" text,
	"error_code" text,
	"status_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "invitation_emails" ADD CONSTRAINT "invitation_emails_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "invitation_emails" ADD CONSTRAINT "invitation_emails_invitation_id_invitations_id_fk" FOREIGN KEY ("invitation_id") REFERENCES "public"."invitations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "invitation_emails_org_created_idx" ON "invitation_emails" USING btree ("organization_id","created","id") WHERE "invitation_emails"."deleted" IS NULL;--> statement-breakpoint
CREATE INDEX "invitation_emails_invitation_created_idx" ON "invitation_emails" USING btree ("invitation_id","created") WHERE "invitation_emails"."deleted" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "invitation_emails_provider_message_id_unique" ON "invitation_emails" USING btree ("provider_message_id") WHERE "invitation_emails"."provider_message_id" IS NOT NULL AND "invitation_emails"."deleted" IS NULL;