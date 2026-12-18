import { z } from "zod";

import { descriptionField, nameField } from "./text-limits.contract.js";
import {
  PermissionEffectSchema,
  PermissionVerbSchema,
  PermissionResourceTypeSchema,
  PermissionConditionSchema,
  RbacKindSchema,
} from "../models/permission.model.js";

/**
 * Wire contracts for RBAC custom authoring (#622) — the org-defined policy /
 * role / group layer over the #598 system RBAC. This file grows across the
 * feature's slices: the **policy** shapes land first (slice 3), roles (slice 4)
 * and groups + membership (slice 5) follow. Every authored `allow` statement is
 * boundary-checked server-side (`assertStatementsWithinBoundary`); the editor
 * imposes no restriction on what a policy may govern (OQ1/OQ2).
 */

// ── Policy ────────────────────────────────────────────────────────────

/** One statement row an author writes — the full vocabulary (wildcards,
 *  instance `resourceId`, ownership `condition`), no restriction. */
export const PolicyStatementInputSchema = z.object({
  effect: PermissionEffectSchema,
  verb: PermissionVerbSchema,
  resourceType: PermissionResourceTypeSchema,
  /** null = class-level (`type:*`); set = a specific instance (picked, not typed). */
  resourceId: z.string().nullable(),
  condition: PermissionConditionSchema.nullable(),
});
export type PolicyStatementInput = z.infer<typeof PolicyStatementInputSchema>;

/** `POST /api/policies` / `PUT /api/policies/:id` — a custom policy + its
 *  statements (≥1). Re-authoring replaces the statement set. */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const PolicyUpsertRequestSchema = z
  .object({
    name: nameField(),
    description: descriptionField().nullable().optional(),
    statements: z.array(PolicyStatementInputSchema).min(1),
  })
  .strict();
export type PolicyUpsertRequest = z.infer<typeof PolicyUpsertRequestSchema>;

/** A policy as the UI reads it — its statements inlined. `kind` is `system`
 *  (read-only) or `custom`. */
export const PolicyViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: RbacKindSchema,
  description: z.string().nullable(),
  statements: z.array(PolicyStatementInputSchema),
  /** #641: the portal whose agent session created it, or null. Provenance
   *  only; see `isSessionGenerated`. */
  sourcePortalId: z.string().nullable(),
});
export type PolicyView = z.infer<typeof PolicyViewSchema>;

export const PolicyResponseSchema = z.object({ policy: PolicyViewSchema });
export type PolicyResponse = z.infer<typeof PolicyResponseSchema>;

export const PolicyListResponseSchema = z.object({
  policies: z.array(PolicyViewSchema),
});
export type PolicyListResponse = z.infer<typeof PolicyListResponseSchema>;

// ── Role (a named policy bundle, #622 slice 4) ────────────────────────

/** `POST /api/roles` / `PUT /api/roles/:id` — a custom role bundling policies
 *  (the set of attached policy ids). Assignment to members reuses #620. */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const RoleUpsertRequestSchema = z
  .object({
    name: nameField(),
    policyIds: z.array(z.string()),
  })
  .strict();
export type RoleUpsertRequest = z.infer<typeof RoleUpsertRequestSchema>;

/** A role as the UI reads it — its attached policy ids. `kind` is `system`
 *  (read-only) or `custom`. */
export const RoleViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** Stable assignment key (#622) — decoupled from `name`. */
  slug: z.string(),
  kind: RbacKindSchema,
  policyIds: z.array(z.string()),
  /** #641: the portal whose agent session created it, or null. Provenance
   *  only; see `isSessionGenerated`. */
  sourcePortalId: z.string().nullable(),
});
export type RoleView = z.infer<typeof RoleViewSchema>;

export const RoleResponseSchema = z.object({ role: RoleViewSchema });
export type RoleResponse = z.infer<typeof RoleResponseSchema>;

export const RoleListResponseSchema = z.object({
  roles: z.array(RoleViewSchema),
});
export type RoleListResponse = z.infer<typeof RoleListResponseSchema>;

// ── Group (a member set + a policy bundle, #622 slice 5) ──────────────

/** `POST /api/groups` / `PUT /api/groups/:id` — a group's metadata + the
 *  policies it bundles (a member inherits them). Membership is set separately. */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const GroupUpsertRequestSchema = z
  .object({
    name: nameField(),
    description: descriptionField().nullable().optional(),
    policyIds: z.array(z.string()),
  })
  .strict();
export type GroupUpsertRequest = z.infer<typeof GroupUpsertRequestSchema>;

/** A group as the UI reads it — its attached policies + a live member count. */
export const GroupViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  policyIds: z.array(z.string()),
  memberCount: z.number().int().nonnegative(),
  /** #641: the portal whose agent session created it, or null. Provenance
   *  only; see `isSessionGenerated`. */
  sourcePortalId: z.string().nullable(),
});
export type GroupView = z.infer<typeof GroupViewSchema>;

export const GroupResponseSchema = z.object({ group: GroupViewSchema });
export type GroupResponse = z.infer<typeof GroupResponseSchema>;

export const GroupListResponseSchema = z.object({
  groups: z.array(GroupViewSchema),
});
export type GroupListResponse = z.infer<typeof GroupListResponseSchema>;

/** #1248: `GET /api/groups/mine` — the groups the caller belongs to in the
 *  org, matched by name: the groups they may publish a pin as. */
export const MyGroupsRequestQuerySchema = z.object({
  q: z.string().max(120).default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});
export type MyGroupsRequestQuery = z.infer<typeof MyGroupsRequestQuerySchema>;

export const MyGroupsResponseSchema = z.object({
  groups: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type MyGroupsResponse = z.infer<typeof MyGroupsResponseSchema>;

/** `PUT /api/groups/:id/members` — set the group's membership (group-centric). */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const GroupMembersSetRequestSchema = z
  .object({
    userIds: z.array(z.string()),
  })
  .strict();
export type GroupMembersSetRequest = z.infer<
  typeof GroupMembersSetRequestSchema
>;

/** `GET /api/groups/:id/members` — the group's active member user ids (#637).
 *  Fetched only when the editor opens one group (not shipped on `GroupView`), so
 *  the group list stays flat at hundreds-of-users scale. */
export const GroupMembersResponseSchema = z.object({
  userIds: z.array(z.string()),
});
export type GroupMembersResponse = z.infer<typeof GroupMembersResponseSchema>;

/** `PUT /api/organization/members/:userId/groups` — set a member's groups
 *  (member-centric, the Members-tab path). */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const MemberGroupsSetRequestSchema = z
  .object({
    groupIds: z.array(z.string()),
  })
  .strict();
export type MemberGroupsSetRequest = z.infer<
  typeof MemberGroupsSetRequestSchema
>;

// ── Instance-object picker (#622 slice 5) ─────────────────────────────

/** `GET /api/rbac/objects?resourceType&search` — the searchable objects a
 *  policy author may pick as an instance-statement target. `{ id, label }`
 *  only, visibility-scoped to what the caller can see. */
export const RbacObjectSchema = z.object({
  id: z.string(),
  label: z.string(),
});
export type RbacObject = z.infer<typeof RbacObjectSchema>;

export const RbacObjectSearchResponseSchema = z.object({
  objects: z.array(RbacObjectSchema),
});
export type RbacObjectSearchResponse = z.infer<
  typeof RbacObjectSearchResponseSchema
>;
