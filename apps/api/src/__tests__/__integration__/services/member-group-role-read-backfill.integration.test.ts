import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, inArray } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { SeedService } from "../../../services/seed.service.js";
import { PermissionService } from "../../../services/permission.service.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../utils/application.util.js";

/**
 * #845: members read every group and role by default (the seed for a new org,
 * migration 0154 for an existing one), so they can share with any of them.
 */
describe("member read group / role seed + 0154 backfill (#845)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let orgId: string;

  const d = () => db as ReturnType<typeof drizzle>;
  const memberReads = () =>
    d()
      .select({
        id: schema.permissionStatements.id,
        resourceType: schema.permissionStatements.resourceType,
        resourceId: schema.permissionStatements.resourceId,
        condition: schema.permissionStatements.condition,
      })
      .from(schema.permissionStatements)
      .where(
        and(
          eq(schema.permissionStatements.organizationId, orgId),
          eq(
            schema.permissionStatements.policyId,
            `syspol:${orgId}:MemberAccess`
          ),
          eq(schema.permissionStatements.verb, "read"),
          inArray(schema.permissionStatements.resourceType, ["group", "role"])
        )
      );

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(d());
    const owner = createUser(`auth0|${generateId()}`);
    await d()
      .insert(schema.users)
      .values(owner as never);
    const org = createOrganization(owner.id);
    await d()
      .insert(schema.organizations)
      .values(org as never);
    orgId = org.id;
    await new SeedService().seedRbacSystemPolicies(orgId, db);
  });

  afterEach(async () => {
    await connection.end();
  });

  it("a freshly seeded org lets members read any group and role", async () => {
    const rows = await memberReads();
    expect(rows.map((r) => r.resourceType).sort()).toEqual(["group", "role"]);
    for (const r of rows) {
      expect(r.resourceId).toBeNull();
      expect(r.condition).toBeNull();
    }
    const set = await PermissionService.loadSet({
      userId: "any-member",
      organizationId: orgId,
      roles: ["member"],
    });
    expect(set.can("resource.read", { type: "group", id: "g-1" })).toBe(true);
    expect(set.can("resource.read", { type: "role", id: "r-1" })).toBe(true);
  });

  it("0154 re-inserts them for a pre-existing org with the seed's ids, idempotently", async () => {
    const seeded = (await memberReads()).map((r) => r.id).sort();
    await d()
      .delete(schema.permissionStatements)
      .where(
        inArray(
          schema.permissionStatements.id,
          seeded.length ? seeded : ["none"]
        )
      );
    expect(await memberReads()).toHaveLength(0);

    const migration = readFileSync(
      join(process.cwd(), "drizzle/0154_backfill-member-group-role-read.sql"),
      "utf8"
    );
    // The migration runner supplies the environment's system principal.
    const run = () =>
      connection.begin(async (tx) => {
        await tx`SELECT set_config('portalai.system_id', 'SYSTEM_TEST', true)`;
        await tx.unsafe(migration);
      });
    await run();
    expect((await memberReads()).map((r) => r.id).sort()).toEqual(seeded);

    await run();
    expect(await memberReads()).toHaveLength(2);
  });
});
