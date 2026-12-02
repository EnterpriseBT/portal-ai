import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

/**
 * #1171: station and pin deletes soft-deleted the object but left its share
 * grants in permission_grants, and an org reset hard-deleted stations and pins
 * without their grants. 0146 hard-deletes every live station or pin grant
 * whose object isn't a live row of its org: soft-deleted or gone. Grants on
 * live objects, grants of other types, class-level grants and grant rows
 * already soft-deleted are left alone.
 */
describe("0146 delete-orphaned-share-grants (#1171)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let orgId: string;
  let userId: string;

  const migration = readFileSync(
    join(process.cwd(), "drizzle/0146_delete-orphaned-share-grants.sql"),
    "utf8"
  );
  const runMigration = async () => {
    for (const statement of migration.split("--> statement-breakpoint")) {
      await connection.unsafe(statement);
    }
  };

  async function station(deleted: boolean) {
    const id = generateId();
    await db.insert(schema.stations).values({
      id,
      organizationId: orgId,
      name: `Station ${id.slice(0, 8)}`,
      description: null,
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: deleted ? Date.now() : null,
      deletedBy: deleted ? userId : null,
    } as never);
    return id;
  }

  async function pin(stationId: string, deleted: boolean) {
    const id = generateId();
    await db.insert(schema.portalResults).values({
      id,
      organizationId: orgId,
      stationId,
      portalId: null,
      name: `Pin ${id.slice(0, 8)}`,
      type: "text",
      content: { value: "hello" },
      created: Date.now(),
      createdBy: userId,
      definerPrincipalType: "user",
      definerPrincipalId: userId,
      updated: null,
      updatedBy: null,
      deleted: deleted ? Date.now() : null,
      deletedBy: deleted ? userId : null,
    } as never);
    return id;
  }

  async function grant(
    resourceType: "station" | "pin" | "curated_view",
    resourceId: string | null,
    opts: { deleted?: boolean } = {}
  ) {
    const id = generateId();
    await db.insert(schema.permissionGrants).values({
      id,
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: opts.deleted ? Date.now() : null,
      deletedBy: opts.deleted ? userId : null,
      organizationId: orgId,
      // A team share's principal, as GrantService.granteePrincipal writes it.
      principalType: "role",
      principalId: `sysrole:${orgId}:member`,
      effect: "allow",
      verb: "read",
      resourceType,
      resourceId,
      condition: null,
      conditionParam: null,
    } as never);
    return id;
  }

  const remaining = async () =>
    (await db.select().from(schema.permissionGrants)).map((g) => g.id).sort();

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
    ({ organizationId: orgId, userId } = await seedUserAndOrg(
      db,
      "auth0|delete-orphaned-share-grants"
    ));
  });

  afterEach(async () => {
    await connection.end();
  });

  it("deletes the grants of deleted stations and pins, and nothing else", async () => {
    const goneStation = await station(true);
    const liveStation = await station(false);
    const gonePin = await pin(liveStation, true);
    const livePin = await pin(liveStation, false);

    await grant("station", goneStation);
    await grant("station", goneStation);
    await grant("pin", gonePin);
    const keptStation = await grant("station", liveStation);
    const keptPin = await grant("pin", livePin);
    // A grant whose type doesn't match the deleted row's table is kept: a
    // curated_view grant naming a deleted station's id isn't that station's.
    const keptOtherType = await grant("curated_view", goneStation);

    await runMigration();
    // Idempotent: nothing is left for a second run to match.
    await runMigration();

    expect(await remaining()).toEqual(
      [keptStation, keptPin, keptOtherType].sort()
    );
  });

  // An org reset hard-deleted stations and pins and left their grants, so
  // there is no row to find deleted: the grant's id names nothing.
  it("deletes grants whose station or pin row is gone altogether", async () => {
    const kept = await grant("station", await station(false));
    await grant("station", generateId());
    await grant("pin", generateId());

    await runMigration();

    expect(await remaining()).toEqual([kept]);
  });

  // The routes' sweep takes live grant rows only (hardDeleteByResources), and
  // a grant with no resource id is class-level, naming no object.
  it("leaves soft-deleted grant rows and class-level grants alone", async () => {
    const goneStation = await station(true);
    const softDeleted = await grant("station", goneStation, { deleted: true });
    const classLevel = await grant("station", null);
    await grant("station", goneStation);

    await runMigration();

    expect(await remaining()).toEqual([softDeleted, classLevel].sort());
  });
});
