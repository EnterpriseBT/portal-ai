/**
 * Integration tests for the units repository (#1349), against the real
 * Postgres the integration setup provides.
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { UnitsRepository } from "../../../../db/repositories/units.repository.js";
import type { DbClient } from "../../../../db/repositories/base.repository.js";
import * as schema from "../../../../db/schema/index.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../../utils/application.util.js";

type Db = ReturnType<typeof drizzle>;

describe("Units repository Integration Tests (#1349)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let client!: DbClient;
  const repo = new UnitsRepository();
  let orgId: string;
  let otherOrgId: string;
  let userId: string;

  async function seedOrg(): Promise<{ orgId: string; userId: string }> {
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    return { orgId: org.id, userId: user.id };
  }

  const createUnit = (
    key: string,
    label: string,
    opts: { organizationId?: string; deleted?: number } = {}
  ) =>
    repo.create(
      {
        id: generateId(),
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: opts.deleted ?? null,
        deletedBy: opts.deleted ? userId : null,
        organizationId: opts.organizationId ?? orgId,
        key,
        label,
        suffix: key,
      },
      client
    );

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    client = db as unknown as DbClient;
    await teardownOrg(db);
    ({ orgId, userId } = await seedOrg());
    ({ orgId: otherOrgId } = await seedOrg());
  });

  afterEach(async () => {
    await connection.end();
  });

  it("lists only the org's live units, by label", async () => {
    await createUnit("seat", "Seats");
    await createUnit("bed", "Beds");
    await createUnit("old", "Old", { deleted: Date.now() });
    await createUnit("desk", "Desks", { organizationId: otherOrgId });

    const rows = await repo.findByOrganizationId(orgId, client);
    expect(rows.map((r) => r.key)).toEqual(["bed", "seat"]);
    expect(await repo.countByOrganization(orgId, client)).toBe(2);
  });

  it("finds by id and key within the org only", async () => {
    const desk = await createUnit("desk", "Desks");
    expect((await repo.findInOrganization(orgId, desk.id, client))?.key).toBe(
      "desk"
    );
    expect(await repo.findInOrganization(otherOrgId, desk.id, client)).toBe(
      null
    );
    expect((await repo.findByKey(orgId, "desk", client))?.id).toBe(desk.id);
    expect(await repo.findByKey(otherOrgId, "desk", client)).toBe(null);
  });

  it("keeps a key unique among live units, free again once deleted", async () => {
    await createUnit("desk", "Desks", { deleted: Date.now() });
    await createUnit("desk", "Desks");
    await expect(createUnit("desk", "Desks again")).rejects.toThrow();
    await expect(
      createUnit("desk", "Desks", { organizationId: otherOrgId })
    ).resolves.toBeTruthy();
  });
});
