-- #1370: the Financial toolpack is retired. Its maths (NPV, IRR, loan
-- payments, depreciation, bonds) are SQL functions in the `platform` schema
-- (0162-0165), on every tier, and its dataset tools are SQL patterns. The
-- code no longer knows the `financial` slug, so its station rows are
-- soft-deleted (a station left with no packs stays valid) and tier rows stop
-- listing it. Both statements match nothing on a second run.
UPDATE station_toolpacks
SET deleted = (extract(epoch from now()) * 1000)::bigint,
    deleted_by = portalai_system_id()
WHERE builtin_slug = 'financial' AND deleted IS NULL;
--> statement-breakpoint
UPDATE tiers
SET builtin_toolpacks = builtin_toolpacks - 'financial'
WHERE builtin_toolpacks ? 'financial';
