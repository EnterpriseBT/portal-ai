-- #845: backfill the member `read group` and `read role` statements into every
-- existing org's MemberAccess policy.
--
-- Groups and roles became permission resource types so a share can target
-- them: reading one lets a member see its name and members and share with it.
-- Every member reads every group and role by default; an admin hides one with
-- `deny read group:<id>` / `deny read role:<id>`. New orgs get the statements
-- from the seed (seed.service.ts SEED_SYSTEM_POLICIES); existing orgs get them
-- here.
--
-- Deterministic ids match the seed byte for byte, so the two paths never
-- collide. Idempotent via ON CONFLICT DO NOTHING; INSERT-only. The policy
-- filter mirrors the seed's `deleted IS NULL` (#627), and the org filter skips
-- a deleted org.
--
-- backfill:member-group-role-read
INSERT INTO "permission_statements" (
  "id", "created", "created_by", "updated", "updated_by", "deleted", "deleted_by",
  "organization_id", "policy_id", "effect", "verb", "resource_type", "resource_id", "condition"
)
SELECT
  'sysstmt:' || p."organization_id" || ':MemberAccess:allow:read:' || v.rt || ':none',
  (extract(epoch from now()) * 1000)::bigint, portalai_system_id(), NULL, NULL, NULL, NULL,
  p."organization_id", p."id", 'allow', 'read', v.rt, NULL, NULL
FROM "permission_policies" p
JOIN "organizations" o ON o."id" = p."organization_id" AND o."deleted" IS NULL
CROSS JOIN (VALUES ('group'), ('role')) AS v(rt)
-- principal-literal-ok: 'system' is the policy kind, not a principal
WHERE p."name" = 'MemberAccess' AND p."kind" = 'system' AND p."deleted" IS NULL
ON CONFLICT DO NOTHING;
