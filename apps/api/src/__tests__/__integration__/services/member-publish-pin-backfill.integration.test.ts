import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { readFileSync, readdirSync } from "node:fs";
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
 * #1248: a member may choose whose access their own pins run with (the seed
 * for a new org, the backfill migration for an existing one), as they may
 * share them.
 */
describe("member publish pin seed + backfill (#1248)", () => {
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
          eq(schema.permissionStatements.verb, "publish"),
          eq(schema.permissionStatements.resourceType, "pin")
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

  it("a freshly seeded org lets members publish their own pins only", async () => {
    const rows = await memberReads();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.resourceId).toBeNull();
    expect(rows[0]!.condition).toBe("created_by_caller");
    const set = await PermissionService.loadSet({
      userId: "member-1",
      organizationId: orgId,
      roles: ["member"],
    });
    expect(
      set.can("resource.publish", {
        type: "pin",
        id: "p-1",
        createdBy: "member-1",
      })
    ).toBe(true);
    expect(
      set.can("resource.publish", {
        type: "pin",
        id: "p-2",
        createdBy: "someone-else",
      })
    ).toBe(false);
  });

  it("the backfill re-inserts it for a pre-existing org with the seed's id, idempotently", async () => {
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

    const file = readdirSync(join(process.cwd(), "drizzle")).find((f) =>
      f.endsWith("_backfill-member-publish-pin.sql")
    );
    expect(file).toBeDefined();
    const migration = readFileSync(
      join(process.cwd(), "drizzle", file!),
      "utf8"
    );
    const run = () =>
      connection.begin(async (tx) => {
        await tx`SELECT set_config('portalai.system_id', 'SYSTEM_TEST', true)`;
        await tx.unsafe(migration);
      });
    await run();
    expect((await memberReads()).map((r) => r.id).sort()).toEqual(seeded);

    await run();
    expect(await memberReads()).toHaveLength(1);
  });
});
