/**
 * Integration tests for OrganizationDeleteService (#197).
 *
 * Seeds a fully-populated organization (every org-scoped table plus a real
 * `er__*` wide table) alongside an identically-shaped control org, runs the
 * delete, then asserts the tombstone-hybrid contract: content hard-purged,
 * org + memberships soft-deleted, `usage` retained, control org untouched.
 *
 * Fixture-maintenance note: the "content tables are empty" loop below is the
 * guard against future cascade gaps — when a new `organizationId`-scoped
 * table lands, extend BOTH `seedPopulatedOrg` (now shared, in
 * `../utils/seed-populated-org.util.ts`) and the cascade in
 * `organization-delete.service.ts`, or the loop proves less than it claims.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, getTableColumns, getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";

import { OrganizationDeleteService } from "../../../services/organization-delete.service.js";
import { JobsService } from "../../../services/jobs.service.js";
import { S3Service } from "../../../services/s3.service.js";
import { StripeService } from "../../../services/stripe.service.js";
import { DbService } from "../../../services/db.service.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { ApiError } from "../../../services/http.service.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import * as schema from "../../../db/schema/index.js";
import { teardownOrg } from "../utils/application.util.js";
import {
  seedPopulatedOrg,
  wideTableExists,
  type PopulatedOrg,
} from "../utils/seed-populated-org.util.js";

type Db = ReturnType<typeof drizzle>;

function spyCancelAsDbTransition(db: Db) {
  return jest
    .spyOn(JobsService, "cancel")
    .mockImplementation(async (jobId: string) => {
      await db
        .update(schema.jobs)
        .set({ status: "cancelled" })
        .where(eq(schema.jobs.id, jobId));
      return {} as never;
    });
}

// ── Tests ────────────────────────────────────────────────────────────

describe("OrganizationDeleteService integration tests", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;

  beforeAll(() => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
  });

  afterAll(async () => {
    await connection.end();
  });

  beforeEach(() => {
    jest.restoreAllMocks();
  });

  describe("after a successful delete", () => {
    let target!: PopulatedOrg;
    let control!: PopulatedOrg;
    let cancelSpy!: ReturnType<typeof spyCancelAsDbTransition>;
    let s3Spy!: ReturnType<typeof jest.spyOn>;

    beforeAll(async () => {
      await teardownOrg(db);
      target = await seedPopulatedOrg(db, "target");
      control = await seedPopulatedOrg(db, "control");

      cancelSpy = spyCancelAsDbTransition(db);
      s3Spy = jest
        .spyOn(S3Service, "deleteObject")
        .mockResolvedValue(undefined as never);

      await OrganizationDeleteService.deleteOrganization(
        target.orgId,
        target.ownerUserId
      );
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      for (const id of [target.connectorEntityId, control.connectorEntityId]) {
        await wideTableReconcilerService.dropTable(id, db as DbClient);
      }
      await teardownOrg(db);
    });

    it("hard-deletes every org-scoped content table (case 3)", async () => {
      const byOrg: Array<[string, { organizationId: unknown }]> = [
        ["entity_group_members", schema.entityGroupMembers],
        ["entity_tag_assignments", schema.entityTagAssignments],
        ["favorites", schema.favorites],
        ["pin_viewer_sources", schema.pinViewerSources],
        ["entity_records", schema.entityRecords],
        ["field_mappings", schema.fieldMappings],
        ["portal_results", schema.portalResults],
        ["portal_messages", schema.portalMessages],
        ["portals", schema.portals],
        ["stations", schema.stations],
        ["connector_entities", schema.connectorEntities],
        ["connector_instances", schema.connectorInstances],
        ["entity_groups", schema.entityGroups],
        ["entity_tags", schema.entityTags],
        ["column_definitions", schema.columnDefinitions],
        // #1349: after the column definitions that name them.
        ["units", schema.units],
        ["wide_table_columns", schema.wideTableColumns],
        ["api_endpoint_configs", schema.apiEndpointConfigs],
        ["organization_toolpacks", schema.organizationToolpacks],
        ["organization_ai_models", schema.organizationAiModels],
        ["organization_ai_credentials", schema.organizationAiCredentials],
        // #1350: a reference holds a RESTRICT FK on its set.
        ["period_set_references", schema.periodSetReferences],
        ["period_set_periods", schema.periodSetPeriods],
        ["period_sets", schema.periodSets],
        ["file_uploads", schema.fileUploads],
        ["jobs", schema.jobs],
        // #802: the view tables hold FKs to field mappings, stations and
        // entities, so they must go before those parents.
        ["curated_view_field_mappings", schema.curatedViewFieldMappings],
        ["station_views", schema.stationViews],
        ["curated_views", schema.curatedViews],
        ["permission_grants", schema.permissionGrants],
        ["map_dissolve_geometries", schema.mapDissolveGeometries],
      ] as never;
      for (const [name, table] of byOrg) {
        const rows = await db
          .select()
          .from(table as never)
          .where(
            eq(
              (table as { organizationId: never }).organizationId,
              target.orgId as never
            )
          );
        expect({ table: name, count: rows.length }).toEqual({
          table: name,
          count: 0,
        });
      }

      // Indirectly-scoped tables, addressed by their parent ids.
      const stationToolpackRows = await db
        .select()
        .from(schema.stationToolpacks)
        .where(eq(schema.stationToolpacks.stationId, target.stationId));
      expect(stationToolpackRows).toHaveLength(0);
      const stationInstanceRows = await db
        .select()
        .from(schema.stationInstances)
        .where(eq(schema.stationInstances.stationId, target.stationId));
      expect(stationInstanceRows).toHaveLength(0);
      const planRows = await db
        .select()
        .from(schema.connectorInstanceLayoutPlans)
        .where(
          eq(
            schema.connectorInstanceLayoutPlans.connectorInstanceId,
            target.connectorInstanceId
          )
        );
      expect(planRows).toHaveLength(0);
    });

    it("classifies every org-scoped table as purged or retained (#802 guard)", async () => {
      // A table that holds an FK to something org delete hard-deletes, and is
      // not itself purged first, fails the whole delete (23503) — #802 found
      // the curated-view tables in exactly that state. Every table with an
      // `organization_id` column must therefore be a deliberate decision:
      // PURGED (asserted empty for the target) or RETAINED (with a reason).
      const PURGED = new Set([
        "api_endpoint_configs",
        "column_definitions",
        "connector_entities",
        "connector_instances",
        "curated_view_field_mappings",
        "curated_views",
        "entity_group_members",
        "entity_groups",
        "entity_records",
        "entity_tag_assignments",
        "entity_tags",
        "favorites",
        "field_mappings",
        "file_uploads",
        "jobs",
        "map_dissolve_geometries",
        "pin_viewer_sources",
        "organization_ai_credentials",
        "period_sets",
        "period_set_periods",
        "period_set_references",
        "organization_ai_models",
        "organization_toolpacks",
        "permission_grants",
        "portal_messages",
        "portal_results",
        "portals",
        "station_views",
        "stations",
        "units",
        "wide_table_columns",
      ]);
      const RETAINED: Record<string, string> = {
        usage: "billing balance; the tombstoned org row keeps its FK valid",
        tool_usage_ledger: "per-call billing itemization behind usage (#179)",
        organization_users: "memberships are tombstoned, not purged (case 7)",
        audit_log: "the audit trail outlives its org (#575)",
        commercial_events: "commercial record of the org's billing history",
        invitations: "references only the org row and users",
        invitation_emails:
          "send records of retained invitations; reference only them and the org row (#1184)",
        roles: "role definitions persist against the tombstoned org (#621)",
        groups: "references only the org row",
        user_role: "references only users, roles and the org row",
        user_group: "references only users, groups and the org row",
        permission_policies:
          "policies persist against the tombstoned org (#621)",
        permission_statements: "belong to retained policies",
        policy_attachments: "attach retained policies to retained principals",
      };

      const orgScoped = (Object.values(schema) as unknown[])
        .filter((v): v is PgTable => is(v, PgTable))
        .filter((t) => "organizationId" in getTableColumns(t))
        .map((t) => getTableName(t))
        .sort();

      const unclassified = orgScoped.filter(
        (name) => !PURGED.has(name) && !(name in RETAINED)
      );
      expect(unclassified).toEqual([]);

      for (const name of PURGED) {
        const rows = await db.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM ${sql.identifier(name)}
              WHERE organization_id = ${target.orgId}`
        );
        expect({ table: name, count: rows[0].n }).toEqual({
          table: name,
          count: 0,
        });
      }
    });

    it("drops the er__ wide table and its catalog rows (case 4)", async () => {
      expect(await wideTableExists(db, target.connectorEntityId)).toBe(false);
      const catalogRows = await db
        .select()
        .from(schema.wideTableColumns)
        .where(eq(schema.wideTableColumns.organizationId, target.orgId));
      expect(catalogRows).toHaveLength(0);
    });

    it("retains the usage ledger untouched (case 5)", async () => {
      const rows = await db
        .select()
        .from(schema.usage)
        .where(eq(schema.usage.organizationId, target.orgId));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.unitsUsed).toBe(5);
      expect(rows[0]!.deleted).toBeNull();
    });

    // #179 case 18 — the per-call itemization survives the cascade too.
    it("retains tool_usage_ledger rows untouched (#179 case 18)", async () => {
      const rows = await db
        .select()
        .from(schema.toolUsageLedger)
        .where(eq(schema.toolUsageLedger.organizationId, target.orgId));
      expect(rows).toHaveLength(1);
      expect(rows[0]!.units).toBe(5);
      expect(rows[0]!.deleted).toBeNull();
    });

    it("soft-deletes the organization row with the actor stamped (case 6)", async () => {
      const [row] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, target.orgId));
      expect(row).toBeDefined();
      expect(row!.deleted).not.toBeNull();
      expect(row!.deletedBy).toBe(target.ownerUserId);

      const viaRepo = await DbService.repository.organizations.findById(
        target.orgId
      );
      expect(viaRepo).toBeUndefined();
    });

    it("soft-deletes every membership, owner included (case 7)", async () => {
      const rows = await db
        .select()
        .from(schema.organizationUsers)
        .where(eq(schema.organizationUsers.organizationId, target.orgId));
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(row.deleted).not.toBeNull();
        expect(row.deletedBy).toBe(target.ownerUserId);
      }
    });

    it("leaves the control org fully intact (case 8)", async () => {
      const [controlOrg] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, control.orgId));
      expect(controlOrg!.deleted).toBeNull();

      const controlStations = await db
        .select()
        .from(schema.stations)
        .where(eq(schema.stations.organizationId, control.orgId));
      expect(controlStations).toHaveLength(1);
      const controlRecords = await db
        .select()
        .from(schema.entityRecords)
        .where(eq(schema.entityRecords.organizationId, control.orgId));
      expect(controlRecords).toHaveLength(1);
      const controlUploads = await db
        .select()
        .from(schema.fileUploads)
        .where(eq(schema.fileUploads.organizationId, control.orgId));
      expect(controlUploads).toHaveLength(1);
      const controlMemberships = await db
        .select()
        .from(schema.organizationUsers)
        .where(
          and(
            eq(schema.organizationUsers.organizationId, control.orgId),
            sql`${schema.organizationUsers.deleted} IS NULL`
          )
        );
      expect(controlMemberships).toHaveLength(2);
      expect(await wideTableExists(db, control.connectorEntityId)).toBe(true);
    });

    it("cancelled the queued job before deleting (case 9, happy half)", () => {
      expect(cancelSpy).toHaveBeenCalledWith(target.pendingJobId);
      expect(cancelSpy).not.toHaveBeenCalledWith(target.completedJobId);
    });

    it("deleted the S3 object for each collected upload key (case 11, happy half)", () => {
      expect(s3Spy).toHaveBeenCalledTimes(1);
      expect(s3Spy).toHaveBeenCalledWith(target.s3Key);
    });
  });

  describe("with an active job", () => {
    let target!: PopulatedOrg;

    beforeAll(async () => {
      await teardownOrg(db);
      target = await seedPopulatedOrg(db, "locked", {
        pendingJobStatus: "active",
      });
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await wideTableReconcilerService.dropTable(
        target.connectorEntityId,
        db as DbClient
      );
      await teardownOrg(db);
    });

    it("throws 409 ENTITY_LOCKED_BY_JOB and deletes nothing (case 9, blocking half)", async () => {
      const cancelSpy = spyCancelAsDbTransition(db);
      const s3Spy = jest
        .spyOn(S3Service, "deleteObject")
        .mockResolvedValue(undefined as never);

      let thrown: unknown;
      try {
        await OrganizationDeleteService.deleteOrganization(
          target.orgId,
          target.ownerUserId
        );
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBeInstanceOf(ApiError);
      const apiError = thrown as ApiError;
      expect(apiError.status).toBe(409);
      expect(apiError.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);
      const runningJobs = apiError.details?.runningJobs as Array<{
        id: string;
        status: string;
      }>;
      expect(runningJobs).toHaveLength(1);
      expect(runningJobs[0]!.id).toBe(target.pendingJobId);
      expect(runningJobs[0]!.status).toBe("active");

      // The active job must not have been cancelled, and nothing deleted.
      expect(cancelSpy).not.toHaveBeenCalledWith(target.pendingJobId);
      expect(s3Spy).not.toHaveBeenCalled();
      const [orgRow] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, target.orgId));
      expect(orgRow!.deleted).toBeNull();
      const stationRows = await db
        .select()
        .from(schema.stations)
        .where(eq(schema.stations.organizationId, target.orgId));
      expect(stationRows).toHaveLength(1);
      expect(await wideTableExists(db, target.connectorEntityId)).toBe(true);
    });
  });

  describe("when S3 cleanup fails", () => {
    let target!: PopulatedOrg;

    beforeAll(async () => {
      await teardownOrg(db);
      target = await seedPopulatedOrg(db, "s3fail");
    });

    afterAll(async () => {
      jest.restoreAllMocks();
      await teardownOrg(db);
    });

    it("still commits the delete (case 11, failure half)", async () => {
      spyCancelAsDbTransition(db);
      jest
        .spyOn(S3Service, "deleteObject")
        .mockRejectedValue(new Error("s3 unavailable") as never);

      await expect(
        OrganizationDeleteService.deleteOrganization(
          target.orgId,
          target.ownerUserId
        )
      ).resolves.toBeUndefined();

      const [orgRow] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, target.orgId));
      expect(orgRow!.deleted).not.toBeNull();
      const uploadRows = await db
        .select()
        .from(schema.fileUploads)
        .where(eq(schema.fileUploads.organizationId, target.orgId));
      expect(uploadRows).toHaveLength(0);
    });
  });

  describe("Stripe subscription cancellation (#176 case 18)", () => {
    let target!: PopulatedOrg;
    let stripeCancelSpy!: ReturnType<typeof jest.spyOn>;
    let stripeListSpy!: ReturnType<typeof jest.spyOn>;

    beforeEach(async () => {
      await teardownOrg(db);
      target = await seedPopulatedOrg(db, "stripe");
      spyCancelAsDbTransition(db);
      jest
        .spyOn(S3Service, "deleteObject")
        .mockResolvedValue(undefined as never);
      stripeCancelSpy = jest
        .spyOn(StripeService, "cancelSubscription")
        .mockResolvedValue(undefined as never);
      // #939: delete cancels every subscription on the customer that can
      // still bill. By default the customer has just the tracked one.
      stripeListSpy = jest
        .spyOn(StripeService, "listSubscriptions")
        .mockImplementation(async (customerId: string) => [
          {
            id: customerId.replace(/^cus_/, ""),
            status: "active",
          } as never,
        ]);
    });

    afterEach(async () => {
      jest.restoreAllMocks();
      await teardownOrg(db);
    });

    async function linkSubscription(id: string) {
      await db
        .update(schema.organizations)
        .set({ stripeCustomerId: `cus_${id}`, stripeSubscriptionId: id })
        .where(eq(schema.organizations.id, target.orgId));
    }

    it("cancels a live subscription after the cascade commits", async () => {
      await linkSubscription("sub_del_1");

      await OrganizationDeleteService.deleteOrganization(
        target.orgId,
        target.ownerUserId
      );

      expect(stripeCancelSpy).toHaveBeenCalledTimes(1);
      expect(stripeCancelSpy).toHaveBeenCalledWith("sub_del_1");
      // Cascade committed — the cancel ran post-commit, and the tombstone
      // keeps both Stripe ids.
      const [orgRow] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, target.orgId));
      expect(orgRow!.deleted).not.toBeNull();
      expect(orgRow!.stripeSubscriptionId).toBe("sub_del_1");
      expect(orgRow!.stripeCustomerId).toBe("cus_sub_del_1");
    });

    it("a Stripe outage during cancel never blocks the delete (warn only)", async () => {
      await linkSubscription("sub_del_2");
      stripeCancelSpy.mockRejectedValue(new Error("stripe down") as never);

      await expect(
        OrganizationDeleteService.deleteOrganization(
          target.orgId,
          target.ownerUserId
        )
      ).resolves.toBeUndefined();

      const [orgRow] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, target.orgId));
      expect(orgRow!.deleted).not.toBeNull();
    });

    it("cancels every subscription that can still bill, including a duplicate (#939)", async () => {
      await linkSubscription("sub_del_3");
      stripeListSpy.mockResolvedValue([
        { id: "sub_del_3", status: "active" },
        { id: "sub_dup", status: "past_due" },
        { id: "sub_old", status: "canceled" },
      ] as never);

      await OrganizationDeleteService.deleteOrganization(
        target.orgId,
        target.ownerUserId
      );

      expect(stripeListSpy).toHaveBeenCalledWith("cus_sub_del_3");
      expect(stripeCancelSpy).toHaveBeenCalledTimes(2);
      expect(stripeCancelSpy).toHaveBeenCalledWith("sub_del_3");
      expect(stripeCancelSpy).toHaveBeenCalledWith("sub_dup");
    });

    it("falls back to the tracked subscription when Stripe can't list (#939)", async () => {
      await linkSubscription("sub_del_4");
      stripeListSpy.mockRejectedValue(new Error("stripe down") as never);

      await OrganizationDeleteService.deleteOrganization(
        target.orgId,
        target.ownerUserId
      );

      expect(stripeCancelSpy).toHaveBeenCalledTimes(1);
      expect(stripeCancelSpy).toHaveBeenCalledWith("sub_del_4");
    });

    it("makes no Stripe call for an unsubscribed org", async () => {
      await OrganizationDeleteService.deleteOrganization(
        target.orgId,
        target.ownerUserId
      );

      expect(stripeCancelSpy).not.toHaveBeenCalled();
    });
  });
});
