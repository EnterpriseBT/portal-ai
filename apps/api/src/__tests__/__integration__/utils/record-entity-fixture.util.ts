import type { drizzle } from "drizzle-orm/postgres-js";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { wideTableRepo } from "../../../db/repositories/wide-table.repository.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import {
  buildMappingsForProjection,
  projectToWideRow,
} from "../../../services/wide-table-projection.util.js";
import {
  createOrganizationUser,
  createUser,
  generateId,
  seedUserAndOrg,
} from "./application.util.js";

type Db = ReturnType<typeof drizzle>;

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  columnDefinitions,
  fieldMappings,
  entityRecords,
} = schema;

const audit = () => ({
  created: Date.now(),
  createdBy: "SYSTEM_TEST",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});

export interface RecordEntityFixture {
  userId: string;
  organizationId: string;
  connectorEntityId: string;
  connectorInstanceId: string;
  /** Inserts records (raw `data` = `normalizedData`) and their wide rows. */
  insertRecords: (
    rows: Array<{
      data: Record<string, unknown>;
      isValid?: boolean;
      created?: number;
    }>
  ) => Promise<string[]>;
}

/**
 * #1304: a writable entity with two string columns, `label` (required) and
 * `region`, its wide table reconciled, for the record batch writer, the record
 * filter and the bulk-action job.
 */
export async function seedRecordEntity(
  db: Db,
  auth0Id: string,
  /** Adds an optional geometry column, `location`; and (#1349) an optional
   *  number column, `amount`, with the given decimal places (null: exact). */
  opts: { geometry?: boolean; amountScale?: number | null } = {}
): Promise<RecordEntityFixture> {
  const { userId, organizationId } = await seedUserAndOrg(db, auth0Id);
  const defId = generateId();
  await db.insert(connectorDefinitions).values({
    id: defId,
    slug: `slug-${defId}`,
    display: "Test Connector",
    category: "crm",
    authType: "oauth2",
    configSchema: null,
    capabilityFlags: { sync: true, read: true, write: true },
    isActive: true,
    version: "1.0.0",
    ...audit(),
  } as never);
  const instId = generateId();
  await db.insert(connectorInstances).values({
    id: instId,
    connectorDefinitionId: defId,
    organizationId,
    name: "Test Instance",
    status: "active",
    config: null,
    credentials: null,
    lastSyncAt: null,
    lastErrorMessage: null,
    enabledCapabilityFlags: { read: true, write: true },
    ...audit(),
  } as never);
  const connectorEntityId = generateId();
  await db.insert(connectorEntities).values({
    id: connectorEntityId,
    organizationId,
    connectorInstanceId: instId,
    key: `bulk_${generateId().replace(/-/g, "").slice(0, 8)}`,
    label: "Bulk",
    ...audit(),
  } as never);
  const columns: Array<
    readonly [string, boolean, "string" | "geometry" | "number"]
  > = [
    ["label", true, "string"],
    ["region", false, "string"],
    ...(opts.geometry ? [["location", false, "geometry"] as const] : []),
    ...(opts.amountScale !== undefined
      ? [["amount", false, "number"] as const]
      : []),
  ];
  for (const [key, required, type] of columns) {
    const colId = generateId();
    await db.insert(columnDefinitions).values({
      id: colId,
      organizationId,
      key: `${key}_${generateId().replace(/-/g, "").slice(0, 8)}`,
      label: key,
      type,
      description: null,
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
      ...(type === "number" ? { scale: opts.amountScale ?? null } : {}),
      ...audit(),
    } as never);
    await db.insert(fieldMappings).values({
      id: generateId(),
      organizationId,
      connectorEntityId,
      columnDefinitionId: colId,
      sourceField: key,
      isPrimaryKey: false,
      normalizedKey: key,
      required,
      defaultValue: null,
      format: null,
      enumValues: null,
      ...audit(),
    } as never);
  }
  const client = db as unknown as DbClient;
  wideTableStatementCache.clear();
  await wideTableReconcilerService.reconcileEntity(connectorEntityId, client);

  const insertRecords: RecordEntityFixture["insertRecords"] = async (rows) => {
    const records = rows.map((r) => ({
      id: generateId(),
      organizationId,
      connectorEntityId,
      data: r.data,
      normalizedData: r.data,
      sourceId: generateId(),
      checksum: generateId().slice(0, 16),
      syncedAt: Date.now(),
      validationErrors: null,
      isValid: r.isValid ?? true,
      ...audit(),
      ...(r.created !== undefined ? { created: r.created } : {}),
      createdBy: userId,
    }));
    await db.insert(entityRecords).values(records as never);
    const stmt = await wideTableStatementCache.get(connectorEntityId, client);
    const mappings = buildMappingsForProjection(stmt.columns);
    await wideTableRepo.upsertMany(
      connectorEntityId,
      records.map((r) =>
        projectToWideRow(
          {
            id: r.id,
            organizationId,
            sourceId: r.sourceId,
            syncedAt: r.syncedAt,
            isValid: r.isValid,
            normalizedData: r.normalizedData,
          },
          mappings
        )
      ),
      client
    );
    return records.map((r) => r.id);
  };

  return {
    userId,
    organizationId,
    connectorEntityId,
    connectorInstanceId: instId,
    insertRecords,
  };
}

/** Adds a user to the org as a plain member and returns their id. */
export async function addOrgMember(
  db: Db,
  organizationId: string,
  role: "member" | "admin" | "owner" = "member"
): Promise<string> {
  const user = createUser(`auth0|${generateId()}`);
  await db.insert(schema.users).values(user as never);
  await db
    .insert(schema.organizationUsers)
    .values(createOrganizationUser(organizationId, user.id, { role }) as never);
  return user.id;
}
