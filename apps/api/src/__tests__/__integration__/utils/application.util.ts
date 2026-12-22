/**
 * Shared test utilities for integration tests.
 *
 * Provides factory functions for creating test data and
 * seed/teardown helpers for the user → organization → org-user
 * chain required by the getApplicationMetadata middleware.
 */

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { getTableName, sql } from "drizzle-orm";
import { UUIDv4Factory } from "@portalai/core/utils";
import {
  PermissionStatementModelFactory,
  PolicyAttachmentModelFactory,
  PolicyModelFactory,
  type PermissionResourceType,
  type PermissionVerb,
} from "@portalai/core/models";
import * as schema from "../../../db/schema/index.js";
import { DbService } from "../../../services/db.service.js";
import { db } from "../../../db/client.js";
import { ApplicationService } from "../../../services/application.service.js";
import { SeedService } from "../../../services/seed.service.js";

const {
  users,
  organizations,
  organizationUsers,
  connectorInstances,
  connectorDefinitions,
  connectorInstanceLayoutPlans,
  fileUploads,
  jobs,
  fieldMappings,
  connectorEntities,
  columnDefinitions,
  entityRecords,
  entityTagAssignments,
  favorites,
  entityTags,
  entityGroupMembers,
  entityGroups,
  stationToolpacks,
  organizationToolpacks,
  organizationAiModels,
  organizationAiCredentials,
  periodSetReferences,
  periodSetPeriods,
  periodSets,
  units,
  stationInstances,
  wideTableColumns,
  apiEndpointConfigs,
  portalResults,
  pinViewerSources,
  portalMessages,
  portals,
  stations,
  usage,
  toolUsageLedger,
  auditLog,
  invitations,
  invitationEmails,
  permissionStatements,
  policyAttachments,
  permissionGrants,
  permissionPolicies,
  roles,
  userRole,
  groups,
  userGroup,
  curatedViews,
  curatedViewFieldMappings,
  stationViews,
} = schema;

type Db = ReturnType<typeof drizzle>;

const idFactory = new UUIDv4Factory();

/** Generate a unique v4-style UUID. */
export const generateId = () => idFactory.generate();

const now = Date.now();

// ── Factory functions ────────────────────────────────────────────────

export function createUser(
  auth0Id: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    auth0Id,
    email: `user-${generateId()}@example.com`,
    name: "Test User",
    lastLogin: now,
    lastLoginSession: null,
    releaseNotesSeenVersion: null,
    picture: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

export function createOrganization(
  ownerUserId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    name: "Test Organization",
    timezone: "UTC",
    ownerUserId,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

export function createOrganizationUser(
  organizationId: string,
  userId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    userId,
    role: "member",
    lastLogin: now,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

// ── Seed / Teardown ──────────────────────────────────────────────────

export interface SeedResult {
  userId: string;
  organizationId: string;
  organizationUserId: string;
}

/**
 * #598: seed the RBAC system policies (owner/admin/member roles + policies)
 * for a test org so `PermissionService.check` resolves. Production seeds these
 * at provisioning / via the 0102 backfill; a test that builds an org by hand
 * must call this or every guard fails closed. Idempotent.
 */
export async function seedRbacForOrg(
  db: Db,
  organizationId: string
): Promise<void> {
  await new SeedService().seedRbacSystemPolicies(organizationId, db as never);
}

/**
 * Seed a user, organization, and org-user link so that the
 * `getApplicationMetadata` middleware can resolve the request context.
 *
 * @param db       Drizzle database client
 * @param auth0Id  Auth0 subject identifier for the test user
 * @returns IDs of the created records
 */
export async function seedUserAndOrg(
  db: Db,
  auth0Id: string
): Promise<SeedResult> {
  const user = createUser(auth0Id);
  await db.insert(users).values(user as never);

  const org = createOrganization(user.id);
  await db.insert(organizations).values(org as never);

  // The seeded user is the org's owner (org.ownerUserId === user.id), so the
  // membership carries the owner role (#576).
  const orgUser = createOrganizationUser(org.id, user.id, { role: "owner" });
  await db.insert(organizationUsers).values(orgUser as never);

  // #598: seed the RBAC system policies so PermissionService.check resolves
  // (mirrors production provisioning; without it every guard fails closed).
  await new SeedService().seedRbacSystemPolicies(org.id, db as never);

  return {
    userId: user.id,
    organizationId: org.id,
    organizationUserId: orgUser.id,
  };
}

export interface TenancyFixture {
  orgId: string;
  ownerId: string;
  memberId: string;
  otherOrgId: string;
  otherOwnerId: string;
}

/**
 * #685: the three identities every authorization test needs: an org owner,
 * a plain member of the same org (role `member`), and the owner of a second,
 * unrelated org. Both orgs get the RBAC system policies. Pair it with a mocked
 * `jwtCheck` whose `sub` the test flips between the three auth0 ids.
 */
export async function seedTenancyFixture(
  db: Db,
  subs: { owner: string; member: string; otherOwner: string }
): Promise<TenancyFixture> {
  const owner = await seedUserAndOrg(db, subs.owner);
  const member = createUser(subs.member);
  await db.insert(users).values(member as never);
  await db.insert(organizationUsers).values(
    createOrganizationUser(owner.organizationId, member.id, {
      role: "member",
    }) as never
  );
  const other = await seedUserAndOrg(db, subs.otherOwner);
  return {
    orgId: owner.organizationId,
    ownerId: owner.userId,
    memberId: member.id,
    otherOrgId: other.organizationId,
    otherOwnerId: other.userId,
  };
}

/**
 * #710: attach a custom policy directly to `userId` (a user-principal
 * attachment) with one class-level statement on `verb resourceType`.
 */
async function attachUserPolicy(
  db: Db,
  args: {
    organizationId: string;
    userId: string;
    effect: "allow" | "deny";
    verb: PermissionVerb;
    resourceType: PermissionResourceType;
  }
): Promise<void> {
  const policy = new PolicyModelFactory()
    .create("system")
    .update({
      organizationId: args.organizationId,
      name: `${args.effect} ${args.verb} ${args.resourceType} ${generateId()}`,
      kind: "custom",
      description: null,
    })
    .parse();
  await db.insert(permissionPolicies).values(policy as never);
  await db.insert(permissionStatements).values(
    new PermissionStatementModelFactory()
      .create("system")
      .update({
        organizationId: args.organizationId,
        policyId: policy.id,
        effect: args.effect,
        verb: args.verb,
        resourceType: args.resourceType,
        resourceId: null,
        condition: null,
      })
      .parse() as never
  );
  await db.insert(policyAttachments).values(
    new PolicyAttachmentModelFactory()
      .create("system")
      .update({
        organizationId: args.organizationId,
        policyId: policy.id,
        principalType: "user",
        principalId: args.userId,
      })
      .parse() as never
  );
}

/**
 * #710: deny `verb resourceType` to `userId` outright. A deny beats every
 * allow in the caller's union, so the caller loses the permission whatever
 * their role grants.
 */
export async function denyForUser(
  db: Db,
  args: {
    organizationId: string;
    userId: string;
    verb: PermissionVerb;
    resourceType: PermissionResourceType;
  }
): Promise<void> {
  await attachUserPolicy(db, { ...args, effect: "deny" });
}

/**
 * #710: allow `verb resourceType` to `userId` through a policy attached to
 * the user. Tombstoning the membership row directly leaves such an attachment
 * in place, so it outlives the membership (`SeatService.removeMember` drops it
 * since #640).
 */
export async function allowForUser(
  db: Db,
  args: {
    organizationId: string;
    userId: string;
    verb: PermissionVerb;
    resourceType: PermissionResourceType;
  }
): Promise<void> {
  await attachUserPolicy(db, { ...args, effect: "allow" });
}

/**
 * Tear down all user/organization data in FK-safe order.
 *
 * Deletes from child tables first to respect foreign key constraints.
 * Includes all tables that reference users or organizations.
 */
/** How long one delete may wait for a lock (#850). */
const TEARDOWN_LOCK_TIMEOUT_MS = 10_000;
/** The whole teardown's budget, well inside Jest's 60s hook timeout: waits
 *  that each stay under the lock timeout can't add up past it. */
const TEARDOWN_BUDGET_MS = 40_000;

/** Tables cleared before the audit log, children before parents. #599:
 *  curated-view tables are leaf-most (FK → curated_views, stations,
 *  connector_entities, field_mappings, organizations). */
const BEFORE_AUDIT = [
  // #1070: a tag assignment can point at a view, station, pin or connector,
  // so it goes before all of them.
  entityTagAssignments,
  // #1072: a favorite points at a view, station, pin or connector, and at a
  // user and org, so it goes before all of them.
  favorites,
  // #1248: a viewer's source choice points at a pin and a view.
  pinViewerSources,
  // #1389: a pin may point at a view or an entity.
  portalResults,
  stationViews,
  curatedViewFieldMappings,
  curatedViews,
  stationToolpacks,
  organizationToolpacks,
  organizationAiModels,
  // #1181: after the selections that reference it.
  organizationAiCredentials,
  // #1350: references hold a RESTRICT FK on their set; periods cascade.
  periodSetReferences,
  periodSetPeriods,
  periodSets,
  stationInstances,
  portalMessages,
  portals,
  stations,
  entityGroupMembers,
  entityGroups,
  entityTags,
  entityRecords,
  wideTableColumns,
  fieldMappings,
  apiEndpointConfigs,
  connectorEntities,
  columnDefinitions,
  // #1349: after the column definitions that name one.
  units,
  jobs,
  fileUploads,
  connectorInstanceLayoutPlans,
  connectorInstances,
  connectorDefinitions,
  usage,
  toolUsageLedger,
] as const;
/** Cleared after the audit log. #584: invitations FK organizations + users.
 *  #598/#622: the RBAC rows FK organizations, and user_group → groups → org,
 *  so memberships drain first. */
const AFTER_AUDIT = [
  // #1184: a send row FKs its invitation.
  invitationEmails,
  invitations,
  userGroup,
  groups,
  userRole,
  permissionGrants,
  permissionStatements,
  policyAttachments,
  permissionPolicies,
  roles,
  organizationUsers,
  organizations,
  users,
] as const;

/**
 * Clear every row the integration suites write, children before parents.
 *
 * Each delete autocommits, so teardown never holds a lock past its own
 * statement. A suite's `beforeEach` once sat past the 60s hook timeout here in
 * CI with nothing in the log saying why (#850); deleting 10,002 rows takes
 * ~36ms, so the time was a wait on a lock. So every delete runs under a
 * `lock_timeout`, the whole teardown under a budget, and a delete that waits
 * has its blockers read with `pg_blocking_pids()` from a separate connection
 * while it waits. A blocked teardown fails inside the hook budget, naming the
 * table it waited on and the session that held it.
 */
export async function teardownOrg(
  db: Db,
  opts: { lockTimeoutMs?: number; budgetMs?: number } = {}
): Promise<void> {
  const lockTimeoutMs = Math.max(
    1,
    Math.floor(opts.lockTimeoutMs ?? TEARDOWN_LOCK_TIMEOUT_MS)
  );
  const budgetMs = opts.budgetMs ?? TEARDOWN_BUDGET_MS;
  const started = Date.now();
  const [{ pid }] = (await db.execute(
    sql`SELECT pg_backend_pid() AS pid`
  )) as unknown as Array<{ pid: number }>;
  const previous = (
    (await db.execute(sql`SHOW lock_timeout`)) as unknown as Array<{
      lock_timeout: string;
    }>
  )[0]!.lock_timeout;
  await db.execute(
    sql`SELECT set_config('lock_timeout', ${String(lockTimeoutMs)}, false)`
  );

  const step = async (label: string, run: () => Promise<unknown>) => {
    if (Date.now() - started > budgetMs) {
      throw new Error(
        `teardownOrg passed its ${budgetMs}ms budget before clearing ${label} (#850)`
      );
    }
    // Read the blockers while the delete is still waiting: once it times
    // out, pg_blocking_pids has nothing left to report.
    let blockers: Promise<string> | undefined;
    const timer = setTimeout(
      () => {
        blockers = describeBlockers(pid);
      },
      Math.min(2_000, Math.ceil(lockTimeoutMs / 2))
    );
    try {
      await run();
    } catch (err) {
      if (!isLockTimeout(err)) throw err;
      const report = blockers
        ? await blockers
        : "  (the blocker wasn't caught while it held the lock)";
      throw new Error(
        `teardownOrg waited ${lockTimeoutMs}ms for a lock clearing ${label} (#850): ` +
          `${(err as Error).message}\nBlocked by:\n${report}`,
        { cause: err }
      );
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    for (const table of BEFORE_AUDIT) {
      await step(getTableName(table), () => db.delete(table));
    }
    // #575: audit_log's append-only trigger blocks a plain DELETE — purge it
    // with the flag set, scoped to this one short transaction.
    await step("audit_log", () =>
      db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL app.audit_retention_purge = 'on'`);
        await tx.delete(auditLog);
      })
    );
    for (const table of AFTER_AUDIT) {
      await step(getTableName(table), () => db.delete(table));
    }
  } finally {
    await db
      .execute(sql`SELECT set_config('lock_timeout', ${previous}, false)`)
      .catch(() => undefined);
  }
}

/** Postgres `lock_not_available`, however drizzle wraps it. */
function isLockTimeout(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "55P03" || e?.cause?.code === "55P03";
}

/**
 * The sessions blocking `pid` right now, from a separate short-lived
 * connection (the teardown's own is busy waiting). Capped, and never throws:
 * a diagnostic must not replace the error it explains.
 */
async function describeBlockers(pid: number): Promise<string> {
  const probe = postgres(process.env.DATABASE_URL!, {
    max: 1,
    connect_timeout: 5,
  });
  try {
    const rows = await probe`
      SELECT a.pid, a.state, a.application_name,
             extract(epoch FROM now() - a.xact_start)::int AS xact_seconds,
             left(a.query, 300) AS query
      FROM pg_stat_activity a
      WHERE a.pid = ANY(pg_blocking_pids(${pid}))
      LIMIT 5
    `;
    if (rows.length === 0) return "  (no session was blocking it when checked)";
    return rows
      .map(
        (r) =>
          `  pid ${r.pid} [${r.state}${r.application_name ? `, ${r.application_name}` : ""}] ` +
          `in a ${r.xact_seconds ?? "?"}s transaction; query: ${r.query}`
      )
      .join("\n");
  } catch (err) {
    return `  (couldn't read the blockers: ${(err as Error).message})`;
  } finally {
    await probe.end({ timeout: 1 }).catch(() => undefined);
  }
}

/**
 * Create the given user row, then provision their personal owner-org — the
 * test-setup convenience that the removed `ApplicationService.setupOrganization`
 * used to provide (#583). Built from the public provisioning core
 * (`users.create` + `provisionOrganizationFor`) rather than a resurrected
 * service method: `setupOrganization` had no non-test caller once the webhook
 * moved to `ensureProvisioned`, and its create-user+provision role belongs in a
 * test helper, not on the service. Preserves the caller-supplied `id` and
 * returns the same `{ user, organization, organizationUser }` shape callers
 * relied on. First-login idempotency/concurrency is covered directly by the
 * `ensureProvisioned` integration tests. Seeds the connector definitions
 * first, since provisioning needs the `sandbox` one (#848).
 */
export async function provisionTestOrg(
  owner: Record<string, unknown> & { id: string; auth0Id: string }
) {
  // #848: provisioning fails without the `sandbox` connector definition (a
  // global seed row that `teardownOrg` wipes), where it used to skip the
  // station silently. Idempotent, so a suite that already seeded is fine.
  await new SeedService().seedConnectorDefinitions(db);
  const user = await DbService.repository.users.create(owner as never);
  const provisioned = await ApplicationService.provisionOrganizationFor(
    user.id
  );
  return { user, ...provisioned };
}

/**
 * #599: attach a default (unrestricted) curated view to a station — the cutover
 * replacement for a `station_instances` link on the read path. Creates a
 * `curated_views` row (no projection rows = all columns, null whereClause) and a
 * `station_views` attachment; when `grantToUserId` is set, also seeds the read
 * grant a session needs (`read curated_view:<id>`, which conveys the view's
 * projection, #829). Returns the view id.
 */
export async function attachCuratedView(
  db: Db,
  args: {
    stationId: string;
    organizationId: string;
    connectorEntityId: string;
    key: string;
    label: string;
    createdBy: string;
    grantToUserId?: string;
    filter?: import("@portalai/core/contracts").FilterGroup | null;
  }
): Promise<string> {
  const now = Date.now();
  const base = {
    created: now,
    createdBy: args.createdBy,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
  const viewId = generateId();
  await db.insert(curatedViews).values({
    ...base,
    id: viewId,
    organizationId: args.organizationId,
    connectorEntityId: args.connectorEntityId,
    key: args.key,
    label: args.label,
    description: null,
    filter: args.filter ?? null,
  } as never);
  await db.insert(stationViews).values({
    ...base,
    id: generateId(),
    organizationId: args.organizationId,
    stationId: args.stationId,
    curatedViewId: viewId,
  } as never);
  if (args.grantToUserId) {
    await db.insert(permissionGrants).values([
      {
        ...base,
        id: generateId(),
        organizationId: args.organizationId,
        principalType: "user",
        principalId: args.grantToUserId,
        effect: "allow",
        verb: "read",
        resourceType: "curated_view",
        resourceId: viewId,
        condition: null,
        conditionParam: null,
      },
    ] as never);
  }
  return viewId;
}
