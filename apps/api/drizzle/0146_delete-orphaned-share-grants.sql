-- #1171: DELETE /api/stations/:id and DELETE /api/portal-results/:id
-- soft-deleted the object but left its share grants in permission_grants,
-- naming a deleted station or pin, and an org reset hard-deleted every
-- station and pin but swept only curated-view grants. The routes and the
-- reset now remove them; this removes the rows already left behind.
--
-- A grant is an orphan when no live station (or pin) in its org has its id:
-- the object was soft-deleted, or is gone altogether. Hard delete, matching
-- the routes and the share/revoke path; like the routes' sweep it takes only
-- live grant rows, and a grant with no resource id (a class-level grant)
-- names no object and is left alone. A second run is a no-op.
DELETE FROM permission_grants AS g
WHERE g.resource_type = 'station'
  AND g.resource_id IS NOT NULL
  AND g.deleted IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM stations AS s
    WHERE s.id = g.resource_id
      AND s.organization_id = g.organization_id
      AND s.deleted IS NULL
  );
--> statement-breakpoint
DELETE FROM permission_grants AS g
WHERE g.resource_type = 'pin'
  AND g.resource_id IS NOT NULL
  AND g.deleted IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM portal_results AS r
    WHERE r.id = g.resource_id
      AND r.organization_id = g.organization_id
      AND r.deleted IS NULL
  );
