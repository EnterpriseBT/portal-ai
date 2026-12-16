import {
  OrganizationModelFactory,
  OrganizationUserModelFactory,
  UserRoleModelFactory,
  ConnectorInstanceModelFactory,
  StationModelFactory,
  StationInstanceModelFactory,
  UserModelFactory,
  type OrgRole,
} from "@portalai/core/models";
import { eq, and, isNull, desc, sql, type SQL } from "drizzle-orm";
import { organizationUsers } from "../db/schema/organization-users.table.js";
import { organizations } from "../db/schema/organizations.table.js";
import { users } from "../db/schema/users.table.js";
import { db } from "../db/client.js";
import type {
  DbClient,
  DbTransaction,
} from "../db/repositories/base.repository.js";
import type {
  UserSelect,
  OrganizationSelect,
  OrganizationUserSelect,
} from "../db/schema/zod.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { PROVISIONED_STATIONS } from "../constants/provisioned-stations.constants.js";
import {
  DEMO_STATION_DESCRIPTION,
  DEMO_STATION_NAME,
} from "../demo/dataset-manifest.js";
import { DbService } from "./db.service.js";
import { OrganizationDeleteService } from "./organization-delete.service.js";
import { SeedService } from "./seed.service.js";
import { AuditService } from "./audit.service.js";
import { SeatService, type SeatAuditContext } from "./seat.service.js";
import { SignupAlertService } from "./signup-alert.service.js";
import { SyncLockService } from "./sync-lock.service.js";
import type { ProvisioningFallback } from "../config/sso.config.js";
import { SystemUtilities } from "../utils/system.util.js";
import { createLogger } from "../utils/logger.util.js";
import { withTimeout } from "../utils/timeout.util.js";

const logger = createLogger({ module: "application" });

/** #916: bound on the deny-path invite re-check's profile fetch, which runs
 *  under the provisioning lock (whose waiters give up at 10s). */
const INVITE_RECHECK_TIMEOUT_MS = 5_000;

/**
 * #916: after a re-check that fetched the profile and still couldn't accept
 * (an unverified email, a mismatched one, or a failed fetch), skip the fetch
 * for this long. Otherwise every request of such a user (a page load fires
 * several) would call /userinfo in turn under the provisioning lock, and hit
 * Auth0's per-user rate limit. Per instance, which is enough: it only bounds
 * a retry loop, and a backed-off request is still denied (the safe side).
 */
const INVITE_RECHECK_BACKOFF_MS = 60_000;
const inviteRecheckBackoff = new Map<string, number>();

function inviteRecheckBackedOff(userId: string, now: number): boolean {
  const until = inviteRecheckBackoff.get(userId);
  return until !== undefined && until > now;
}

function backOffInviteRecheck(userId: string, now: number): void {
  for (const [id, until] of inviteRecheckBackoff) {
    if (until <= now) inviteRecheckBackoff.delete(id);
  }
  inviteRecheckBackoff.set(userId, now + INVITE_RECHECK_BACKOFF_MS);
}

export class ApplicationService {
  static async getCurrentOrganization(userId: string) {
    const [row] = await db
      .select({
        organizationUser: organizationUsers,
        organization: organizations,
      })
      .from(organizationUsers)
      // Inner join on a live org: a membership left live under a tombstoned
      // org (an operator delete before #1088) must not win the pick, or the
      // user resolves to no org while their other orgs are fine.
      .innerJoin(
        organizations,
        eq(organizationUsers.organizationId, organizations.id)
      )
      .where(
        and(
          eq(organizationUsers.userId, userId),
          isNull(organizationUsers.deleted),
          isNull(organizations.deleted)
        )
      )
      // NULLS LAST: Postgres sorts NULLS FIRST under DESC, so a membership
      // with a null lastLogin would otherwise hijack the current-org pick
      // ahead of a real, stamped one. A null/never-entered membership must
      // never win. (#200)
      .orderBy(sql`${organizationUsers.lastLogin} DESC NULLS LAST`)
      .limit(1);

    return row ?? null;
  }

  /**
   * The authenticated user's live memberships, each flagged `isCurrent` if it
   * is the org `getCurrentOrganization` resolves. Both the membership and the
   * organization must be live. Ordered created-desc for a stable UI. (#201)
   */
  static async listUserMemberships(userId: string) {
    const rows = await db
      .select({ organization: organizations })
      .from(organizationUsers)
      .innerJoin(
        organizations,
        eq(organizationUsers.organizationId, organizations.id)
      )
      .where(
        and(
          eq(organizationUsers.userId, userId),
          isNull(organizationUsers.deleted),
          isNull(organizations.deleted)
        )
      )
      .orderBy(desc(organizations.created));

    // Flag against the exact row getCurrentOrganization would pick — single
    // source of truth, so the checkmark never disagrees with the served org.
    const current = await ApplicationService.getCurrentOrganization(userId);
    const currentId = current?.organization.id;

    return rows.map((r) => ({
      organization: r.organization,
      isCurrent: r.organization.id === currentId,
    }));
  }

  /**
   * Make `organizationId` the user's current org by bumping the membership's
   * `last_login` to now (the same mechanism as `portalai member switch`).
   * The requester must hold a LIVE membership in the target org — otherwise a
   * typed 403 (`MEMBERSHIP_NOT_FOUND`), the multi-tenancy authz gate. The
   * atomic `updateWhere` (soft-delete-filtered) both gates and bumps: an empty
   * result means no live membership. (#201)
   */
  static async switchOrganization(userId: string, organizationId: string) {
    const updated = await DbService.repository.organizationUsers.updateWhere(
      and(
        eq(organizationUsers.userId, userId),
        eq(organizationUsers.organizationId, organizationId)
      ) as SQL,
      { lastLogin: Date.now() }
    );

    if (updated.length === 0) {
      throw new ApiError(
        403,
        ApiCode.MEMBERSHIP_NOT_FOUND,
        `User is not a member of organization ${organizationId}`
      );
    }

    const organization =
      await DbService.repository.organizations.findById(organizationId);
    if (!organization) {
      throw new ApiError(
        404,
        ApiCode.ORGANIZATION_NOT_FOUND,
        `Organization ${organizationId} not found`
      );
    }

    return { organization, role: updated[0].role };
  }

  /**
   * Accept every pending invitation for a profile's VERIFIED email and join
   * the invited org(s) (#584). Shared by the first-login branch and the
   * deny-path re-check (#916). Null when the email is unverified or nothing
   * was pending.
   */
  private static async joinPendingInvites(
    user: UserSelect,
    profile: { email: string | null; emailVerified: boolean },
    auditCtx: SeatAuditContext | undefined
  ): Promise<{
    user: UserSelect;
    organization: OrganizationSelect;
    organizationUser: OrganizationUserSelect;
    created: boolean;
  } | null> {
    if (!profile.emailVerified || !profile.email) return null;
    const joined = await SeatService.acceptPendingForEmail(
      user,
      profile.email,
      auditCtx ?? { sourceIp: null, userAgent: null }
    );
    if (!joined) return null;
    return {
      user,
      organization: joined.organization,
      organizationUser: joined.organizationUser,
      created: true,
    };
  }

  /** Whether any live pending invitation targets this stored email (#916). A
   *  DB-only pre-check, so the deny path fetches the profile only when there
   *  is something to accept. */
  private static async hasPendingInviteFor(
    email: string | null
  ): Promise<boolean> {
    if (!email) return false;
    const pendings =
      await DbService.repository.invitations.findPendingActiveByEmail(
        email.trim().toLowerCase(),
        SystemUtilities.utc.now().getTime()
      );
    return pendings.length > 0;
  }

  /**
   * First-login provisioning — the single idempotent, concurrency-safe path,
   * run from `getApplicationMetadata` on the request path (the Auth0 webhook
   * that also called it was removed in #577). Find-or-create the user, then, under an advisory
   * lock keyed by the Auth0 sub, provision a personal owner-org **iff** the
   * user has no live membership. (#583)
   *
   * The unique index on `users.auth0_id` is the hard backstop against duplicate
   * users; the lock is what lets the loser of a first-login race observe the
   * winner's committed org and no-op instead of provisioning a second one.
   *
   * `resolveProfile` is lazy — invoked only when a user row must be created,
   * or (#916) when an existing user is about to be denied and the DB holds a
   * pending invite for their stored email — so the request-path caller pays the Auth0 profile fetch
   * only on a genuine first login or a refusal, never on every request.
   *
   * This is the first-login *wrapper* (with a no-membership gate), NOT the
   * reusable provisioning core. A future in-UI "create another org" feature
   * calls `provisionOrganizationFor` directly, past this gate — keep the gate
   * here, out of the core.
   */
  static async ensureProvisioned(
    auth0Sub: string,
    resolveProfile: () => Promise<{
      email: string | null;
      name: string | null;
      picture: string | null;
      emailVerified: boolean;
    }>,
    auditCtx?: { sourceIp: string | null; userAgent: string | null },
    fallback: ProvisioningFallback = "personal_org"
  ): Promise<{
    user: UserSelect;
    organization: OrganizationSelect;
    organizationUser: OrganizationUserSelect;
    created: boolean;
  }> {
    return SyncLockService.withProvisioningLock(auth0Sub, async () => {
      // ── User (find-or-create) ──────────────────────────────────────
      let userRow = await DbService.repository.users.findByAuth0Id(auth0Sub);
      let profile: Awaited<ReturnType<typeof resolveProfile>> | null = null;
      if (!userRow) {
        profile = await resolveProfile();
        const model = new UserModelFactory()
          .create(SystemUtilities.id.system)
          .update({
            auth0Id: auth0Sub,
            email: profile.email,
            name: profile.name,
            picture: profile.picture,
            lastLogin: SystemUtilities.utc.now().getTime(),
          });
        const res = await DbService.repository.users.findOrCreateByAuth0Id(
          model.parse()
        );
        userRow = res.user;
      }
      const user = userRow;

      // ── Invited user? (#584) ───────────────────────────────────────
      // Only on a just-created user with a VERIFIED email: accept any pending
      // invitations for that email and join the invited org(s) instead of
      // provisioning a personal org ("invited user joins the invited org
      // only"). Existing-user-no-membership falls through to personal-org
      // provisioning unchanged (they accept via the token endpoint).
      if (profile) {
        const joined = await ApplicationService.joinPendingInvites(
          user,
          profile,
          auditCtx
        );
        if (joined) return joined;
      }

      // ── Org (provision iff no live membership) ─────────────────────
      const current = await ApplicationService.getCurrentOrganization(user.id);
      if (current) {
        return {
          user,
          organization: current.organization,
          organizationUser: current.organizationUser,
          created: false,
        };
      }

      // ── Fallback split by deploy mode (#577) ───────────────────────
      // No membership and no matched invitation: what happens next depends on
      // the mode the caller resolved.
      if (fallback === "deny") {
        // #916: a denied first login still created the user row, so on any
        // later login the invite branch above never ran. Re-check here, before
        // refusing, so a user invited after a denied attempt gets in without
        // the emailed link.
        //
        // The profile fetch is gated on a pending invite for the stored
        // email, so an uninvited refusal makes no network call: a refused
        // user's parallel requests queue on this lock, and Auth0 rate-limits
        // /userinfo per user. The fetch is bounded, and a failure denies
        // anyway (the safe side; the next request re-checks), with a warning
        // so an outage doesn't read as "not invited".
        const now = SystemUtilities.utc.now().getTime();
        if (
          !profile &&
          !inviteRecheckBackedOff(user.id, now) &&
          (await ApplicationService.hasPendingInviteFor(user.email))
        ) {
          const recheck = await withTimeout(
            resolveProfile(),
            INVITE_RECHECK_TIMEOUT_MS,
            "SSO invite re-check profile fetch"
          ).catch((err: unknown) => {
            logger.warn(
              {
                userId: user.id,
                error: err,
              },
              "SSO invite re-check: profile fetch failed; denying"
            );
            return null;
          });
          if (recheck) {
            const joined = await ApplicationService.joinPendingInvites(
              user,
              recheck,
              auditCtx
            );
            if (joined) return joined;
          }
          backOffInviteRecheck(user.id, now);
        }
        // SaaS login through an invite-gated enterprise connection with no
        // invite: reject rather than provisioning a personal org.
        logger.info(
          { userId: user.id },
          "SSO provisioning denied: not invited"
        );
        throw new ApiError(
          403,
          ApiCode.SSO_PROVISIONING_NOT_INVITED,
          "This account is not a member of any organization and was not invited"
        );
      }
      if (fallback === "join_single_org") {
        // Self-hosted: join the one org tree as a member. The first user (no
        // org exists yet) falls through to provisioning below and becomes owner.
        const singleton = await ApplicationService.getSingletonOrganization();
        if (singleton) {
          const now = SystemUtilities.utc.now().getTime();
          const orgUser = await SeatService.attachMembership(
            user.id,
            singleton.id,
            "member",
            now
          );
          void AuditService.record({
            organizationId: singleton.id,
            userId: user.id,
            action: "auth.login",
            sourceIp: auditCtx?.sourceIp ?? null,
            userAgent: auditCtx?.userAgent ?? null,
            metadata: { firstLogin: true },
          });
          return {
            user,
            organization: singleton,
            organizationUser: orgUser,
            created: true,
          };
        }
      }

      const provisioned = await DbService.transaction((tx) =>
        ApplicationService.provisionOrganizationInTx(user.id, tx)
      );

      // ── Audit (only on a fresh provision; post-commit, fail-open) ──
      // Lifted from the webhook so both entry points audit identically.
      void AuditService.record({
        organizationId: provisioned.organization.id,
        userId: user.id,
        action: "org.create",
        targetType: "organization",
        targetId: provisioned.organization.id,
        sourceIp: auditCtx?.sourceIp ?? null,
        userAgent: auditCtx?.userAgent ?? null,
      });
      void AuditService.record({
        organizationId: provisioned.organization.id,
        userId: user.id,
        action: "auth.login",
        sourceIp: auditCtx?.sourceIp ?? null,
        userAgent: auditCtx?.userAgent ?? null,
        metadata: { firstLogin: true },
      });

      // ── Sign-up alert (#1230; post-commit, never awaited) ──────────
      // Only a sign-up: this call created the user row (`profile` is set
      // only then; the deny branch above never reaches here). An existing
      // user re-provisioned after losing their last org is not a new lead.
      // Invitees, single-org joins and operator-created orgs return before
      // here. notify never throws; the catch is belt and braces.
      if (profile) {
        void SignupAlertService.notify({
          user,
          organization: provisioned.organization,
        }).catch(() => undefined);
      }

      return {
        user,
        organization: provisioned.organization,
        organizationUser: provisioned.organizationUser,
        created: true,
      };
    });
  }

  /**
   * The single org tree of a self-hosted install (#577). Returns the earliest
   * non-deleted organization, or null when none exists yet (the first user is
   * about to provision it and become its owner).
   */
  static async getSingletonOrganization(): Promise<OrganizationSelect | null> {
    const rows = await db
      .select()
      .from(organizations)
      .where(isNull(organizations.deleted))
      .orderBy(organizations.created)
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * Re-homed per-login side-effects (#577). The Auth0 webhook used to refresh
   * the profile and emit an `auth.login` audit row on every login; with the
   * webhook removed, the request path does it — deduped by a login-session
   * marker (auth_time → sid → iat) so neither a token refresh mid-session nor
   * the burst of parallel API calls a single login fires (dashboard load)
   * emits more than one row.
   *
   * The dedup is an **atomic conditional UPDATE**, not a read-then-write: the
   * one request that flips `last_login_session` to this marker wins and emits
   * the login; concurrent siblings match 0 rows and return. Only the winner
   * fetches the profile, so a login costs at most one `userinfo` call. Best-
   * effort — a failure logs and returns, never breaking the request. Callers
   * fire-and-forget (`void`).
   */
  static async recordLoginIfNewSession(
    user: UserSelect,
    organizationId: string,
    organizationUser: OrganizationUserSelect,
    sessionMarker: string | null,
    resolveProfile: () => Promise<{
      email: string | null;
      name: string | null;
      picture: string | null;
      emailVerified: boolean;
    }>,
    auditCtx: { sourceIp: string | null; userAgent: string | null }
  ): Promise<void> {
    // Cheap early-out for the common case (same session as last seen). The
    // atomic update below is the real guard — `user` here can be stale.
    if (!sessionMarker || sessionMarker === user.lastLoginSession) return;
    try {
      const now = SystemUtilities.utc.now().getTime();
      // Claim the new session atomically. `IS DISTINCT FROM` (not `<>`) so a
      // NULL prior value counts as a change (the first login after deploy).
      const won = await DbService.repository.users.updateWhere(
        and(
          eq(users.id, user.id),
          sql`${users.lastLoginSession} IS DISTINCT FROM ${sessionMarker}`
        ) as SQL,
        { lastLogin: now, lastLoginSession: sessionMarker }
      );
      if (won.length === 0) return; // a concurrent request already recorded it

      // Winner only: refresh the profile + emit exactly one auth.login.
      const profile = await resolveProfile().catch(() => null);
      if (profile) {
        await DbService.repository.users.update(user.id, {
          email: profile.email,
          name: profile.name,
          picture: profile.picture,
        });
      }
      await DbService.repository.organizationUsers.update(organizationUser.id, {
        lastLogin: now,
      });
      void AuditService.record({
        organizationId,
        userId: user.id,
        action: "auth.login",
        sourceIp: auditCtx.sourceIp,
        userAgent: auditCtx.userAgent,
      });
    } catch (error) {
      logger.warn(
        {
          userId: user.id,
          error,
        },
        "recordLoginIfNewSession failed (non-fatal)"
      );
    }
  }

  /** Provision a full organization for an EXISTING user (#190 — the
   *  portalai CLI's `org create` / `seed org` path). Same transaction body
   *  the webhook uses: org + owner membership + system column definitions +
   *  the Sandbox instance + the provisioned stations (#848) and their packs. */
  static async provisionOrganizationFor(
    userId: string,
    opts: { name?: string } = {}
  ) {
    return DbService.transaction(async (tx) =>
      ApplicationService.provisionOrganizationInTx(userId, tx, opts)
    );
  }

  /** CLI seam (#190): resolve an existing user by email, then provision. */

  static async createOrganizationForEmail(email: string, name: string) {
    const user = await DbService.repository.users.findByEmail(email);
    if (!user) {
      throw new Error(`User ${email} not found — users originate in Auth0`);
    }
    return ApplicationService.provisionOrganizationFor(user.id, { name });
  }

  /**
   * `db:demo:create` seam (#1035): a brand-new demo org in one transaction —
   * the normal provisioning (org, owner, workspace with Administrate and
   * Playground), the `is_demo` marker, the tier, and a dedicated "Demo"
   * station the dataset then seeds onto. An unknown owner throws before the
   * transaction opens; an unknown tier rolls everything back.
   */
  static async createDemoOrganization(opts: {
    ownerEmail: string;
    name: string;
    tier: string;
  }): Promise<{ organizationId: string; stationId: string }> {
    const user = await DbService.repository.users.findByEmail(opts.ownerEmail);
    if (!user) {
      throw new Error(
        `User ${opts.ownerEmail} not found — users originate in Auth0`
      );
    }
    return DbService.transaction(async (tx) => {
      const { organization, organizationUser } =
        await ApplicationService.provisionOrganizationInTx(user.id, tx, {
          name: opts.name,
        });
      // The owner's current org is the membership with the newest
      // last_login. A demo must not take that over from their real org, so
      // its membership sorts last, as `seed org`'s do; the owner switches to
      // it deliberately (code review, #1035).
      await DbService.repository.organizationUsers.update(
        organizationUser.id,
        { lastLogin: 0 },
        tx
      );
      await DbService.repository.organizations.update(
        organization.id,
        { isDemo: true },
        tx
      );
      await ApplicationService.assignOrgTier(organization.id, opts.tier, tx);
      const station = await DbService.repository.stations.create(
        new StationModelFactory()
          .create(SystemUtilities.id.system)
          .update({
            organizationId: organization.id,
            name: DEMO_STATION_NAME,
            description: DEMO_STATION_DESCRIPTION,
          })
          .parse(),
        tx
      );
      return { organizationId: organization.id, stationId: station.id };
    });
  }

  /**
   * Undo a `createDemoOrganization` whose dataset load failed (#1035): the
   * full organization deletion (#197), which removes whatever the load wrote
   * and tombstones the org and its memberships. It is the platform's own
   * compensating write for an org the same run provisioned, so it carries the
   * system principal; the operator is on the CLI's audit line.
   */
  static async discardDemoOrganization(organizationId: string): Promise<void> {
    await OrganizationDeleteService.deleteOrganization(
      organizationId,
      SystemUtilities.id.system
    );
  }

  /**
   * `db:org:delete` seam (#1088): the full organization deletion (#197) for
   * any live org, as `actor` — what `portalai org delete` runs. Hard-deletes
   * the org's content and tombstones the org row and its memberships, so no
   * member keeps it as their current org. A missing or already-deleted org is
   * a 404; an active job refuses it with 409 ENTITY_LOCKED_BY_JOB.
   */
  static async deleteOrganization(
    organizationId: string,
    actor: string
  ): Promise<void> {
    const org =
      await DbService.repository.organizations.findById(organizationId);
    if (!org) {
      throw new ApiError(
        404,
        ApiCode.ORGANIZATION_NOT_FOUND,
        `Organization ${organizationId} not found`
      );
    }
    await OrganizationDeleteService.deleteOrganization(organizationId, actor);
  }

  /**
   * `db:demo:delete` seam (#1035): the full organization deletion (#197) for
   * an org `demo create` marked, as `actor`. Hard-deletes the org's content
   * (records, wide tables, connectors, stations, packs…) and tombstones the
   * org row and its memberships, so no owner keeps a deleted org as their
   * current one. Usage and ledger rows stay, as for every org deletion. An
   * active job refuses it with 409 ENTITY_LOCKED_BY_JOB; queued jobs are
   * cancelled.
   */
  static async deleteDemoOrganization(
    organizationId: string,
    actor: string
  ): Promise<void> {
    const org =
      await DbService.repository.organizations.findById(organizationId);
    if (!org) {
      throw new ApiError(
        404,
        ApiCode.DEMO_ORGANIZATION_NOT_FOUND,
        `Organization ${organizationId} not found`
      );
    }
    if (!org.isDemo) {
      throw new ApiError(
        409,
        ApiCode.DEMO_ORGANIZATION_NOT_DEMO,
        `Organization ${organizationId} is not a demo org — demo delete only removes orgs made by demo create`
      );
    }
    await OrganizationDeleteService.deleteOrganization(organizationId, actor);
  }

  /** CLI seam (#190): idempotent-by-name org fixture with a synthetic owner
   *  (auth0Id "seed|<id>"), optionally adding a real user as a member so the
   *  org is enterable from the app. */
  static async seedOrganization(opts: {
    name: string;
    /** Make this **existing** real user the org owner (so the org is enterable
     *  as an owner). When omitted, a synthetic placeholder owner is created
     *  (the pre-#620 behavior). */
    ownerEmail?: string;
    /** Add this existing real user as an `admin` (#620 multi-role e2e). */
    adminEmail?: string;
    /** Add this existing real user as a `member`. */
    memberEmail?: string;
    /** Assign this tier slug to the org (idempotent — applied whether the org
     *  is freshly seeded or already exists). Validated against live tiers; a
     *  seeded org has no Stripe subscription, so no desync guard is needed. */
    tier?: string;
  }) {
    const systemId = SystemUtilities.id.system;

    // Resolve every named real user up front (fail fast if one hasn't logged
    // in yet — `seedOrganization` links existing rows, it doesn't mint logins).
    const resolveUser = async (email?: string) => {
      if (!email) return null;
      const user = await DbService.repository.users.findByEmail(email);
      if (!user) throw new Error(`User ${email} not found`);
      return user;
    };
    const ownerUser = await resolveUser(opts.ownerEmail);
    const adminUser = await resolveUser(opts.adminEmail);
    const memberUser = await resolveUser(opts.memberEmail);
    const roleAssignments: Array<{ userId: string; role: OrgRole }> = [
      ...(adminUser
        ? [{ userId: adminUser.id, role: "admin" as OrgRole }]
        : []),
      ...(memberUser
        ? [{ userId: memberUser.id, role: "member" as OrgRole }]
        : []),
    ];

    // Idempotently attach a role to a membership (org_user enum mirror +
    // user_role source of truth). lastLogin: 0 so the seeded membership never
    // hijacks the user's current-org selector (`last_login DESC`, NULLS FIRST)
    // — they switch into it explicitly.
    const ensureMembership = async (
      tx: DbTransaction,
      organizationId: string,
      userId: string,
      role: OrgRole
    ) => {
      const existingMembership =
        await DbService.repository.organizationUsers.findByOrganizationAndUser(
          organizationId,
          userId
        );
      if (existingMembership) {
        await DbService.repository.organizationUsers.update(
          existingMembership.id,
          { role },
          tx
        );
      } else {
        await DbService.repository.organizationUsers.create(
          new OrganizationUserModelFactory()
            .create(systemId)
            .update({ organizationId, userId, role, lastLogin: 0 })
            .parse(),
          tx
        );
      }
      await DbService.repository.userRole.assign(
        userId,
        organizationId,
        role,
        systemId,
        tx
      );
    };

    const existing = await DbService.repository.organizations.findByName(
      opts.name
    );
    if (existing) {
      if (opts.tier)
        await ApplicationService.assignOrgTier(existing.id, opts.tier);
      // Ensure the role memberships even on an already-seeded org, so re-running
      // the seed converges the role matrix without a reset.
      await DbService.transaction(async (tx) => {
        for (const { userId, role } of roleAssignments)
          await ensureMembership(tx, existing.id, userId, role);
      });
      return {
        organizationId: existing.id,
        ownerUserId: existing.ownerUserId,
        adminUserId: adminUser?.id,
        memberUserId: memberUser?.id,
        tier: opts.tier,
        existing: true as const,
      };
    }

    return DbService.transaction(async (tx) => {
      let ownerId: string;
      if (ownerUser) {
        ownerId = ownerUser.id;
      } else {
        const slug = opts.name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        const ownerModel = new UserModelFactory().create(systemId).update({
          auth0Id: `seed|${SystemUtilities.id.v4.generate()}`,
          email: `seed+${slug}@portalsai.io`,
          name: `${opts.name} Owner`,
          picture: null,
          lastLogin: null,
        });
        const owner = await DbService.repository.users.create(
          ownerModel.parse(),
          tx
        );
        ownerId = owner.id;
      }

      const provisioned = await ApplicationService.provisionOrganizationInTx(
        ownerId,
        tx,
        { name: opts.name }
      );

      for (const { userId, role } of roleAssignments)
        await ensureMembership(tx, provisioned.organization.id, userId, role);

      if (opts.tier)
        await ApplicationService.assignOrgTier(
          provisioned.organization.id,
          opts.tier,
          tx
        );

      return {
        organizationId: provisioned.organization.id,
        ownerUserId: ownerId,
        adminUserId: adminUser?.id,
        memberUserId: memberUser?.id,
        tier: opts.tier,
        existing: false as const,
      };
    });
  }

  /** Assign a tier slug to an org (seed seam). Validates the slug against live
   *  tiers so a typo fails loudly instead of tripping the FK; skips the Stripe
   *  desync guard that `portalai org set-tier` enforces because a seeded org
   *  never has a subscription. */
  private static async assignOrgTier(
    organizationId: string,
    tier: string,
    client?: DbClient
  ): Promise<void> {
    const row = await DbService.repository.tiers.findBySlug(tier, client);
    if (!row) {
      throw new Error(
        `Tier "${tier}" not found — run \`portalops tier apply\` / \`tier create\` first`
      );
    }
    await DbService.repository.organizations.update(
      organizationId,
      { tier },
      client
    );
  }

  /** The provisioning transaction body — shared by the webhook and CLI paths. */
  private static async provisionOrganizationInTx(
    userId: string,
    tx: Parameters<Parameters<typeof DbService.transaction>[0]>[0],
    opts: { name?: string } = {}
  ) {
    const systemId = SystemUtilities.id.system;

    const orgModel = new OrganizationModelFactory().create(systemId).update({
      name: opts.name ?? `My Organization`,
      timezone: SystemUtilities.timezone,
      ownerUserId: userId,
    });

    const createdOrg = await DbService.repository.organizations.create(
      orgModel.parse(),
      tx
    );

    // link user to org as owner via organization_users table
    const orgUserModel = new OrganizationUserModelFactory()
      .create(systemId)
      .update({
        organizationId: createdOrg.id,
        userId,
        role: "owner",
        lastLogin: SystemUtilities.utc.now().getTime(),
      });

    const createdOrgUser = await DbService.repository.organizationUsers.create(
      orgUserModel.parse(),
      tx
    );

    const { stationIds } =
      await ApplicationService.provisionOrganizationWorkspace(
        createdOrg.id,
        tx
      );

    // #620: assign the owner their role via the user_role join (the seeded
    // roles were created by provisionOrganizationWorkspace above). Deterministic
    // id matches the enum→user_role backfill so the two paths never collide.
    await DbService.repository.userRole.create(
      new UserRoleModelFactory()
        .create(systemId)
        .update({
          id: `sysur:${userId}:${createdOrg.id}:owner`,
          userId,
          organizationId: createdOrg.id,
          roleId: `sysrole:${createdOrg.id}:owner`,
        })
        .parse(),
      tx
    );

    // Hand back the row as stored rather than a copy of the one created above.
    const organization = await DbService.repository.organizations.findById(
      createdOrg.id,
      tx
    );
    if (!organization) {
      throw new ApiError(
        500,
        ApiCode.ORGANIZATION_PROVISIONING_FAILED,
        `Organization ${createdOrg.id} was not found after provisioning.`
      );
    }

    return {
      organization,
      organizationUser: createdOrgUser,
      stationIds,
    };
  }

  /**
   * The scaffolding every organization gets: system column definitions, the
   * RBAC system roles and policies, a Sandbox connector instance, and the
   * {@link PROVISIONED_STATIONS} (#848): Administrate, with the
   * access tools and no data; and Playground, with the Sandbox and the packs
   * to build, share and query entities and views. Both also carry the Help
   * pack (#1044).
   *
   * Extracted from provisioning (#295) because `ResetService` re-runs it
   * after its cascade — a reset org must be indistinguishable from a fresh
   * one, and hand-copying these steps into reset is how they drift. Safe to
   * re-run: `seedSystemColumnDefinitions` upserts by key, and reset has
   * already deleted the station/instance rows this recreates.
   *
   * Throws `ORGANIZATION_PROVISIONING_FAILED` when the `sandbox` connector
   * definition is missing. That row is a global seed (`db:seed`,
   * `db:upgrade`), so its absence is a broken install: failing rolls the
   * caller's transaction back instead of leaving an org with no stations.
   *
   * Tier entitlement is deliberately not checked: a pack the plan lacks is
   * attached all the same and shows as inactive (#284).
   *
   * Returns the created stations' ids in {@link PROVISIONED_STATIONS} order,
   * so `stationIds[0]` is Administrate (#1114: `db:create-org` reports it).
   */
  static async provisionOrganizationWorkspace(
    organizationId: string,
    tx: Parameters<Parameters<typeof DbService.transaction>[0]>[0]
  ): Promise<{ stationIds: string[] }> {
    const systemId = SystemUtilities.id.system;

    // ── System column definitions ────────────────────────────────────
    await new SeedService().seedSystemColumnDefinitions(organizationId, tx);

    // ── RBAC system roles + policies (#598) ──────────────────────────
    // The data-driven equivalent of #576's role switch. Existing orgs get
    // these from the paired backfill migration; this covers new orgs + reset.
    await new SeedService().seedRbacSystemPolicies(organizationId, tx);

    // ── Sandbox connector instance ─────────────────────────────────
    const sandboxDef =
      await DbService.repository.connectorDefinitions.findBySlug("sandbox", tx);

    if (!sandboxDef) {
      throw new ApiError(
        500,
        ApiCode.ORGANIZATION_PROVISIONING_FAILED,
        "Sandbox connector definition not found. Run the global seed (db:seed or db:upgrade) before provisioning an organization."
      );
    }

    // #1276: an install that doesn't offer the Sandbox provisions without
    // it, and the stations that would attach it start with no connector.
    // (A missing row still fails above: the global seed hasn't run.)
    let createdInstance: { id: string } | null = null;
    if (sandboxDef.isActive) {
      // Inherits capability flags from the sandbox definition's ceiling.
      const instanceModel = new ConnectorInstanceModelFactory()
        .create(systemId)
        .update({
          connectorDefinitionId: sandboxDef.id,
          organizationId,
          name: "Sandbox",
          status: "active",
          config: {},
          credentials: null,
          lastSyncAt: null,
          lastErrorMessage: null,
          enabledCapabilityFlags: { ...sandboxDef.capabilityFlags },
        });

      createdInstance = await DbService.repository.connectorInstances.create(
        instanceModel.parse(),
        tx
      );
    }

    // ── Provisioned stations (#848) ────────────────────────────────
    const stationIds: string[] = [];
    for (const provisioned of PROVISIONED_STATIONS) {
      const stationModel = new StationModelFactory().create(systemId).update({
        organizationId,
        name: provisioned.name,
        description: provisioned.description,
      });

      const createdStation = await DbService.repository.stations.create(
        stationModel.parse(),
        tx
      );
      stationIds.push(createdStation.id);

      await DbService.repository.stationToolpacks.replaceForStation(
        createdStation.id,
        { builtinSlugs: [...provisioned.builtinSlugs] },
        { userId: systemId },
        tx
      );

      if (provisioned.attachSandbox && createdInstance) {
        const stationInstanceModel = new StationInstanceModelFactory()
          .create(systemId)
          .update({
            stationId: createdStation.id,
            connectorInstanceId: createdInstance.id,
          });

        await DbService.repository.stationInstances.create(
          stationInstanceModel.parse(),
          tx
        );
      }
    }

    logger.info(
      {
        organizationId,
        connectorInstanceId: createdInstance?.id ?? null,
        stationIds,
      },
      "Organization workspace provisioned"
    );
    return { stationIds };
  }
}
