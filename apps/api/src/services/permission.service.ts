import {
  CALLER_CAPABILITY_ACTIONS,
  NAV_PAGE_IDS,
  OWNERSHIPLESS_RESOURCE_TYPES,
  RESOURCE_PERMISSION_TYPES,
  type OrgRole,
  type PolicyPrincipalType,
  type CapabilityMap,
  type PagePermissionMap,
  type ResourcePermissionMap,
  type ResourcePermissionType,
} from "@portalai/core/models";

import { DbService } from "./db.service.js";
import { db } from "../db/client.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { PermissionSet } from "./permission-set.js";

/**
 * The resolved caller context an authorization decision keys off — the
 * `(userId, organizationId, roles)` the metadata middleware attaches to
 * `req.application.metadata`. `roles` is the caller's full role set (#620); the
 * engine unions their policies.
 */
export interface PermissionContext {
  userId: string;
  organizationId: string;
  roles: OrgRole[];
}

/**
 * #1248: who a permission set is evaluated for. A `user` is a signed-in
 * caller; a `group` is evaluated with no person present (a pin that runs as a
 * group), so nothing in it is "the caller's".
 */
export type PermissionPrincipal =
  | { type: "user"; id: string }
  | { type: "group"; id: string };

/**
 * #1248: the context a {@link PermissionSet} evaluates with. Unlike the
 * request's {@link PermissionContext}, `userId` may be `null`: a group set has
 * no caller, so `created_by_caller` never matches and contributes no rows.
 * Only the set itself reads it, so the null is handled in one place.
 */
export interface PermissionSetContext {
  userId: string | null;
  organizationId: string;
  roles: OrgRole[];
  principal?: PermissionPrincipal;
}

/** #1248: the group a principal set was asked for is missing, deleted or in
 *  another org. Callers map it to their own refusal (a pin's unavailable
 *  state); it never falls back to anyone else's access. */
export class GroupNotFoundForPrincipalError extends Error {
  constructor(readonly groupId: string) {
    super(`Group ${groupId} not found for permission principal`);
    this.name = "GroupNotFoundForPrincipalError";
  }
}

/**
 * The actions the guard understands (dotted form; the engine normalizes each to
 * a canonical `(verb, resourceType)` — see `permission-set.ts`).
 * - `billing.manage` / `org.delete` — owner-only.
 * - `org.audit.read` / `member.role.assign` — owner + admin.
 * - `member.invite` / `member.remove` — owner + admin (seats, #584).
 * - `resource.read` / `resource.write` — object read/write; a `member` is
 *   `createdBy`-scoped (read also allowed on system-created rows).
 * - `resource.view` — page/section visibility (#630); the object is a
 *   `{ type: "page", id }` and the verb is `view` (normalized generically in
 *   `permission-set.ts`, no engine change).
 */
export type PermissionAction =
  | "billing.manage"
  | "org.delete"
  | "org.write"
  | "ai_model.write"
  | "ai_credential.manage"
  | "org.audit.read"
  | "member.role.assign"
  | "member.invite"
  | "member.remove"
  | "resource.read"
  | "resource.write"
  | "resource.delete"
  | "resource.share"
  | "resource.publish"
  | "resource.view";

/**
 * The object a `resource.*` action targets. `createdBy` drives the ownership
 * condition; `id` selects instance-level statements/grants.
 *
 * #731: a by-id object must say who created it. An ownership condition
 * (`created_by_caller` / `created_by_system`) only matches a known creator, so
 * a check that left it out failed closed for members while owners and admins
 * passed through `* *` (#729). `createdBy: null` is the explicit "creator
 * unknown" (a deleted row, an id from the request that isn't the parent's):
 * only an unconditional or instance grant can match it. An
 * ownerless type (`OWNERSHIPLESS_RESOURCE_TYPES`, e.g. `page`) has no creator.
 */
export type PermissionObject =
  | { type: string; id?: undefined; createdBy?: string }
  | {
      type: (typeof OWNERSHIPLESS_RESOURCE_TYPES)[number];
      id: string;
      createdBy?: undefined;
    }
  | { type: string; id: string; createdBy: string | null };

/**
 * The data-driven authorization engine (#598) — replaces #576's hardcoded role
 * switch. {@link loadSet} resolves the caller's effective {@link PermissionSet}
 * from the seeded policies (and #621 grants); {@link check} guards a mutation
 * through it. Pure AWS semantics + fail-closed live in `PermissionSet`.
 *
 * The list **visibility predicate** is `PermissionSet.visibilityPredicate`,
 * wired into list routes in #621.
 */
/**
 * How a type's create route authorizes (#708), so `resourcePermissions[type]
 * .create` runs the same check:
 *  - `class`: `{ type }`, an unconditional grant (owner/admin by default);
 *  - `owned`: `{ type, createdBy: ctx.userId }`, the caller's own;
 *  - `none`: no user create route (the system creates these).
 * Each row names its route; an integration matrix drives the real routes
 * (`create-capability.agreement.integration.test.ts`), so a row can't drift.
 */
type CreateRule = "class" | "owned" | "none";

const CREATE_RULES: Record<ResourcePermissionType, CreateRule> = {
  station: "owned", // POST /api/stations
  pin: "owned", // POST /api/portal-results
  curated_view: "class", // POST /api/curated-views (#599)
  portal: "owned", // POST /api/portals
  // POST /api/connector-entities (#829: also write on the connector).
  entity: "owned",
  // POST /api/connector-instances. The Sheets/Excel/file-upload connect flows
  // don't run this check yet (#710).
  connector_instance: "owned",
  connector_definition: "none",
  entity_group: "class", // POST /api/entity-groups
  tag: "class", // POST /api/entity-tags
  column_definition: "class", // POST /api/column-definitions
  job: "none",
  toolpack: "class", // POST /api/toolpacks
};

export class PermissionService {
  /**
   * Load the caller's effective {@link PermissionSet}. Gathers the statements of
   * every policy attached to the caller's role (mapped from `ctx.role` → the
   * seeded role of that name) plus any direct user attachments, org-scoped, in a
   * couple of indexed reads. No role/attachments ⇒ an empty set ⇒ fail-closed.
   * #621 attaches the result on the request to resolve once per request for the
   * list path; the guard below loads per call (one guard per mutation).
   */
  static async loadSet(
    ctx: PermissionContext,
    client: DbClient = db
  ): Promise<PermissionSet> {
    const repo = DbService.repository;
    const principals: {
      principalType: PolicyPrincipalType;
      principalId: string;
    }[] = [{ principalType: "user", principalId: ctx.userId }];
    // Gather a role principal per role the caller holds (#620) — the engine
    // unions their statements. One query resolves all names → role rows.
    const roleRows = await repo.roles.findByNames(
      ctx.organizationId,
      ctx.roles,
      client
    );
    for (const role of roleRows)
      principals.push({ principalType: "role", principalId: role.id });

    // #622: gather the caller's groups (one indexed read) and add a `group`
    // principal per membership — the engine unions their attached policies just
    // like a role's. `findByPrincipals` already iterates an arbitrary list.
    const groupIds = await repo.userGroups.findGroupIdsByUser(
      ctx.userId,
      ctx.organizationId,
      client
    );
    for (const groupId of groupIds)
      principals.push({ principalType: "group", principalId: groupId });

    const attachments = (
      await repo.policyAttachments.findByPrincipals(principals, client)
    ).filter((a) => a.organizationId === ctx.organizationId);
    const policyIds = [...new Set(attachments.map((a) => a.policyId))];
    const statements = await repo.permissionStatements.findByPolicyIds(
      ctx.organizationId,
      policyIds,
      client
    );
    // #621: union ad-hoc object grants for the same principals. Grants share the
    // resolver fields, so they slot in as more statements — deny→allow→implicit
    // order (and visibilityPredicate) need no change.
    const grants = await repo.permissionGrants.findByPrincipals(
      principals,
      ctx.organizationId,
      client
    );
    return new PermissionSet(ctx, [...statements, ...grants]);
  }

  /**
   * #1248: the {@link PermissionSet} of a principal. A `user` resolves their
   * effective roles and loads exactly as {@link loadSet}. A `group` loads only
   * the policies attached to the group and the grants made to it, never the
   * org member role, with no caller (`userId: null`), so ownership conditions
   * on the caller grant nothing. A group that is missing, deleted or in another
   * org throws {@link GroupNotFoundForPrincipalError}.
   */
  static async loadSetForPrincipal(
    principal: PermissionPrincipal,
    organizationId: string,
    client: DbClient = db
  ): Promise<PermissionSet> {
    const repo = DbService.repository;
    if (principal.type === "user") {
      const roles = (await repo.userRole.findEffectiveRoleNames(
        principal.id,
        organizationId,
        client
      )) as OrgRole[];
      return PermissionService.loadSet(
        { userId: principal.id, organizationId, roles },
        client
      );
    }
    const group = await repo.groups.findById(principal.id, client);
    if (!group || group.organizationId !== organizationId) {
      throw new GroupNotFoundForPrincipalError(principal.id);
    }
    const principals = [
      { principalType: "group" as const, principalId: principal.id },
    ];
    const attachments = (
      await repo.policyAttachments.findByPrincipals(principals, client)
    ).filter((a) => a.organizationId === organizationId);
    const policyIds = [...new Set(attachments.map((a) => a.policyId))];
    const statements = await repo.permissionStatements.findByPolicyIds(
      organizationId,
      policyIds,
      client
    );
    const grants = await repo.permissionGrants.findByPrincipals(
      principals,
      organizationId,
      client
    );
    return new PermissionSet(
      { userId: null, organizationId, roles: [], principal },
      [...statements, ...grants]
    );
  }

  /**
   * Guard a mutation — resolves the caller's set and delegates to
   * `PermissionSet.check`. Throws `ApiError(403, …)` on deny; returns on allow.
   * Async (it reads the caller's policies): **every call site must `await`**.
   */
  static async check(
    ctx: PermissionContext,
    action: PermissionAction,
    object?: PermissionObject
  ): Promise<void> {
    (await PermissionService.loadSet(ctx)).check(action, object);
  }

  /**
   * The caller's capability map (#620) — `can(a)` for each app-level gating
   * action, computed from one `loadSet`. The FE gates on this instead of role
   * names; object-level (`resource.*`) gates stay per-object (#621).
   */
  static async capabilities(
    ctx: PermissionContext,
    client: DbClient = db
  ): Promise<CapabilityMap> {
    return PermissionService.capabilityMap(
      await PermissionService.loadSet(ctx, client)
    );
  }

  /**
   * `can(a)` for every caller-capability action: each is a policy verb, so
   * the button and the server agree. (#1114 removed the one derived action,
   * `station.default.set`, and the mechanism with it.)
   */
  static capabilityMap(set: PermissionSet): CapabilityMap {
    return Object.fromEntries(
      CALLER_CAPABILITY_ACTIONS.map((action) => [action, set.can(action)])
    ) as CapabilityMap;
  }

  /** #708: may the caller create a `type`, by its create route's check
   *  (`CREATE_RULES`)? This is `set.can`, so conditions, instance scope and
   *  denies all count, unlike the any-grant `canPerformAny`. */
  static canCreate(
    ctx: PermissionContext,
    set: PermissionSet,
    type: ResourcePermissionType
  ): boolean {
    switch (CREATE_RULES[type]) {
      case "class":
        return set.can("resource.write", { type });
      case "owned":
        return set.can("resource.write", { type, createdBy: ctx.userId });
      case "none":
        return false;
    }
  }

  /**
   * The full FE permission surface (#630) — the app-action `capabilities` map,
   * the per-nav-page `view` map, and the class-level object `{read,write,delete}`
   * map — all from **one** `loadSet`. Returned by `GET /api/organization/current`.
   *
   * `pagePermissions` uses a class-level `view page:<id>` probe (pages have no
   * ownership). `resourcePermissions` uses `canPerformAny(verb, type)` — true
   * when the caller holds *any* matching allow (own, system, unconditional, or a
   * specific instance), false only when nothing grants it. This is the honest
   * "will a real list show anything for this type" signal, so a
   * `created_by_system`-only or instance-only grant isn't hidden.
   */
  static async permissionMaps(
    ctx: PermissionContext,
    client: DbClient = db
  ): Promise<{
    capabilities: CapabilityMap;
    pagePermissions: PagePermissionMap;
    resourcePermissions: ResourcePermissionMap;
  }> {
    const set = await PermissionService.loadSet(ctx, client);
    const capabilities = PermissionService.capabilityMap(set);
    const pagePermissions = Object.fromEntries(
      NAV_PAGE_IDS.map((id) => [
        id,
        set.can("resource.view", { type: "page", id }),
      ])
    ) as PagePermissionMap;
    const resourcePermissions = Object.fromEntries(
      RESOURCE_PERMISSION_TYPES.map((type) => [
        type,
        {
          read: set.canPerformAny("read", type),
          write: set.canPerformAny("write", type),
          delete: set.canPerformAny("delete", type),
          create: PermissionService.canCreate(ctx, set, type),
        },
      ])
    ) as ResourcePermissionMap;
    return { capabilities, pagePermissions, resourcePermissions };
  }
}
