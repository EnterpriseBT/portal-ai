/**
 * #1181: `GET` / `POST /api/organization/ai-credentials`, `PUT` / `DELETE
 * …/:id`. Every route needs `ai_credential.manage`; saving needs the plan's
 * entitlement and the install's BYO policy; a key is tested before it's
 * stored; responses carry a masked hint, never a secret.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "@jest/globals";
import request from "supertest";
import type {
  Request,
  Response as ExpressResponse,
  NextFunction,
} from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  getAiConfig,
  setAiConfigForTesting,
} from "../../../config/ai-catalog.config.js";
import { ProviderRegistry } from "../../../services/ai-providers/provider-registry.js";
import { OrgClientCache } from "../../../services/ai-providers/org-client-cache.js";
import {
  anthropicText,
  stubEndpoint,
  type StubEndpoint,
} from "../../services/ai-providers/stub-endpoint.js";
import {
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";

const OWNER_SUB = "auth0|aic-owner";
const MEMBER_SUB = "auth0|aic-member";
const OTHER_SUB = "auth0|aic-other-owner";
let currentSub = OWNER_SUB;

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: ExpressResponse, next: NextFunction) => {
    req.auth = { payload: { sub: currentSub } } as never;
    next();
  },
}));
jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

const { app } = await import("../../../app.js");
const { environment } = await import("../../../environment.js");

const TEST_TAG = "AI_CREDENTIALS_ROUTER_TEST";
const KEY = "sk-ant-api03-TESTKEY-abcdefgh-9876";
const NEW_KEY = "sk-ant-api03-NEWKEY-ijklmnop-5432";
const BASE = "/api/organization/ai-credentials";

describe("/api/organization/ai-credentials (#1181)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;
  let stub: StubEndpoint;
  let plusTier: string;
  let basicTier: string;
  let status = 200;
  // Runs inside the next provider call: another admin acting mid-test.
  let during: (() => Promise<unknown>) | null = null;

  const create = (body: Record<string, unknown> = {}) =>
    request(app)
      .post(BASE)
      .send({ provider: "anthropic", name: "Prod", apiKey: KEY, ...body });
  const setTier = (orgId: string, tier: string) =>
    db
      .update(schema.organizations)
      .set({ tier })
      .where(eq(schema.organizations.id, orgId));
  const rows = (orgId = fx.orgId) =>
    db
      .select()
      .from(schema.organizationAiCredentials)
      .where(eq(schema.organizationAiCredentials.organizationId, orgId));
  const auditRows = async () => {
    // Audit writes land after the response.
    for (let i = 0; i < 40; i++) {
      const found = await db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.organizationId, fx.orgId),
            sql`${schema.auditLog.action} LIKE 'ai_credential.%'`
          )
        );
      if (found.length >= 3) return found;
      await new Promise((r) => setTimeout(r, 75));
    }
    throw new Error("audit entries never landed");
  };
  const useOnRole = (credentialId: string, role = "agent") =>
    db.insert(schema.organizationAiModels).values({
      id: generateId(),
      created: Date.now(),
      createdBy: TEST_TAG,
      organizationId: fx.orgId,
      role,
      modelId: "claude-sonnet-4-6",
      account: "org",
      credentialId,
    } as never);

  beforeAll(() => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
  });

  afterAll(async () => {
    await teardownOrg(db);
    await db.delete(schema.tiers).where(eq(schema.tiers.createdBy, TEST_TAG));
    await connection.end();
  });

  beforeEach(async () => {
    await teardownOrg(db);
    await db.delete(schema.tiers).where(eq(schema.tiers.createdBy, TEST_TAG));
    fx = await seedTenancyFixture(db, {
      owner: OWNER_SUB,
      member: MEMBER_SUB,
      otherOwner: OTHER_SUB,
    });
    const suffix = generateId().slice(0, 8);
    plusTier = `aic-plus-${suffix}`;
    basicTier = `aic-basic-${suffix}`;
    const tier = (slug: string, byoModelCredentials: boolean) => ({
      id: generateId(),
      created: Date.now(),
      createdBy: TEST_TAG,
      slug,
      displayName: slug,
      byoModelCredentials,
    });
    await db
      .insert(schema.tiers)
      .values([tier(plusTier, true), tier(basicTier, false)] as never);
    await setTier(fx.orgId, plusTier);
    await setTier(fx.otherOrgId, plusTier);
    currentSub = OWNER_SUB;

    setAiConfigForTesting(undefined);
    setAiConfigForTesting({
      ...getAiConfig(),
      byoPolicy: { enabled: true, connectionTypes: ["anthropic", "bedrock"] },
    });
    status = 200;
    during = null;
    stub = stubEndpoint((async () => {
      const run = during;
      during = null;
      await run?.();
      return status === 200
        ? anthropicText("o")
        : new Response(
            JSON.stringify({ error: { message: `invalid x-api-key ${KEY}` } }),
            { status, headers: { "content-type": "application/json" } }
          );
    }) as unknown as Parameters<typeof stubEndpoint>[0]);
    ProviderRegistry.setFetchForTesting(stub.fetch);
    OrgClientCache.clearForTesting();
  });

  afterEach(() => {
    ProviderRegistry.setFetchForTesting(undefined);
    setAiConfigForTesting(undefined);
  });

  it("creates, lists, replaces and deletes, masking the key throughout, with audit entries", async () => {
    const created = await create();
    expect(created.status).toBe(201);
    const credential = created.body.payload.credential;
    expect(credential).toMatchObject({
      name: "Prod",
      provider: "anthropic",
      keyHint: "…9876",
      status: "active",
      usedBy: [],
    });
    expect(stub.requests[0].headers["x-api-key"]).toBe(KEY);

    const list = await request(app).get(BASE);
    expect(list.status).toBe(200);
    expect(list.body.payload).toMatchObject({
      entitled: true,
      providers: ["anthropic", "bedrock"],
      credentials: [{ id: credential.id, keyHint: "…9876" }],
    });

    const replaced = await request(app)
      .put(`${BASE}/${credential.id}`)
      .send({ provider: "anthropic", apiKey: NEW_KEY });
    expect(replaced.status).toBe(200);
    expect(replaced.body.payload.credential).toMatchObject({
      keyHint: "…5432",
      name: "Prod",
    });
    const [stored] = await rows();
    expect(stored.version).toBe(2);

    const removed = await request(app).delete(`${BASE}/${credential.id}`);
    expect(removed.status).toBe(204);
    expect(await rows()).toEqual([]);

    const responses = JSON.stringify([created.body, list.body, replaced.body]);
    expect(responses).not.toContain(KEY);
    expect(responses).not.toContain(NEW_KEY);

    const audit = await auditRows();
    expect(audit.map((a) => a.action).sort()).toEqual([
      "ai_credential.create",
      "ai_credential.delete",
      "ai_credential.replace",
    ]);
    for (const entry of audit) {
      expect(entry.metadata).toEqual({
        credentialId: credential.id,
        name: "Prod",
        provider: "anthropic",
      });
    }
    expect(JSON.stringify(audit)).not.toMatch(/sk-ant|…9876|…5432/);
  });

  it("refuses every route without ai_credential.manage (403)", async () => {
    const own = await create();
    currentSub = MEMBER_SUB;
    for (const res of [
      await request(app).get(BASE),
      await create({ name: "Mine" }),
      await request(app)
        .put(`${BASE}/${own.body.payload.credential.id}`)
        .send({ provider: "anthropic", apiKey: NEW_KEY }),
      await request(app).delete(`${BASE}/${own.body.payload.credential.id}`),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    }
  });

  it("refuses a save on a plan without own accounts, but still lists and deletes", async () => {
    const own = await create();
    await setTier(fx.orgId, basicTier);
    const res = await create({ name: "Another" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_NOT_ENTITLED);
    const list = await request(app).get(BASE);
    expect(list.body.payload).toMatchObject({ entitled: false, providers: [] });
    expect(
      (await request(app).delete(`${BASE}/${own.body.payload.credential.id}`))
        .status
    ).toBe(204);
  });

  it("refuses a provider the install's policy doesn't allow", async () => {
    const res = await create({
      provider: "openai",
      name: "OpenAI",
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_PROVIDER_NOT_ALLOWED);
    expect(res.body.message).toContain("OpenAI");
    expect(stub.requests).toHaveLength(0);
  });

  it("refuses a name the org already uses (409)", async () => {
    await create();
    const res = await create();
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_NAME_TAKEN);
    expect(stub.requests).toHaveLength(1);
  });

  it("refuses the platform account's name, however it's spaced or cased, without calling the provider (409)", async () => {
    for (const name of ["Portals AI", "  portals   ai "]) {
      const res = await create({ name });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_NAME_RESERVED);
      expect(res.body.message).toBe(
        "\"Portals AI\" is the name of the AI account this service provides, so answers on your organization's account couldn't be told apart from it. Choose another name."
      );
    }
    expect(stub.requests).toHaveLength(0);
  });

  it("on a residency install, also refuses the install's own account name, or its default with none", async () => {
    const saved = {
      name: environment.AI_PLATFORM_ACCOUNT_NAME,
      mode: environment.DEPLOY_MODE,
    };
    try {
      environment.AI_PLATFORM_ACCOUNT_NAME = "Acme AI";
      const named = await create({ name: "acme ai" });
      expect(named.status).toBe(409);
      expect(named.body.code).toBe(ApiCode.AI_CREDENTIAL_NAME_RESERVED);
      expect(named.body.message).toContain('"Acme AI"');

      environment.AI_PLATFORM_ACCOUNT_NAME = undefined;
      environment.DEPLOY_MODE = "residency";
      const unnamed = await create({ name: "Your organization's install" });
      expect(unnamed.status).toBe(409);
      expect(unnamed.body.code).toBe(ApiCode.AI_CREDENTIAL_NAME_RESERVED);
    } finally {
      environment.AI_PLATFORM_ACCOUNT_NAME = saved.name;
      environment.DEPLOY_MODE = saved.mode;
    }
    expect(stub.requests).toHaveLength(0);
  });

  it("refuses past the per-org limit without calling the provider", async () => {
    const now = Date.now();
    await db.insert(schema.organizationAiCredentials).values(
      Array.from({ length: 20 }, (_, i) => ({
        id: generateId(),
        created: now,
        createdBy: TEST_TAG,
        organizationId: fx.orgId,
        name: `Key ${i}`,
        provider: "anthropic",
        secrets: "{}",
        keyHint: "…0000",
      })) as never
    );
    const res = await create({ name: "One too many" });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_LIMIT_REACHED);
    expect(stub.requests).toHaveLength(0);
  });

  it("stores nothing when the provider refuses the test, and answers with the fixed cause", async () => {
    status = 401;
    const res = await create();
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_TEST_FAILED);
    expect(res.body.details).toEqual({ cause: "invalid_key" });
    expect(res.body.message).toBe(
      "The provider didn't accept this key. Check that it's correct and still active."
    );
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    expect(await rows()).toEqual([]);
  });

  it("refuses an unknown key and a Vertex file that isn't a key with 400", async () => {
    const extra = await create({ endpoint: "https://evil.example" });
    expect(extra.status).toBe(400);
    expect(extra.body.code).toBe(ApiCode.AI_CREDENTIAL_INVALID_PAYLOAD);

    setAiConfigForTesting({
      ...getAiConfig(),
      byoPolicy: { enabled: true, connectionTypes: ["vertex"] },
    });
    const vertex = await request(app).post(BASE).send({
      provider: "vertex",
      name: "GCP",
      serviceAccountJson: "{}",
      location: "us-central1",
    });
    expect(vertex.status).toBe(400);
    expect(vertex.body.code).toBe(ApiCode.AI_CREDENTIAL_INVALID_PAYLOAD);
  });

  it("refuses to delete a credential a feature runs on, naming the features", async () => {
    const own = await create();
    const id = own.body.payload.credential.id;
    // Assigning a role arrives with selections on the org's account; here
    // the row is written directly.
    await useOnRole(id);
    const res = await request(app).delete(`${BASE}/${id}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_IN_USE);
    expect(res.body.details).toEqual({ roles: ["agent"] });
    expect(await rows()).toHaveLength(1);
    const list = await request(app).get(BASE);
    expect(list.body.payload.credentials[0].usedBy).toEqual(["agent"]);
  });

  it("answers 404 for another org's credential on every by-id route", async () => {
    currentSub = OTHER_SUB;
    const theirs = await create({ name: "Theirs" });
    const id = theirs.body.payload.credential.id;
    currentSub = OWNER_SUB;
    for (const res of [
      await request(app)
        .put(`${BASE}/${id}`)
        .send({ provider: "anthropic", apiKey: NEW_KEY }),
      await request(app).delete(`${BASE}/${id}`),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_NOT_FOUND);
    }
    expect(await rows(fx.otherOrgId)).toHaveLength(1);
  });

  it("Replace refuses a different provider and keeps the old key on a failed test", async () => {
    const own = await create();
    const id = own.body.payload.credential.id;
    const switched = await request(app)
      .put(`${BASE}/${id}`)
      .send({
        provider: "bedrock",
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "x".repeat(20),
        region: "us-east-1",
      });
    expect(switched.status).toBe(400);
    expect(switched.body.code).toBe(ApiCode.AI_CREDENTIAL_INVALID_PAYLOAD);

    status = 429;
    const failed = await request(app)
      .put(`${BASE}/${id}`)
      .send({ provider: "anthropic", apiKey: NEW_KEY });
    expect(failed.status).toBe(422);
    expect(failed.body.details).toEqual({ cause: "rate_limited" });
    const [stored] = await rows();
    expect(stored).toMatchObject({ version: 1, keyHint: "…9876" });
  });

  it("Replace re-tests each feature already on the credential, and saves nothing when one fails", async () => {
    const own = await create();
    const id = own.body.payload.credential.id;
    await useOnRole(id, "agent");
    stub.requests.length = 0;
    status = 404;
    const res = await request(app)
      .put(`${BASE}/${id}`)
      .send({ provider: "anthropic", apiKey: NEW_KEY });
    expect(res.status).toBe(422);
    // The key test is the first refusal; a key that passes is then tried
    // on each feature's model.
    expect(res.body.details.cause).toBe("no_model_access");
    const [stored] = await rows();
    expect(stored.version).toBe(1);

    status = 200;
    const ok = await request(app)
      .put(`${BASE}/${id}`)
      .send({ provider: "anthropic", apiKey: NEW_KEY });
    expect(ok.status).toBe(200);
    // One key test and one call on the agent's model.
    const models = stub.requests.slice(-2).map((r) => r.body.model);
    expect(models).toContain("claude-sonnet-4-6");
  });

  it("Replace refuses with 409 when a feature moves onto the account while the new key is tested (code review #3)", async () => {
    const own = await create();
    const id = own.body.payload.credential.id;
    await useOnRole(id, "agent");
    during = () => useOnRole(id, "chart_codegen");
    const res = await request(app)
      .put(`${BASE}/${id}`)
      .send({ provider: "anthropic", apiKey: NEW_KEY });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_CHANGED);
    const [stored] = await rows();
    expect(stored.version).toBe(1);
  });
});
