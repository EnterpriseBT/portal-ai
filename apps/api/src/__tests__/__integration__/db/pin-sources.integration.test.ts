/**
 * #1389: a pin has exactly one source, enforced by the database
 * (`portal_results_one_source_chk`): a station (a pin of a portal result), a
 * curated view or a connector entity (a pin made from the source's page).
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

type Db = ReturnType<typeof drizzle>;

const audit = () => ({
  created: Date.now(),
  createdBy: "SYSTEM_TEST",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});

/** A station, an entity (with its definition and instance) and a view. */
async function seedSources(db: Db, organizationId: string) {
  const stationId = generateId();
  await db.insert(schema.stations).values({
    ...audit(),
    id: stationId,
    organizationId,
    name: "s",
  } as never);

  const definitionId = generateId();
  await db.insert(schema.connectorDefinitions).values({
    ...audit(),
    id: definitionId,
    slug: `pin-sources-${definitionId.slice(0, 8)}`,
    display: "Pin sources",
    category: "file",
    authType: "none",
    configSchema: {},
    capabilityFlags: { read: true },
    isActive: true,
    version: "1.0.0",
  } as never);
  const instanceId = generateId();
  await db.insert(schema.connectorInstances).values({
    ...audit(),
    id: instanceId,
    organizationId,
    connectorDefinitionId: definitionId,
    name: "i",
    status: "active",
    enabledCapabilityFlags: { read: true },
    config: null,
    credentials: null,
  } as never);
  const connectorEntityId = generateId();
  await db.insert(schema.connectorEntities).values({
    ...audit(),
    id: connectorEntityId,
    organizationId,
    connectorInstanceId: instanceId,
    key: `invoices_${connectorEntityId.slice(0, 8)}`,
    label: "Invoices",
  } as never);
  const curatedViewId = generateId();
  await db.insert(schema.curatedViews).values({
    ...audit(),
    id: curatedViewId,
    organizationId,
    connectorEntityId,
    key: `paid_${curatedViewId.slice(0, 8)}`,
    label: "Paid invoices",
    description: null,
    filter: null,
  } as never);
  return { stationId, connectorEntityId, curatedViewId, definitionId };
}

/** The Postgres error under Drizzle's wrapper. */
async function pgError(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    const cause = (
      err as { cause?: { code?: string; constraint_name?: string } }
    ).cause;
    return { code: cause?.code, constraint: cause?.constraint_name };
  }
  throw new Error("expected the insert to be refused");
}

describe("portal_results one source (#1389)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let organizationId: string;
  let userId: string;
  let sources: Awaited<ReturnType<typeof seedSources>>;

  const pin = (source: {
    stationId?: string | null;
    curatedViewId?: string | null;
    connectorEntityId?: string | null;
  }) =>
    db.insert(schema.portalResults).values({
      ...audit(),
      id: generateId(),
      organizationId,
      stationId: source.stationId ?? null,
      curatedViewId: source.curatedViewId ?? null,
      connectorEntityId: source.connectorEntityId ?? null,
      portalId: null,
      messageId: null,
      blockIndex: null,
      name: "pin",
      type: "data-table",
      content: {},
      definerPrincipalType: "user",
      definerPrincipalId: userId,
      createdBy: userId,
    });

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set — setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
    ({ organizationId, userId } = await seedUserAndOrg(
      db,
      `auth0|${generateId()}`
    ));
    sources = await seedSources(db, organizationId);
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("accepts each single source", async () => {
    await pin({ stationId: sources.stationId });
    await pin({ curatedViewId: sources.curatedViewId });
    await pin({ connectorEntityId: sources.connectorEntityId });
  });

  it("refuses a pin with no source", async () => {
    expect(await pgError(() => pin({}))).toEqual({
      code: "23514",
      constraint: "portal_results_one_source_chk",
    });
  });

  it("refuses a pin with two sources", async () => {
    expect(
      await pgError(() =>
        pin({
          stationId: sources.stationId,
          curatedViewId: sources.curatedViewId,
        })
      )
    ).toEqual({ code: "23514", constraint: "portal_results_one_source_chk" });
    expect(
      await pgError(() =>
        pin({
          curatedViewId: sources.curatedViewId,
          connectorEntityId: sources.connectorEntityId,
        })
      )
    ).toEqual({ code: "23514", constraint: "portal_results_one_source_chk" });
  });

  it("refuses a view or entity that doesn't exist", async () => {
    expect(
      (await pgError(() => pin({ curatedViewId: generateId() }))).code
    ).toBe("23503");
    expect(
      (await pgError(() => pin({ connectorEntityId: generateId() }))).code
    ).toBe("23503");
  });
});
