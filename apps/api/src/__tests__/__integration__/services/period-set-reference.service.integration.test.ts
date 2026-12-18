/**
 * #1350: the period-set reference registry, the seam #1370's period
 * functions and #1351's as-of reads register through.
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { PeriodSetReferenceService } from "../../../services/period-set-reference.service.js";
import type { PermissionSet } from "../../../services/permission-set.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../utils/application.util.js";

type Db = ReturnType<typeof drizzle>;

const GOAL = {
  kind: "listed",
  periods: [{ name: "Spring", start: "2025-03-01", end: "2025-05-31" }],
};

/** A permission set that reads only the objects in `readable`. */
const reads = (readable: string[]) =>
  ({
    can: (_action: string, object?: { id?: string }) =>
      !!object?.id && readable.includes(object.id),
  }) as unknown as PermissionSet;

describe("PeriodSetReferenceService (#1350)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let client!: DbClient;
  let orgId: string;
  let userId: string;

  const base = () => ({
    id: generateId(),
    created: Date.now(),
    createdBy: userId,
  });
  const seedSet = async (key: string) => {
    const row = {
      ...base(),
      organizationId: orgId,
      key,
      name: key,
      kind: "listed",
      definition: GOAL,
    };
    await db.insert(schema.periodSets).values(row as never);
    return row.id;
  };
  const seedPin = async (name: string) => {
    const station = { ...base(), organizationId: orgId, name: "Station" };
    await db.insert(schema.stations).values(station as never);
    const portal = {
      ...base(),
      organizationId: orgId,
      stationId: station.id,
      name: "Portal",
    };
    await db.insert(schema.portals).values(portal as never);
    const pin = {
      ...base(),
      organizationId: orgId,
      stationId: station.id,
      portalId: portal.id,
      name,
      type: "text",
      content: {},
      definerPrincipalType: "user",
      definerPrincipalId: userId,
    };
    await db.insert(schema.portalResults).values(pin as never);
    return pin.id;
  };
  const referenced = async (setId: string) =>
    db
      .select()
      .from(schema.periodSetReferences)
      .where(eq(schema.periodSetReferences.periodSetId, setId));

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    client = db as unknown as DbClient;
    await teardownOrg(db);
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    orgId = org.id;
    userId = user.id;
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("records the sets a referrer names, ignoring built-ins and returning unknown keys", async () => {
    const goal = await seedSet("goal");
    const result = await PeriodSetReferenceService.replaceForReferrer(
      orgId,
      "pin",
      "pin-1",
      ["goal", "goal", "calendar_quarter", "fiscal_year", "nope"],
      client
    );
    expect(result).toEqual({ unknownKeys: ["nope"] });
    expect(await referenced(goal)).toHaveLength(1);
  });

  it("replaces what a referrer used, idempotently", async () => {
    const a = await seedSet("a");
    const b = await seedSet("b");
    await PeriodSetReferenceService.replaceForReferrer(
      orgId,
      "pin",
      "pin-1",
      ["a"],
      client
    );
    await PeriodSetReferenceService.replaceForReferrer(
      orgId,
      "pin",
      "pin-1",
      ["b"],
      client
    );
    await PeriodSetReferenceService.replaceForReferrer(
      orgId,
      "pin",
      "pin-1",
      ["b"],
      client
    );
    expect(await referenced(a)).toHaveLength(0);
    expect(await referenced(b)).toHaveLength(1);
  });

  it("forgets a removed referrer", async () => {
    const a = await seedSet("a");
    await PeriodSetReferenceService.replaceForReferrer(
      orgId,
      "curated_view",
      "v-1",
      ["a"],
      client
    );
    await PeriodSetReferenceService.removeForReferrer(
      orgId,
      "curated_view",
      "v-1",
      client
    );
    expect(await referenced(a)).toHaveLength(0);
  });

  it("doesn't resolve another org's keys", async () => {
    const other = createOrganization(userId);
    await db.insert(schema.organizations).values(other as never);
    await db.insert(schema.periodSets).values({
      ...base(),
      organizationId: other.id,
      key: "theirs",
      name: "Theirs",
      kind: "listed",
      definition: GOAL,
    } as never);
    const result = await PeriodSetReferenceService.replaceForReferrer(
      orgId,
      "pin",
      "pin-1",
      ["theirs"],
      client
    );
    expect(result.unknownKeys).toEqual(["theirs"]);
  });

  it("names readable referrers, counts the rest and skips ones that are gone", async () => {
    const goal = await seedSet("goal");
    const seen = await seedPin("Revenue by quarter");
    const hidden = await seedPin("Someone else's pin");
    const follower = await seedSet("follower");
    for (const [type, id] of [
      ["pin", seen],
      ["pin", hidden],
      ["pin", "deleted-pin"],
      ["period_set", follower],
    ] as const) {
      await PeriodSetReferenceService.replaceForReferrer(
        orgId,
        type,
        id,
        ["goal"],
        client
      );
    }
    const details = await PeriodSetReferenceService.referrersOf(
      orgId,
      goal,
      reads([seen]),
      client
    );
    expect(details).toEqual({
      referrers: [
        { type: "pin", id: seen, name: "Revenue by quarter" },
        { type: "period_set", id: follower, name: "follower" },
      ],
      hiddenCount: 1,
    });
  });
});
