-- #1417: where a whole-source transform keeps its computed values between
-- its compute phase and its batched writes. Each job creates one unlogged
-- table here, "bt_<job id hex>", and drops it when it ends; the stranded-job
-- reaper and an hourly maintenance sweep drop any a crash left behind.
--
-- Migrations run as the API's own role, so it owns the schema and creates
-- and drops the tables. Nobody else gets anything: agent SQL runs as the SQL
-- reader role, which has no grant here, so it can't name a staging table
-- even though the gate would already refuse the relation. Idempotent.
CREATE SCHEMA IF NOT EXISTS bulk_transform_staging;
--> statement-breakpoint
REVOKE ALL ON SCHEMA bulk_transform_staging FROM PUBLIC;
