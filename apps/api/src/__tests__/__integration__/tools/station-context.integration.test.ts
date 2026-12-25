/**
 * Integration tests for `station_context`'s #1050 sections against the test
 * database: `organization` names the org and its plan, and `status` reports a
 * station's records as they land. #1436: an entity reached only through an
 * attached view is described like one under an attached connector.
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApplicationService } from "../../../services/application.service.js";
import { DemoSeedService } from "../../../services/demo-seed.service.js";
import { SeedService } from "../../../services/seed.service.js";
import { StationContextTool } from "../../../tools/station-context.tool.js";
import {
  createUser,
  generateId,
  teardownOrg,
} from "../utils/application.util.js";

type Out = {
  organization: { name: string; plan: { slug: string; displayName: string } };
  status: { situation: string; hasRecords: boolean };
  entities?: Array<{
    key: string;
    connectorInstanceId: string;
    connectorInstanceName: string | null;
    columns: unknown[];
  }>;
  connectorInstances?: Array<{ id: string; name: string }>;
};

async function run(
  stationId: string,
  organizationId: string,
  userId: string
): Promise<Out> {
  const t = new StationContextTool().build(stationId, organizationId, userId);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the AI SDK tool's execute signature isn't exported in a usable form
  return (await (t as any).execute(
    {},
    {
      toolCallId: "t",
      messages: [],
      abortSignal: new AbortController().signal,
    }
  )) as Out;
}

describe("station_context (integration, #1050)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db as ReturnType<typeof drizzle>);
    await new SeedService().seedConnectorDefinitions(db);
  });

  afterEach(async () => {
    await teardownOrg(db as ReturnType<typeof drizzle>);
    await connection.end();
  });

  it("reports the organization, and whether the station has records as they land", async () => {
    const owner = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(owner as never);
    const name = `Status ${generateId()}`;
    const { organizationId, stationId } =
      await ApplicationService.createDemoOrganization({
        ownerEmail: owner.email,
        name,
        tier: "standard",
      });

    const before = await run(stationId, organizationId, owner.id);
    expect(before.organization).toEqual({
      name,
      plan: { slug: "standard", displayName: expect.any(String) },
    });
    expect(before.status.hasRecords).toBe(false);

    await DemoSeedService.seed({ orgId: organizationId, stationId, rows: 0 });

    const after = await run(stationId, organizationId, owner.id);
    expect(after.status.hasRecords).toBe(true);
  }, 90000);
  it("describes an entity reached only through an attached view (#1436)", async () => {
    const owner = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(owner as never);
    const { organizationId, stationId } =
      await ApplicationService.createDemoOrganization({
        ownerEmail: owner.email,
        name: `View only ${generateId()}`,
        tier: "standard",
      });
    await DemoSeedService.seed({ orgId: organizationId, stationId, rows: 0 });

    // Detach every connector, keeping the station's curated views.
    await db
      .update(schema.stationInstances)
      .set({ deleted: Date.now(), deletedBy: owner.id } as never)
      .where(eq(schema.stationInstances.stationId, stationId));

    const out = await run(stationId, organizationId, owner.id);

    expect(out.entities?.length).toBeGreaterThan(0);
    for (const entity of out.entities ?? []) {
      expect(entity.columns.length).toBeGreaterThan(0);
      expect(entity.connectorInstanceId).not.toBe("");
      expect(entity.connectorInstanceName).toEqual(expect.any(String));
      expect(out.connectorInstances?.map((c) => c.id)).toContain(
        entity.connectorInstanceId
      );
    }
    expect(out.status.hasRecords).toBe(true);
  }, 90000);
});
