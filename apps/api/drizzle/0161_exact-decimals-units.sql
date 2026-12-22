CREATE TABLE "units" (
	"id" text PRIMARY KEY NOT NULL,
	"created" bigint NOT NULL,
	"created_by" text NOT NULL,
	"updated" bigint,
	"updated_by" text,
	"deleted" bigint,
	"deleted_by" text,
	"organization_id" text NOT NULL,
	"key" text NOT NULL,
	"label" text NOT NULL,
	"suffix" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "column_definitions" ADD COLUMN "scale" smallint;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD COLUMN "unit_currency" text;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD COLUMN "unit_builtin" text;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD COLUMN "unit_org_unit_id" text;--> statement-breakpoint
ALTER TABLE "units" ADD CONSTRAINT "units_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "units_org_key_unique" ON "units" USING btree ("organization_id","key") WHERE deleted IS NULL;--> statement-breakpoint
CREATE INDEX "units_org_created_idx" ON "units" USING btree ("organization_id","created","id") WHERE deleted IS NULL;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD CONSTRAINT "column_definitions_unit_org_unit_id_units_id_fk" FOREIGN KEY ("unit_org_unit_id") REFERENCES "public"."units"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "column_definitions_org_unit_idx" ON "column_definitions" USING btree ("unit_org_unit_id") WHERE deleted IS NULL;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD CONSTRAINT "column_definitions_number_fields_check" CHECK ("column_definitions"."type" = 'number' OR ("column_definitions"."scale" IS NULL AND "column_definitions"."unit_currency" IS NULL AND "column_definitions"."unit_builtin" IS NULL AND "column_definitions"."unit_org_unit_id" IS NULL)) NOT VALID;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD CONSTRAINT "column_definitions_one_named_unit_check" CHECK ("column_definitions"."unit_builtin" IS NULL OR "column_definitions"."unit_org_unit_id" IS NULL) NOT VALID;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD CONSTRAINT "column_definitions_number_canonical_format_check" CHECK ("column_definitions"."type" <> 'number' OR "column_definitions"."canonical_format" IS NULL) NOT VALID;--> statement-breakpoint
ALTER TABLE "column_definitions" ADD CONSTRAINT "column_definitions_scale_range_check" CHECK ("column_definitions"."scale" IS NULL OR "column_definitions"."scale" BETWEEN 0 AND 12) NOT VALID;--> statement-breakpoint
-- #1349 data step: number columns trade their canonical format for a scale
-- and a unit. Every row, tombstones included, so the CHECKs validate.
UPDATE "column_definitions" SET
	"unit_currency" = CASE "canonical_format"
		WHEN '$#,##0.00' THEN 'USD'
		WHEN '€#,##0.00' THEN 'EUR'
		WHEN '£#,##0.00' THEN 'GBP'
		WHEN '¥#,##0' THEN 'JPY'
	END,
	"unit_builtin" = CASE WHEN "canonical_format" = '0.00%' THEN 'percent' END,
	"scale" = CASE "canonical_format"
		WHEN '$#,##0.00' THEN 2
		WHEN '€#,##0.00' THEN 2
		WHEN '£#,##0.00' THEN 2
		WHEN '¥#,##0' THEN 0
		WHEN '#,##0.00' THEN 2
		WHEN '#,##0.000' THEN 3
		WHEN '#,##0' THEN 0
		WHEN '0.00%' THEN 2
	END,
	"canonical_format" = NULL
WHERE "type" = 'number';--> statement-breakpoint
-- A mapping's `currency` / `precision:N` format becomes its column's scale,
-- only where the column has none yet and every such live mapping agrees
-- (capped at the maximum scale, 12).
WITH "mapping_scales" AS (
	SELECT "column_definition_id",
		CASE WHEN "format" = 'currency' THEN 2
			ELSE LEAST(substring("format" FROM 11)::numeric, 12)::int END AS "scale"
	FROM "field_mappings"
	WHERE "deleted" IS NULL
		AND ("format" = 'currency' OR "format" ~ '^precision:[0-9]+$')
), "agreed" AS (
	SELECT "column_definition_id", min("scale") AS "scale"
	FROM "mapping_scales"
	GROUP BY "column_definition_id"
	HAVING count(DISTINCT "scale") = 1
)
UPDATE "column_definitions" c SET "scale" = a."scale"
FROM "agreed" a
WHERE c."id" = a."column_definition_id"
	AND c."type" = 'number'
	AND c."scale" IS NULL;--> statement-breakpoint
UPDATE "field_mappings" SET "format" = NULL
WHERE "format" = 'currency' OR "format" ~ '^precision:';--> statement-breakpoint
ALTER TABLE "column_definitions" VALIDATE CONSTRAINT "column_definitions_number_fields_check";--> statement-breakpoint
ALTER TABLE "column_definitions" VALIDATE CONSTRAINT "column_definitions_one_named_unit_check";--> statement-breakpoint
ALTER TABLE "column_definitions" VALIDATE CONSTRAINT "column_definitions_number_canonical_format_check";--> statement-breakpoint
ALTER TABLE "column_definitions" VALIDATE CONSTRAINT "column_definitions_scale_range_check";
