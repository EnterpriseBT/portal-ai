/* eslint-disable @typescript-eslint/no-explicit-any -- escape hatches for drizzle ORM and JSONB typings; values are validated upstream. */
/* global AbortController */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

// We import tools directly — they use the real DbService/repos under the hood
const { EntityRecordCreateTool } =
  await import("../../../tools/entity-record-create.tool.js");
const { EntityRecordUpdateTool } =
  await import("../../../tools/entity-record-update.tool.js");
const { EntityRecordDeleteTool } =
  await import("../../../tools/entity-record-delete.tool.js");
const { ConnectorEntityDeleteTool } =
  await import("../../../tools/connector-entity-delete.tool.js");
const { FieldMappingDeleteTool } =
  await import("../../../tools/field-mapping-delete.tool.js");

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  columnDefinitions,
  fieldMappings,
  entityRecords,
  stations,
  stationInstances,
} = schema;

// ── Helpers ────────────────────────────────────────────────────────

const now = Date.now();

function createConnectorDefinition(
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    slug: `slug-${generateId()}`,
    display: "Test Connector",
    category: "crm",
    authType: "oauth2",
    configSchema: null,
    capabilityFlags: { sync: true, read: true, write: true },
    isActive: true,
    version: "1.0.0",
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

function createConnectorInstance(
  connectorDefinitionId: string,
  organizationId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    connectorDefinitionId,
    organizationId,
    name: "Test Instance",
    status: "active" as const,
    config: null,
    credentials: null,
    lastSyncAt: null,
    lastErrorMessage: null,
    enabledCapabilityFlags: { write: true },
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

function createConnEntity(
  organizationId: string,
  connectorInstanceId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    connectorInstanceId,
    key: `entity_${generateId().replace(/-/g, "").slice(0, 8)}`,
    label: "Test Entity",
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

function createColumnDef(organizationId: string, key: string, type: string) {
  return {
    id: generateId(),
    organizationId,
    key,
    label: key,
    type,
    description: null,
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createFieldMapping(
  organizationId: string,
  connectorEntityId: string,
  columnDefinitionId: string,
  sourceField: string
) {
  return {
    id: generateId(),
    organizationId,
    connectorEntityId,
    columnDefinitionId,
    sourceField,
    isPrimaryKey: false,
    normalizedKey: sourceField.toLowerCase().replace(/\s+/g, "_"),
    required: false,
    defaultValue: null,
    format: null,
    enumValues: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createStation(organizationId: string) {
  return {
    id: generateId(),
    organizationId,
    name: "Test Station",
    description: null,
    toolPacks: ["entity_management"],
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createStationInstance(stationId: string, connectorInstanceId: string) {
  return {
    id: generateId(),
    stationId,
    connectorInstanceId,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

const toolOpts = {
  toolCallId: "t",
  messages: [] as never[],
  abortSignal: new AbortController().signal,
};

interface SeedResult {
  userId: string;
  organizationId: string;
  stationId: string;
  connectorInstanceId: string;
  connectorEntityId: string;
  columnDefinitionId: string;
  fieldMappingId: string;
}

async function seed(
  db: ReturnType<typeof drizzle>,
  overrides?: {
    definitionOverrides?: Partial<Record<string, unknown>>;
    instanceOverrides?: Partial<Record<string, unknown>>;
  }
): Promise<SeedResult> {
  const { userId, organizationId } = await seedUserAndOrg(
    db,
    "auth0|tool-test"
  );

  const def = createConnectorDefinition(overrides?.definitionOverrides);
  await db.insert(connectorDefinitions).values(def as never);

  const inst = createConnectorInstance(
    def.id,
    organizationId,
    overrides?.instanceOverrides
  );
  await db.insert(connectorInstances).values(inst as never);

  const station = createStation(organizationId);
  await db.insert(stations).values(station as never);

  const si = createStationInstance(station.id, inst.id);
  await db.insert(stationInstances).values(si as never);

  const entity = createConnEntity(organizationId, inst.id);
  await db.insert(connectorEntities).values(entity as never);

  const colDef = createColumnDef(organizationId, "name", "string");
  await db.insert(columnDefinitions).values(colDef as never);

  const mapping = createFieldMapping(
    organizationId,
    entity.id,
    colDef.id,
    "Name"
  );
  await db.insert(fieldMappings).values(mapping as never);

  // Reconcile the wide table so the tool's downstream
  // `entity_records.findHydratedById` JOIN resolves rows.
  const { wideTableReconcilerService } =
    await import("../../../services/wide-table-reconciler.service.js");
  await wideTableReconcilerService.reconcileEntity(
    entity.id,
    db as unknown as DbClient
  );

  return {
    userId,
    organizationId,
    stationId: station.id,
    connectorInstanceId: inst.id,
    connectorEntityId: entity.id,
    columnDefinitionId: colDef.id,
    fieldMappingId: mapping.id,
  };
}

// ── Tests ──────────────────────────────────────────────────────────

describe("Entity management tool integration", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    await connection.end();
  });

  // ── entity_record_create ──────────────────────────────────────

  describe("entity_record_create", () => {
    it("creates record in DB with origin portal and auto-generated normalizedData", async () => {
      const s = await seed(db);
      const tool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );

      const result = (await tool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "Jane" } },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.success).toBe(true);
      const recordId = (result.items as any[])[0].entityId as string;

      // Verify in DB
      const rows = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.id, recordId));
      expect(rows).toHaveLength(1);
      expect(rows[0].origin).toBe("portal");
      const { entityRecordsRepo } =
        await import("../../../db/repositories/entity-records.repository.js");
      const hydrated = await entityRecordsRepo.findHydratedById(
        recordId,
        rows[0].connectorEntityId
      );
      expect(hydrated?.normalizedData).toEqual({ name: "Jane" });
    });

    it("rejects when write disabled on instance", async () => {
      const s = await seed(db, {
        instanceOverrides: { enabledCapabilityFlags: { write: false } },
      });
      const tool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );

      const result = (await tool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "X" } },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.error).toBeDefined();

      // No record created
      const rows = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, s.connectorEntityId));
      expect(rows).toHaveLength(0);
    });

    it("rejects when entity not attached to station", async () => {
      const s = await seed(db);
      // Create another entity NOT attached to this station
      const otherEntity = createConnEntity(
        s.organizationId,
        s.connectorInstanceId
      );
      await db.insert(connectorEntities).values(otherEntity as never);

      // Create a second station that does NOT have the instance
      const otherStation = createStation(s.organizationId);
      await db.insert(stations).values(otherStation as never);

      const tool = new EntityRecordCreateTool().build(
        otherStation.id,
        s.organizationId,
        s.userId,
        null
      );

      const result = (await tool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "X" } },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.error).toBeDefined();
    });
  });

  // ── entity_record_update ──────────────────────────────────────

  describe("entity_record_update", () => {
    it("updates record data and normalizedData in DB", async () => {
      const s = await seed(db);
      // Create a record first
      const createTool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );
      const created = (await createTool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "Alice" } },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;
      const recordId = (created.items as any[])[0].entityId as string;

      // Now update
      const updateTool = new EntityRecordUpdateTool().build(
        s.stationId,
        s.userId
      );
      const result = (await updateTool.execute!(
        {
          items: [
            {
              connectorEntityId: s.connectorEntityId,
              entityRecordId: recordId,
              data: { name: "Bob" },
            },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.success).toBe(true);

      const rows = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.id, recordId));
      expect(rows[0].data).toEqual({ name: "Bob" });
      const { entityRecordsRepo: erRepoForUpdate } =
        await import("../../../db/repositories/entity-records.repository.js");
      const hydratedAfter = await erRepoForUpdate.findHydratedById(
        recordId,
        rows[0].connectorEntityId
      );
      expect(hydratedAfter?.normalizedData).toEqual({ name: "Bob" });
      // #1349: the result reports what was stored.
      expect((result.items as any[])[0].summary).toEqual({
        fields: ["name"],
        stored: { name: "Bob" },
      });
    });

    it("merges partial updates with existing data — untouched fields survive", async () => {
      const s = await seed(db);

      // Add a second field mapping (Email → email) so the record has two fields
      const emailColDef = createColumnDef(s.organizationId, "email", "string");
      await db.insert(columnDefinitions).values(emailColDef as never);
      const emailMapping = createFieldMapping(
        s.organizationId,
        s.connectorEntityId,
        emailColDef.id,
        "Email"
      );
      await db.insert(fieldMappings).values(emailMapping as never);

      // Re-reconcile so the wide table grows `c_email` alongside
      // `c_name`. Production paths call this from the field-mapping
      // routes; the test goes through Drizzle directly.
      const { wideTableReconcilerService } =
        await import("../../../services/wide-table-reconciler.service.js");
      await wideTableReconcilerService.reconcileEntity(
        s.connectorEntityId,
        db as unknown as DbClient
      );

      // Create a record with both fields populated
      const createTool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );
      const created = (await createTool.execute!(
        {
          items: [
            {
              connectorEntityId: s.connectorEntityId,
              data: { name: "Alice", email: "alice@example.com" },
            },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;
      const recordId = (created.items as any[])[0].entityId as string;

      // Update ONLY `Name` — `Email` must not be cleared
      const updateTool = new EntityRecordUpdateTool().build(
        s.stationId,
        s.userId
      );
      const result = (await updateTool.execute!(
        {
          items: [
            {
              connectorEntityId: s.connectorEntityId,
              entityRecordId: recordId,
              data: { name: "Bob" },
            },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.success).toBe(true);

      const rows = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.id, recordId));
      // Raw `data` blob must contain both original Email and updated Name
      expect(rows[0].data).toEqual({ name: "Bob", email: "alice@example.com" });
      // Normalized data must retain both fields — email must not be null
      const { entityRecordsRepo: erRepoForMerge } =
        await import("../../../db/repositories/entity-records.repository.js");
      const hydratedMerged = await erRepoForMerge.findHydratedById(
        recordId,
        rows[0].connectorEntityId
      );
      expect(hydratedMerged?.normalizedData).toEqual({
        name: "Bob",
        email: "alice@example.com",
      });
    });

    it("rejects update on record from different entity", async () => {
      const s = await seed(db);
      const createTool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );
      const created = (await createTool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "Alice" } },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      // Create a second entity on the same instance
      const otherEntity = createConnEntity(
        s.organizationId,
        s.connectorInstanceId
      );
      await db.insert(connectorEntities).values(otherEntity as never);

      const updateTool = new EntityRecordUpdateTool().build(
        s.stationId,
        s.userId
      );
      const result = (await updateTool.execute!(
        {
          items: [
            {
              connectorEntityId: otherEntity.id,
              entityRecordId: (created.items as any[])[0].entityId as string,
              data: { name: "X" },
            },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.error).toBeDefined();
    });
  });

  // ── entity_record_delete ──────────────────────────────────────

  describe("entity_record_delete", () => {
    it("soft-deletes record — deleted timestamp set, invisible to queries", async () => {
      const s = await seed(db);
      const createTool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );
      const created = (await createTool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "Alice" } },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;
      const recordId = (created.items as any[])[0].entityId as string;

      const deleteTool = new EntityRecordDeleteTool().build(
        s.stationId,
        s.userId
      );
      const result = (await deleteTool.execute!(
        {
          items: [
            {
              connectorEntityId: s.connectorEntityId,
              entityRecordId: recordId,
            },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.success).toBe(true);

      // Verify deleted timestamp is set (raw query to bypass soft-delete filter)
      const rows = await db
        .select()
        .from(entityRecords)
        .where(eq(entityRecords.id, recordId));
      // soft-delete aware findMany won't return it, but raw select will
      // We need to check the row has a deleted timestamp
      expect(rows.length).toBeLessThanOrEqual(1);
      if (rows.length === 1) {
        expect(rows[0].deleted).not.toBeNull();
      }
    });
  });

  describe("a deleted record's key (#1442)", () => {
    it("entity_record_create adds a new record under it", async () => {
      const s = await seed(db);
      const createTool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );
      const create = async () =>
        (await createTool.execute!(
          {
            items: [
              {
                connectorEntityId: s.connectorEntityId,
                sourceId: "k-2",
                data: { name: "Alice" },
              },
            ],
          },
          toolOpts
        )) as Record<string, unknown>;
      const first = await create();
      const deletedId = (first.items as any[])[0].entityId as string;
      const deleteTool = new EntityRecordDeleteTool().build(
        s.stationId,
        s.userId
      );
      const deleted = (await deleteTool.execute!(
        {
          items: [
            {
              connectorEntityId: s.connectorEntityId,
              entityRecordId: deletedId,
            },
          ],
        },
        toolOpts
      )) as Record<string, unknown>;
      expect(deleted.success).toBe(true);

      const again = await create();
      expect(again.success).toBe(true);
      const newId = (again.items as any[])[0].entityId as string;
      expect(newId).not.toBe(deletedId);

      const rows = await db
        .select({ id: entityRecords.id, deleted: entityRecords.deleted })
        .from(entityRecords)
        .where(eq(entityRecords.connectorEntityId, s.connectorEntityId));
      expect(rows.filter((r) => r.deleted == null).map((r) => r.id)).toEqual([
        newId,
      ]);
      expect(rows.find((r) => r.id === deletedId)?.deleted).not.toBeNull();
    });
  });

  // ── connector_entity_delete ───────────────────────────────────

  describe("connector_entity_delete", () => {
    it("cascade deletes all dependents in transaction", async () => {
      const s = await seed(db);
      // Create a record so cascades have something to delete
      const createTool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );
      await createTool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "Alice" } },
          ],
        },
        toolOpts
      );

      const tool = new ConnectorEntityDeleteTool().build(s.stationId, s.userId);
      const result = (await tool.execute!(
        { items: [{ connectorEntityId: s.connectorEntityId }] },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.success).toBe(true);
      const firstItem = (result.items as any[])[0];
      expect(firstItem.summary?.cascaded).toBeDefined();
    });

    it("blocks when external references exist — nothing deleted", async () => {
      const s = await seed(db);

      // Create a second entity with a field mapping referencing the first entity's key
      const entity2 = createConnEntity(s.organizationId, s.connectorInstanceId);
      await db.insert(connectorEntities).values(entity2 as never);

      // Get the first entity's key
      const [firstEntity] = await db
        .select()
        .from(connectorEntities)
        .where(eq(connectorEntities.id, s.connectorEntityId));

      const refColDef = createColumnDef(s.organizationId, "ref_col", "string");
      await db.insert(columnDefinitions).values(refColDef as never);

      const refMapping = {
        ...createFieldMapping(
          s.organizationId,
          entity2.id,
          refColDef.id,
          "ref_field"
        ),
        refEntityKey: firstEntity.key,
        refNormalizedKey: "name",
      };
      await db.insert(fieldMappings).values(refMapping as never);

      const tool = new ConnectorEntityDeleteTool().build(s.stationId, s.userId);
      const result = (await tool.execute!(
        { items: [{ connectorEntityId: s.connectorEntityId }] },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.error).toBeDefined();

      // Entity should still exist
      const [entity] = await db
        .select()
        .from(connectorEntities)
        .where(eq(connectorEntities.id, s.connectorEntityId));
      expect(entity).toBeDefined();
      expect(entity.deleted).toBeNull();
    });
  });

  // ── field_mapping_delete ──────────────────────────────────────

  describe("field_mapping_delete", () => {
    it("blocks when entity has records — error with record count", async () => {
      const s = await seed(db);
      // Create a record so the entity has records
      const createTool = new EntityRecordCreateTool().build(
        s.stationId,
        s.organizationId,
        s.userId,
        null
      );
      await createTool.execute!(
        {
          items: [
            { connectorEntityId: s.connectorEntityId, data: { name: "Alice" } },
          ],
        },
        toolOpts
      );

      const tool = new FieldMappingDeleteTool().build(
        s.stationId,
        s.organizationId,
        s.userId
      );
      const result = (await tool.execute!(
        { items: [{ fieldMappingId: s.fieldMappingId }] },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.error).toBeDefined();
      const failureErrors = ((result.failures ?? []) as any[])
        .map((f: any) => f.error)
        .join(" ");
      expect(failureErrors).toContain("record");
    });

    it("succeeds and cascades when entity has no records", async () => {
      const s = await seed(db);

      const tool = new FieldMappingDeleteTool().build(
        s.stationId,
        s.organizationId,
        s.userId
      );
      const result = (await tool.execute!(
        { items: [{ fieldMappingId: s.fieldMappingId }] },
        toolOpts
      )) as Record<string, unknown>;

      expect(result.success).toBe(true);
    });
  });
});
