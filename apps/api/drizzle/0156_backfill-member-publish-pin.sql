-- #1248: backfill the member `publish pin` statement into every existing
-- org's MemberAccess policy.
--
-- `publish` chooses whose access a pin's data runs with: its creator, a group
-- or each viewer. A member may do that for the pins they create, as they may
-- share them. New orgs get the statement from the seed (seed.service.ts
-- SEED_SYSTEM_POLICIES); existing orgs get it here.
--
-- The deterministic id matches the seed byte for byte, so the two paths never
-- collide. Idempotent via ON CONFLICT DO NOTHING; INSERT-only. The policy
-- filter mirrors the seed's `deleted IS NULL` (#627), and the org filter skips
-- a deleted org.
--
-- backfill:member-publish-pin
INSERT INTO "permission_statements" (
  "id", "created", "created_by", "updated", "updated_by", "deleted", "deleted_by",
  "organization_id", "policy_id", "effect", "verb", "resource_type", "resource_id", "condition"
)
SELECT
  'sysstmt:' || p."organization_id" || ':MemberAccess:allow:publish:pin:created_by_caller',
  (extract(epoch from now()) * 1000)::bigint, portalai_system_id(), NULL, NULL, NULL, NULL,
  p."organization_id", p."id", 'allow', 'publish', 'pin', NULL, 'created_by_caller'
FROM "permission_policies" p
JOIN "organizations" o ON o."id" = p."organization_id" AND o."deleted" IS NULL
-- principal-literal-ok: 'system' is the policy kind, not a principal
WHERE p."name" = 'MemberAccess' AND p."kind" = 'system' AND p."deleted" IS NULL
ON CONFLICT DO NOTHING;
