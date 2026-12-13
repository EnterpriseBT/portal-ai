/**
 * Integration tests for OrganizationAiCredentialsRepository (#1181), against
 * the real Postgres the integration setup provides.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "@jest/globals";
import crypto from "crypto";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import { environment } from "../../../../environment.js";
import { OrganizationAiCredentialsRepository } from "../../../../db/repositories/organization-ai-credentials.repository.js";
import type { DbClient } from "../../../../db/repositories/base.repository.js";
import * as schema from "../../../../db/schema/index.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../../utils/application.util.js";

type Db = ReturnType<typeof drizzle>;

const ANTHROPIC = {
  name: "Prod",
  provider: "anthropic" as const,
  region: null,
  resourceName: null,
  location: null,
  project: null,
  keyHint: "…1234",
};

describe("OrganizationAiCredentialsRepository Integration Tests (#1181)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let repo: OrganizationAiCredentialsRepository;
  let orgId: string;
  let otherOrgId: string;
  let actorId: string;
  let savedKey: string | undefined;

  beforeAll(() => {
    savedKey = environment.ENCRYPTION_KEY;
    environment.ENCRYPTION_KEY ??= crypto.randomBytes(32).toString("base64");
  });
  afterAll(() => {
    environment.ENCRYPTION_KEY = savedKey;
  });

  async function seedOrg(): Promise<{ orgId: string; userId: string }> {
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    return { orgId: org.id, userId: user.id };
  }

  const create = (organizationId = orgId, name = "Prod") =>
    repo.createWithSecrets(
      organizationId,
      { ...ANTHROPIC, name },
      { apiKey: "sk-ant-secret-1234" },
      actorId,
      db as unknown as DbClient
    );

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    repo = new OrganizationAiCredentialsRepository();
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

  it("stores the secret encrypted and returns it only through findForCall", async () => {
    const row = await create();
    expect(row).not.toHaveProperty("secrets");
    const [stored] = await db
      .select()
      .from(schema.organizationAiCredentials)
      .where(eq(schema.organizationAiCredentials.id, row.id));
    expect(stored!.secrets).not.toContain("sk-ant-secret-1234");
    expect(JSON.parse(stored!.secrets).aad).toBe(true);

    const forCall = await repo.findForCall(orgId, row.id);
    expect(forCall?.secrets).toEqual({ apiKey: "sk-ant-secret-1234" });
    // Another org's id lookup finds nothing.
    expect(await repo.findForCall(otherOrgId, row.id)).toBeNull();
  });

  it("refuses a blob copied to another org's row (AAD binds org and id)", async () => {
    const victim = await create();
    const attacker = await create(otherOrgId, "Mine");
    const [stolen] = await db
      .select()
      .from(schema.organizationAiCredentials)
      .where(eq(schema.organizationAiCredentials.id, victim.id));
    await db
      .update(schema.organizationAiCredentials)
      .set({ secrets: stolen!.secrets })
      .where(eq(schema.organizationAiCredentials.id, attacker.id));

    const forCall = await repo.findForCall(otherOrgId, attacker.id);
    expect(forCall).not.toBeNull();
    expect(forCall!.secrets).toBeNull();
  });

  it("lists a poison row as rejected/undecryptable and the rest normally, with usedBy", async () => {
    const good = await create(orgId, "Good");
    const poison = await create(orgId, "Poison");
    await db
      .update(schema.organizationAiCredentials)
      .set({ secrets: "not a blob" })
      .where(eq(schema.organizationAiCredentials.id, poison.id));
    await db.insert(schema.organizationAiModels).values({
      id: generateId(),
      created: Date.now(),
      createdBy: actorId,
      organizationId: orgId,
      role: "agent",
      modelId: "claude-sonnet-4-6",
      account: "org",
      credentialId: good.id,
    } as never);

    const list = await repo.findByOrganizationId(orgId);
    const byName = Object.fromEntries(list.map((c) => [c.name, c]));
    expect(byName.Good).toMatchObject({
      status: "active",
      rejectedReason: null,
      usedBy: ["agent"],
    });
    expect(byName.Poison).toMatchObject({
      status: "rejected",
      rejectedReason: "undecryptable",
      usedBy: [],
    });
    expect(await repo.findByOrganizationId(otherOrgId)).toEqual([]);
  });

  it("markRejected ignores a stale version; Replace bumps the version and clears the rejection", async () => {
    const row = await create();
    await repo.replaceSecrets(
      orgId,
      row.id,
      { apiKey: "sk-ant-new-5678" },
      { ...ANTHROPIC, keyHint: "…5678" },
      actorId,
      db as unknown as DbClient
    );
    // A rejection from a call made on version 1 lands after the Replace.
    await repo.markRejected(orgId, row.id, 1, "invalid_key");
    let forCall = await repo.findForCall(orgId, row.id);
    expect(forCall!.row).toMatchObject({ version: 2, status: "active" });
    expect(forCall!.secrets).toEqual({ apiKey: "sk-ant-new-5678" });

    await repo.markRejected(orgId, row.id, 2, "out_of_credit");
    forCall = await repo.findForCall(orgId, row.id);
    expect(forCall!.row).toMatchObject({
      status: "rejected",
      rejectedReason: "out_of_credit",
    });
    expect(forCall!.row.rejectedAt).toEqual(expect.any(Number));

    const replaced = await repo.replaceSecrets(
      orgId,
      row.id,
      { apiKey: "sk-ant-third-9012" },
      { ...ANTHROPIC, keyHint: "…9012" },
      actorId,
      db as unknown as DbClient
    );
    expect(replaced).toMatchObject({
      version: 3,
      status: "active",
      rejectedReason: null,
      rejectedAt: null,
      keyHint: "…9012",
    });
  });

  it("holds the FK and the live-row account check; delete clears tombstones first", async () => {
    const row = await create();
    const selection = (overrides: Record<string, unknown>) =>
      db.insert(schema.organizationAiModels).values({
        id: generateId(),
        created: Date.now(),
        createdBy: actorId,
        organizationId: orgId,
        role: "agent",
        modelId: "claude-sonnet-4-6",
        ...overrides,
      } as never);

    // The org account needs a credential, and the platform refuses one.
    await expect(selection({ account: "org" })).rejects.toThrow();
    await expect(
      selection({ account: "platform", credentialId: row.id })
    ).rejects.toThrow();
    // A credential that doesn't exist.
    await expect(
      selection({ account: "org", credentialId: generateId() })
    ).rejects.toThrow();

    // A tombstoned selection still naming the credential doesn't block its
    // delete.
    await selection({
      account: "org",
      credentialId: row.id,
      deleted: Date.now(),
      deletedBy: actorId,
    });
    await repo.hardDeleteForOrg(orgId, row.id, db as unknown as DbClient);
    expect(await repo.findForCall(orgId, row.id)).toBeNull();

    // Another org's delete touches nothing.
    const other = await create(otherOrgId, "Theirs");
    await repo.hardDeleteForOrg(orgId, other.id, db as unknown as DbClient);
    expect(await repo.findForCall(otherOrgId, other.id)).not.toBeNull();
  });

  it("enforces a unique name per org, not across orgs, and counts per org", async () => {
    await create(orgId, "Prod");
    await expect(create(orgId, "Prod")).rejects.toThrow();
    await create(otherOrgId, "Prod");
    expect(await repo.countForOrganization(orgId)).toBe(1);
  });
});
