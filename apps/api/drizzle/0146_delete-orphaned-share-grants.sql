-- #1171: DELETE /api/stations/:id and DELETE /api/portal-results/:id
-- soft-deleted the object but left its share grants in permission_grants,
-- naming a deleted station or pin. The routes now remove them in the delete's
-- transaction, as a curated view's delete already did (#802); this removes
-- the rows already left behind.
--
-- Hard delete, matching the routes and the share/revoke path: a grant on a
-- deleted object authorizes nothing and nothing restores one. Grants on live
-- objects are untouched, so a second run is a no-op.
DELETE FROM permission_grants AS g
USING stations AS s
WHERE g.resource_type = 'station'
  AND g.resource_id = s.id
  AND g.organization_id = s.organization_id
  AND s.deleted IS NOT NULL;
--> statement-breakpoint
DELETE FROM permission_grants AS g
USING portal_results AS r
WHERE g.resource_type = 'pin'
  AND g.resource_id = r.id
  AND g.organization_id = r.organization_id
  AND r.deleted IS NOT NULL;
