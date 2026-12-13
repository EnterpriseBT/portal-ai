/**
 * Integration tests for OrganizationAiModelsRepository (#1179, spec cases
 * 41–44), against the real Postgres the integration setup provides.
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import { OrganizationAiModelsRepository } from "../../../../db/repositories/organization-ai-models.repository.js";
import type { DbClient } from "../../../../db/repositories/base.repository.js";
import * as schema from "../../../../db/schema/index.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../../utils/application.util.js";

type Db = ReturnType<typeof drizzle>;

describe("OrganizationAiModelsRepository Integration Tests", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let repo: OrganizationAiModelsRepository;
  let orgId: string;
  let otherOrgId: string;
  let actorId: string;

  async function seedOrg(): Promise<{ orgId: string; userId: string }> {
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    return { orgId: org.id, userId: user.id };
  }

  async function allRows(organizationId: string) {
    return db
      .select()
      .from(schema.organizationAiModels)
      .where(eq(schema.organizationAiModels.organizationId, organizationId));
  }

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    repo = new OrganizationAiModelsRepository();
    await teardownOrg(db);
    const a = await seedOrg();
    const b = await seedOrg();
    orgId = a.orgId;
    actorId = a.userId;
    otherOrgId = b.orgId;
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("upsert inserts, then updates in place, leaving one live row (case 41)", async () => {
    const first = await repo.upsertForRole(
      orgId,
      "agent",
      { modelId: "model-a", account: "platform" },
      actorId,
      db as DbClient
    );
    expect(first).toMatchObject({
      organizationId: orgId,
      role: "agent",
      modelId: "model-a",
      account: "platform",
      createdBy: actorId,
      deleted: null,
    });

    const second = await repo.upsertForRole(
      orgId,
      "agent",
      { modelId: "model-b", account: "platform" },
      actorId,
      db as DbClient
    );
    expect(second.id).toBe(first.id);
    expect(second.modelId).toBe("model-b");
    expect(second.updatedBy).toBe(actorId);
    expect(second.updated).not.toBeNull();

    const rows = await allRows(orgId);
    expect(rows).toHaveLength(1);
    expect(await repo.findByOrganizationId(orgId, db as DbClient)).toEqual([
      expect.objectContaining({ id: first.id, modelId: "model-b" }),
    ]);
  });

  it("reset soft-deletes, and a later upsert inserts a new live row (case 42)", async () => {
    const first = await repo.upsertForRole(
      orgId,
      "agent",
      { modelId: "model-a", account: "platform" },
      actorId,
      db as DbClient
    );

    expect(await repo.resetRole(orgId, "agent", actorId, db as DbClient)).toBe(
      true
    );
    expect(await repo.findByOrganizationId(orgId, db as DbClient)).toEqual([]);
    // A second reset finds nothing to delete.
    expect(await repo.resetRole(orgId, "agent", actorId, db as DbClient)).toBe(
      false
    );

    const again = await repo.upsertForRole(
      orgId,
      "agent",
      { modelId: "model-c", account: "platform" },
      actorId,
      db as DbClient
    );
    expect(again.id).not.toBe(first.id);

    const rows = await allRows(orgId);
    expect(rows).toHaveLength(2);
    const tombstone = rows.find((r) => r.id === first.id)!;
    expect(tombstone.deleted).not.toBeNull();
    expect(tombstone.deletedBy).toBe(actorId);
    expect(await repo.findByOrganizationId(orgId, db as DbClient)).toEqual([
      expect.objectContaining({ id: again.id, modelId: "model-c" }),
    ]);
  });

  it("keeps two orgs' rows independent (case 43)", async () => {
    await repo.upsertForRole(
      orgId,
      "agent",
      { modelId: "model-a", account: "platform" },
      actorId,
      db as DbClient
    );
    await repo.upsertForRole(
      otherOrgId,
      "agent",
      { modelId: "model-b", account: "platform" },
      actorId,
      db as DbClient
    );
    await repo.resetRole(otherOrgId, "agent", actorId, db as DbClient);

    expect(await repo.findByOrganizationId(orgId, db as DbClient)).toEqual([
      expect.objectContaining({ organizationId: orgId, modelId: "model-a" }),
    ]);
    expect(await repo.findByOrganizationId(otherOrgId, db as DbClient)).toEqual(
      []
    );
  });

  it("refuses a second live row for the same org and role (case 44)", async () => {
    const now = Date.now();
    const row = (id: string, modelId: string) => ({
      id,
      created: now,
      createdBy: actorId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: orgId,
      role: "agent" as const,
      modelId,
      account: "platform" as const,
    });
    await db
      .insert(schema.organizationAiModels)
      .values(row(generateId(), "model-a"));
    await expect(
      db
        .insert(schema.organizationAiModels)
        .values(row(generateId(), "model-b"))
    ).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "23505" }),
    });

    // Concurrent saves for one role converge on one live row.
    await Promise.all(
      ["model-c", "model-d", "model-e"].map((modelId) =>
        repo.upsertForRole(
          orgId,
          "agent",
          { modelId, account: "platform" },
          actorId,
          db as DbClient
        )
      )
    );
    expect(await repo.findByOrganizationId(orgId, db as DbClient)).toHaveLength(
      1
    );
  });
});
