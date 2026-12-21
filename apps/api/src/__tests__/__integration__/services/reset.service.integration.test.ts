/**
 * Integration tests for ResetService (#295).
 *
 * The bug this guards: reset deleted 17 tables child → parent but never
 * `wide_table_columns`, `api_endpoint_configs` or
 * `connector_instance_layout_plans` — each of which holds an FK into one
 * of those 17 — and never dropped the `er__<entityId>` wide tables whose
 * owning `connector_entities` rows it deleted. Reset therefore failed on
 * a foreign key for any org that had actually been used, and orphaned
 * wide tables when it didn't.
 *
 * Seeds through the same fully-populated fixture the org-delete cascade
 * uses (an org simple enough to dodge those three FKs is an org that
 * proves nothing), then asserts reset completes AND stops where it is
 * supposed to: org row, owner membership, the system column definitions
 * and a control org all survive.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, inArray, isNull } from "drizzle-orm";

import { ResetService } from "../../../services/reset.service.js";
import { PROVISIONED_STATIONS } from "../../../constants/provisioned-stations.constants.js";
import * as schema from "../../../db/schema/index.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  seedPopulatedOrg,
  wideTableExists,
  type PopulatedOrg,
} from "../utils/seed-populated-org.util.js";

type Db = ReturnType<typeof drizzle>;

/**
 * Reset re-runs `ApplicationService.provisionOrganizationWorkspace`, which
 * needs the `sandbox` connector definition to build the Playground station.
 * Without this row provisioning warns and skips, and the scaffolding
 * assertions below would pass vacuously.
 */
async function seedSandboxDefinition(db: Db): Promise<void> {
  const now = Date.now();
  await db.insert(schema.connectorDefinitions).values({
    id: `sandbox-def-${now}`,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    slug: "sandbox",
    display: "Sandbox",
    category: "sandbox",
    authType: "none",
    configSchema: {},
    capabilityFlags: { sync: true },
    isActive: true,
    version: "1.0.0",
  } as never);
}

describe("ResetService integration tests (#295)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let target!: PopulatedOrg;
  let control!: PopulatedOrg;

  beforeAll(() => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
  });

  afterAll(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  describe("resetting a fully-populated org", () => {
    beforeAll(async () => {
      await teardownOrg(db);
      await seedSandboxDefinition(db);
      target = await seedPopulatedOrg(db, "reset-target");
      control = await seedPopulatedOrg(db, "reset-control");
      // #1171: a team share on each org's station and pin, alongside the
      // view grant the seed already writes.
      for (const org of [target, control]) {
        for (const [resourceType, resourceId] of [
          ["station", org.stationId],
          ["pin", org.portalResultId],
        ]) {
          await db.insert(schema.permissionGrants).values({
            id: generateId(),
            created: Date.now(),
            createdBy: org.ownerUserId,
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
            organizationId: org.orgId,
            principalType: "role",
            principalId: `sysrole:${org.orgId}:member`,
            effect: "allow",
            verb: "read",
            resourceType,
            resourceId,
            condition: null,
            conditionParam: null,
          } as never);
        }
      }
      await ResetService.resetOrganization(target.orgId);
    });

    it("completes instead of aborting on a foreign key (case 1)", async () => {
      // Reaching beforeAll's end at all is the assertion; re-running it
      // against the now-empty org proves it is also idempotent.
      await expect(
        ResetService.resetOrganization(target.orgId)
      ).resolves.toBeUndefined();
    });

    it("deletes the three tables that used to block it (case 2)", async () => {
      const wideCols = await db
        .select()
        .from(schema.wideTableColumns)
        .where(eq(schema.wideTableColumns.organizationId, target.orgId));
      expect(wideCols).toHaveLength(0);

      const endpointConfigs = await db
        .select()
        .from(schema.apiEndpointConfigs)
        .where(eq(schema.apiEndpointConfigs.organizationId, target.orgId));
      expect(endpointConfigs).toHaveLength(0);

      const layoutPlans = await db
        .select()
        .from(schema.connectorInstanceLayoutPlans)
        .where(
          eq(
            schema.connectorInstanceLayoutPlans.connectorInstanceId,
            target.connectorInstanceId
          )
        );
      expect(layoutPlans).toHaveLength(0);
    });

    it("deletes the org's favorites and leaves another org's (#1072)", async () => {
      const mine = await db
        .select()
        .from(schema.favorites)
        .where(eq(schema.favorites.organizationId, target.orgId));
      expect(mine).toHaveLength(0);
      const theirs = await db
        .select()
        .from(schema.favorites)
        .where(eq(schema.favorites.organizationId, control.orgId));
      expect(theirs).toHaveLength(1);
    });

    it("deletes the org's viewer source choices and leaves another org's (#1248)", async () => {
      const count = async (orgId: string) =>
        (
          await db
            .select()
            .from(schema.pinViewerSources)
            .where(eq(schema.pinViewerSources.organizationId, orgId))
        ).length;
      expect(await count(target.orgId)).toBe(0);
      expect(await count(control.orgId)).toBe(1);
    });

    it("clears curated views, their dependents and their grants (#802)", async () => {
      for (const table of [
        schema.curatedViews,
        schema.curatedViewFieldMappings,
        schema.stationViews,
      ]) {
        const rows = await db
          .select()
          .from(table as never)
          .where(
            eq(
              (table as typeof schema.curatedViews).organizationId,
              target.orgId
            )
          );
        expect(rows).toHaveLength(0);
      }

      const viewGrants = await db
        .select()
        .from(schema.permissionGrants)
        .where(
          and(
            eq(schema.permissionGrants.organizationId, target.orgId),
            eq(schema.permissionGrants.resourceType, "curated_view")
          )
        );
      expect(viewGrants).toHaveLength(0);

      // The control org's view survives with its grants.
      const controlView = await db
        .select()
        .from(schema.curatedViews)
        .where(eq(schema.curatedViews.id, control.curatedViewId));
      expect(controlView).toHaveLength(1);
      const controlGrants = await db
        .select()
        .from(schema.permissionGrants)
        .where(
          and(
            eq(schema.permissionGrants.organizationId, control.orgId),
            eq(schema.permissionGrants.resourceType, "curated_view")
          )
        );
      expect(controlGrants).toHaveLength(1);
    });

    // #1171: the reset hard-deletes every station and pin, so their grants go
    // too. The sweep used to take only the views' grants.
    it("clears the org's station and pin grants and leaves another org's (#1171)", async () => {
      const grantsOf = (orgId: string) =>
        db
          .select()
          .from(schema.permissionGrants)
          .where(
            and(
              eq(schema.permissionGrants.organizationId, orgId),
              inArray(schema.permissionGrants.resourceType, ["station", "pin"])
            )
          );
      expect(await grantsOf(target.orgId)).toHaveLength(0);
      expect(
        (await grantsOf(control.orgId)).map((g) => g.resourceId).sort()
      ).toEqual([control.stationId, control.portalResultId].sort());
    });

    it("drops the entity's er__ wide table (case 3)", async () => {
      expect(await wideTableExists(db, target.connectorEntityId)).toBe(false);
    });

    it("clears the org's workspace content (case 4)", async () => {
      const counts = await Promise.all([
        db
          .select()
          .from(schema.entityRecords)
          .where(eq(schema.entityRecords.organizationId, target.orgId)),
        db
          .select()
          .from(schema.fieldMappings)
          .where(eq(schema.fieldMappings.organizationId, target.orgId)),
        db
          .select()
          .from(schema.connectorEntities)
          .where(eq(schema.connectorEntities.organizationId, target.orgId)),
        db
          .select()
          .from(schema.portals)
          .where(eq(schema.portals.organizationId, target.orgId)),
        db
          .select()
          .from(schema.jobs)
          .where(eq(schema.jobs.organizationId, target.orgId)),
        db
          .select()
          .from(schema.entityGroups)
          .where(eq(schema.entityGroups.organizationId, target.orgId)),
        db
          .select()
          .from(schema.entityTags)
          .where(eq(schema.entityTags.organizationId, target.orgId)),
      ]);
      for (const rows of counts) expect(rows).toHaveLength(0);
    });

    it("re-provisions the provisioned stations and Sandbox instance (case 4b, #848)", async () => {
      // The org's three seeded instances and one station are gone; what
      // remains is what org creation would have built.
      const stations = await db
        .select()
        .from(schema.stations)
        .where(eq(schema.stations.organizationId, target.orgId));
      expect(stations.map((s) => s.name).sort()).toEqual(
        PROVISIONED_STATIONS.map((s) => s.name).sort()
      );
      expect(stations.map((s) => s.id)).not.toContain(target.stationId);

      const instances = await db
        .select()
        .from(schema.connectorInstances)
        .where(eq(schema.connectorInstances.organizationId, target.orgId));
      expect(instances).toHaveLength(1);
      expect(instances[0].name).toBe("Sandbox");

      for (const expected of PROVISIONED_STATIONS) {
        const station = stations.find((s) => s.name === expected.name)!;
        expect(station.description).toBe(expected.description);

        const links = await db
          .select()
          .from(schema.stationInstances)
          .where(eq(schema.stationInstances.stationId, station.id));
        expect(links.map((l) => l.connectorInstanceId)).toEqual(
          expected.attachSandbox ? [instances[0].id] : []
        );

        const toolpacks = await db
          .select()
          .from(schema.stationToolpacks)
          .where(eq(schema.stationToolpacks.stationId, station.id));
        expect(toolpacks.map((t) => t.builtinSlug).sort()).toEqual(
          [...expected.builtinSlugs].sort()
        );
      }
    });

    it("hands back an org that still has its system column definitions (case 5)", async () => {
      // Found in the #295 smoke walk: reset deleted every
      // column_definition, including the `system: true` rows
      // ApplicationService seeds at provisioning
      // (application.service.ts:271) — so a reset org was missing
      // scaffolding a fresh org has, a state the app never otherwise
      // produces.
      const colDefs = await db
        .select()
        .from(schema.columnDefinitions)
        .where(eq(schema.columnDefinitions.organizationId, target.orgId));

      expect(colDefs.length).toBeGreaterThan(0);
      expect(colDefs.every((c) => c.system)).toBe(true);
    });

    it("leaves no org-authored column definitions behind (case 5b)", async () => {
      const colDefs = await db
        .select()
        .from(schema.columnDefinitions)
        .where(
          and(
            eq(schema.columnDefinitions.organizationId, target.orgId),
            eq(schema.columnDefinitions.system, false)
          )
        );
      expect(colDefs).toHaveLength(0);
    });

    // #1349 review: the org's units go with the columns that named them.
    it("leaves none of the organization's units behind", async () => {
      const left = await db
        .select()
        .from(schema.units)
        .where(eq(schema.units.organizationId, target.orgId));
      expect(left).toHaveLength(0);
    });

    // #1114: the org row survives the reset; there's no default station to
    // re-point.
    it("keeps the org row and re-provisions its stations (case 6)", async () => {
      const [org] = await db
        .select()
        .from(schema.organizations)
        .where(eq(schema.organizations.id, target.orgId));
      expect(org).toBeDefined();
      expect(org.deleted).toBeNull();

      const reprovisioned = await db
        .select()
        .from(schema.stations)
        .where(eq(schema.stations.organizationId, target.orgId));
      expect(reprovisioned.map((s) => s.name).sort()).toEqual(
        PROVISIONED_STATIONS.map((p) => p.name).sort()
      );
      expect(reprovisioned.map((s) => s.id)).not.toContain(target.stationId);
    });

    it("keeps the owner's membership and drops the rest (case 7)", async () => {
      const members = await db
        .select()
        .from(schema.organizationUsers)
        .where(
          and(
            eq(schema.organizationUsers.organizationId, target.orgId),
            isNull(schema.organizationUsers.deleted)
          )
        );
      expect(members.map((m) => m.userId)).toEqual([target.ownerUserId]);
    });

    it("leaves the control org fully intact (case 8)", async () => {
      const wideCols = await db
        .select()
        .from(schema.wideTableColumns)
        .where(eq(schema.wideTableColumns.organizationId, control.orgId));
      expect(wideCols).toHaveLength(1);

      const endpointConfigs = await db
        .select()
        .from(schema.apiEndpointConfigs)
        .where(eq(schema.apiEndpointConfigs.organizationId, control.orgId));
      expect(endpointConfigs).toHaveLength(1);

      const layoutPlans = await db
        .select()
        .from(schema.connectorInstanceLayoutPlans)
        .where(
          eq(
            schema.connectorInstanceLayoutPlans.connectorInstanceId,
            control.connectorInstanceId
          )
        );
      expect(layoutPlans).toHaveLength(1);

      expect(await wideTableExists(db, control.connectorEntityId)).toBe(true);

      // The re-seed is org-scoped: the control org's own (non-system)
      // column definitions and its unit are untouched.
      const colDefs = await db
        .select()
        .from(schema.columnDefinitions)
        .where(eq(schema.columnDefinitions.organizationId, control.orgId));
      expect(colDefs.map((c) => c.key).sort()).toEqual(["desks", "email"]);
      expect(colDefs.every((c) => !c.system)).toBe(true);
      const controlUnits = await db
        .select()
        .from(schema.units)
        .where(eq(schema.units.organizationId, control.orgId));
      expect(controlUnits).toHaveLength(1);

      const members = await db
        .select()
        .from(schema.organizationUsers)
        .where(eq(schema.organizationUsers.organizationId, control.orgId));
      expect(members).toHaveLength(2);
    });
  });

  describe("resetFirst", () => {
    beforeEach(async () => {
      await teardownOrg(db);
      await seedSandboxDefinition(db);
    });

    it("throws when there are no organizations", async () => {
      await expect(ResetService.resetFirst()).rejects.toThrow(
        "No organizations found in the database"
      );
    });

    it("resets the first org it finds", async () => {
      const only = await seedPopulatedOrg(db, "reset-first");
      await ResetService.resetFirst();

      const records = await db
        .select()
        .from(schema.entityRecords)
        .where(eq(schema.entityRecords.organizationId, only.orgId));
      expect(records).toHaveLength(0);
      expect(await wideTableExists(db, only.connectorEntityId)).toBe(false);
    });
  });

  describe("an org whose entities were already soft-deleted", () => {
    it("still clears their catalog rows (case 9)", async () => {
      await teardownOrg(db);
      await seedSandboxDefinition(db);
      const org = await seedPopulatedOrg(db, "reset-soft-deleted");
      await db
        .update(schema.connectorEntities)
        .set({ deleted: Date.now(), deletedBy: "SYSTEM_TEST" })
        .where(inArray(schema.connectorEntities.id, [org.connectorEntityId]));

      await expect(
        ResetService.resetOrganization(org.orgId)
      ).resolves.toBeUndefined();

      const wideCols = await db
        .select()
        .from(schema.wideTableColumns)
        .where(eq(schema.wideTableColumns.organizationId, org.orgId));
      expect(wideCols).toHaveLength(0);
    });
  });
});
