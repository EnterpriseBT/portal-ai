/**
 * #1179: `GET` / `PATCH /api/organization/ai-models`, spec cases 45–54.
 * Reads are open to every member; a save needs `ai_model.write`, is
 * all-or-nothing, and records one `ai_model.update` per changed feature.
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
import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import type { OrganizationAiModelRole } from "@portalai/core/contracts";
import { AI_MODEL_ROLES } from "@portalai/core/registries";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  createOrganizationUser,
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";
import { atLeast, eventually } from "../utils/eventually.util.js";
import { allowForUser } from "../utils/application.util.js";
import {
  getAiConfig,
  setAiConfigForTesting,
} from "../../../config/ai-catalog.config.js";
import { ProviderRegistry } from "../../../services/ai-providers/provider-registry.js";
import { OrgClientCache } from "../../../services/ai-providers/org-client-cache.js";
import {
  anthropicText,
  stubEndpoint,
} from "../../services/ai-providers/stub-endpoint.js";

const OWNER_SUB = "auth0|aim-owner";
const MEMBER_SUB = "auth0|aim-member";
const OTHER_SUB = "auth0|aim-other-owner";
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

const SONNET = "claude-sonnet-4-6";
const OPUS = "claude-opus-4-8";
const HAIKU = "claude-haiku-4-5-20251001";
const TEST_TAG = "AI_MODELS_ROUTER_TEST";

describe("/api/organization/ai-models (#1179)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;
  let plusTier: string;
  let basicTier: string;
  let wideTier: string;

  const get = () => request(app).get("/api/organization/ai-models");
  const patch = (body: unknown) =>
    request(app)
      .patch("/api/organization/ai-models")
      .send(body as object);
  const role = (res: request.Response, name: string) =>
    (res.body.payload.roles as OrganizationAiModelRole[]).find(
      (r) => r.role === name
    )!;
  const liveRows = (orgId: string) =>
    db
      .select()
      .from(schema.organizationAiModels)
      .where(
        and(
          eq(schema.organizationAiModels.organizationId, orgId),
          isNull(schema.organizationAiModels.deleted)
        )
      );
  const auditRows = (orgId = fx.orgId) =>
    db
      .select()
      .from(schema.auditLog)
      .where(
        and(
          eq(schema.auditLog.organizationId, orgId),
          eq(schema.auditLog.action, "ai_model.update")
        )
      );
  const setTier = (orgId: string, tier: string) =>
    db
      .update(schema.organizations)
      .set({ tier })
      .where(eq(schema.organizations.id, orgId));
  /** Audit writes land after the response; wait for the count to settle. */
  const settleAudit = async () => {
    let last = -1;
    for (let i = 0; i < 40; i++) {
      const [{ n }] = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(schema.auditLog);
      if (n === last) return;
      last = n;
      await new Promise((r) => setTimeout(r, 75));
    }
  };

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
    plusTier = `aim-plus-${suffix}`;
    basicTier = `aim-basic-${suffix}`;
    wideTier = `aim-wide-${suffix}`;
    const tier = (slug: string, allowedModels: Record<string, string[]>) => ({
      id: generateId(),
      created: Date.now(),
      createdBy: TEST_TAG,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      slug,
      displayName: slug,
      allowedModels,
    });
    await db
      .insert(schema.tiers)
      .values([
        tier(plusTier, { agent: [OPUS], chart_codegen: [SONNET] }),
        tier(basicTier, {}),
        tier(wideTier, { agent: [OPUS, HAIKU] }),
      ] as never);
    await setTier(fx.orgId, plusTier);
    await setTier(fx.otherOrgId, plusTier);
    currentSub = OWNER_SUB;
  });

  afterEach(async () => {
    await settleAudit();
  });

  it("GET as a member returns every feature on its default for a new org (case 45)", async () => {
    currentSub = MEMBER_SUB;
    const res = await get();
    expect(res.status).toBe(200);
    const roles = res.body.payload.roles as OrganizationAiModelRole[];
    expect(roles.map((r) => r.role)).toEqual([...AI_MODEL_ROLES]);
    for (const r of roles) {
      expect(r.selected).toBeNull();
      expect(r.fallback).toBeNull();
      expect(r.effective.modelId).toBe(r.default.modelId);
      expect(r.effective.account).toBe("platform");
    }
    expect(role(res, "agent").choices.map((c) => c.modelId)).toEqual([
      SONNET,
      OPUS,
    ]);
  });

  it("PATCH as owner saves an allowed model, and GET shows it (case 46)", async () => {
    const res = await patch({
      selections: { agent: { modelId: OPUS, account: "platform" } },
    });
    expect(res.status).toBe(200);
    expect(role(res, "agent")).toMatchObject({
      sends: expect.any(String),
      selected: {
        modelId: OPUS,
        account: "platform",
        displayName: "Claude Opus 4.8",
      },
      default: { provider: "anthropic" },
      effective: { modelId: OPUS, account: "platform" },
      fallback: null,
    });

    // The org router's PATCH /:id didn't take the request: GET agrees.
    const after = await get();
    expect(role(after, "agent").selected).toEqual({
      modelId: OPUS,
      account: "platform",
      credentialId: null,
      accountName: null,
      displayName: "Claude Opus 4.8",
    });
    expect(await liveRows(fx.orgId)).toEqual([
      expect.objectContaining({ role: "agent", modelId: OPUS }),
    ]);
  });

  it("PATCH as a member is refused, and nothing is written (case 47)", async () => {
    currentSub = MEMBER_SUB;
    const res = await patch({
      selections: { agent: { modelId: OPUS, account: "platform" } },
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    expect(res.body.message).toBe(
      "You don't have permission to change the organization's AI models."
    );
    expect(await liveRows(fx.orgId)).toEqual([]);
  });

  it("refuses a model outside the plan (case 48)", async () => {
    const res = await patch({
      selections: { agent: { modelId: HAIKU, account: "platform" } },
    });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.AI_MODEL_NOT_IN_PLAN);
    expect(await liveRows(fx.orgId)).toEqual([]);
  });

  it("refuses an id the install doesn't know, writing no other feature (case 49)", async () => {
    const res = await patch({
      selections: {
        agent: { modelId: OPUS, account: "platform" },
        chart_codegen: { modelId: "no-such-model", account: "platform" },
      },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.AI_MODEL_NOT_AVAILABLE);
    expect(await liveRows(fx.orgId)).toEqual([]);
  });

  it.each([
    ["an empty selections map", { selections: {} }],
    ["an unknown feature", { selections: { pilot: null } }],
    ["an unknown key", { selections: { agent: null }, extra: 1 }],
    ["a missing account", { selections: { agent: { modelId: OPUS } } }],
    [
      "another account",
      { selections: { agent: { modelId: OPUS, account: "org" } } },
    ],
  ])("refuses a malformed body: %s (case 50)", async (_label, body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ORGANIZATION_AI_MODELS_INVALID_PAYLOAD);
    expect(await liveRows(fx.orgId)).toEqual([]);
  });

  it("falls back after a downgrade and serves the choice again after an upgrade (case 51)", async () => {
    await patch({
      selections: { agent: { modelId: OPUS, account: "platform" } },
    });
    await setTier(fx.orgId, basicTier);
    const down = role(await get(), "agent");
    expect(down.selected).toEqual({
      modelId: OPUS,
      account: "platform",
      credentialId: null,
      accountName: null,
      displayName: "Claude Opus 4.8",
    });
    // #1180: the plan's missing models are listed, each with its provider.
    expect(down.choices.map((c) => c.modelId)).toEqual([SONNET]);
    expect(down.excluded.map((c) => c.modelId)).toEqual(
      expect.arrayContaining([OPUS, HAIKU])
    );
    expect(down.excluded.every((c) => c.provider === "anthropic")).toBe(true);
    expect(down.sends.length).toBeGreaterThan(0);
    expect(down.effective).toMatchObject({ modelId: SONNET });
    expect(down.fallback).toEqual({ reason: "not_in_plan" });

    await setTier(fx.orgId, plusTier);
    const up = role(await get(), "agent");
    expect(up.effective).toMatchObject({ modelId: OPUS });
    expect(up.fallback).toBeNull();
  });

  it("a user in two orgs reads and changes only the active org (case 52)", async () => {
    // The owner also owns the other org, with an older login there.
    await db.insert(schema.organizationUsers).values(
      createOrganizationUser(fx.otherOrgId, fx.ownerId, {
        role: "owner",
        lastLogin: 1,
      }) as never
    );
    await patch({
      selections: { agent: { modelId: OPUS, account: "platform" } },
    });
    expect(await liveRows(fx.orgId)).toHaveLength(1);
    expect(await liveRows(fx.otherOrgId)).toEqual([]);

    // Switch: the other org is now the most recent login.
    await db
      .update(schema.organizationUsers)
      .set({ lastLogin: Date.now() + 60_000 })
      .where(
        and(
          eq(schema.organizationUsers.organizationId, fx.otherOrgId),
          eq(schema.organizationUsers.userId, fx.ownerId)
        )
      );
    expect(role(await get(), "agent").selected).toBeNull();
    await patch({
      selections: { chart_codegen: { modelId: SONNET, account: "platform" } },
    });
    expect(await liveRows(fx.otherOrgId)).toEqual([
      expect.objectContaining({ role: "chart_codegen" }),
    ]);
    expect(await liveRows(fx.orgId)).toEqual([
      expect.objectContaining({ role: "agent" }),
    ]);
  });

  it("records one ai_model.update per changed feature, and none for a resave (case 53)", async () => {
    await patch({
      selections: {
        agent: { modelId: OPUS, account: "platform" },
        chart_codegen: { modelId: SONNET, account: "platform" },
      },
    });
    const rows = await eventually(() => auditRows(), atLeast(2));
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.metadata)).toEqual(
      expect.arrayContaining([
        {
          role: "agent",
          from: null,
          to: { modelId: OPUS, account: "platform" },
        },
        {
          role: "chart_codegen",
          from: null,
          to: { modelId: SONNET, account: "platform" },
        },
      ])
    );
    for (const r of rows) {
      expect(r).toMatchObject({
        userId: fx.ownerId,
        targetType: "organization",
        targetId: fx.orgId,
        outcome: "success",
      });
    }

    // Saving the same values again changes nothing and records nothing.
    expect(
      (
        await patch({
          selections: { agent: { modelId: OPUS, account: "platform" } },
        })
      ).status
    ).toBe(200);
    await settleAudit();
    expect(await auditRows()).toHaveLength(2);
  });

  it("two overlapping saves of one feature record a chained history (#1179 review)", async () => {
    await setTier(fx.orgId, wideTier);
    const [a, b] = await Promise.all([
      patch({ selections: { agent: { modelId: OPUS, account: "platform" } } }),
      patch({ selections: { agent: { modelId: HAIKU, account: "platform" } } }),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    const rows = await eventually(() => auditRows(), atLeast(2));
    const changes = rows.map(
      (r) =>
        r.metadata as {
          from: { modelId: string } | null;
          to: { modelId: string } | null;
        }
    );
    // The saves ran one after the other: one changed from the default, and
    // the other from the first one's model, never both from the default.
    expect(changes.filter((c) => c.from === null)).toHaveLength(1);
    const first = changes.find((c) => c.from === null)!;
    const second = changes.find((c) => c.from !== null)!;
    expect(second.from?.modelId).toBe(first.to?.modelId);
    expect(await liveRows(fx.orgId)).toHaveLength(1);
  });

  it("null resets a feature; saving its default stores it (case 54)", async () => {
    await patch({
      selections: {
        agent: { modelId: OPUS, account: "platform" },
        chart_codegen: { modelId: SONNET, account: "platform" },
      },
    });
    expect(await liveRows(fx.orgId)).toHaveLength(2);

    const chartDefault = role(await get(), "chart_codegen").default.modelId;
    const res = await patch({
      selections: {
        agent: null,
        chart_codegen: { modelId: chartDefault, account: "platform" },
      },
    });
    expect(res.status).toBe(200);
    expect(role(res, "agent").selected).toBeNull();
    // An explicit pick of the default is a choice: it's stored, and stays
    // if the operator later changes the default.
    expect(role(res, "chart_codegen").selected).toEqual(
      expect.objectContaining({ modelId: chartDefault, account: "platform" })
    );
    const live = await liveRows(fx.orgId);
    expect(live.map((r) => [r.role, r.modelId])).toEqual([
      ["chart_codegen", chartDefault],
    ]);
    const all = await db
      .select()
      .from(schema.organizationAiModels)
      .where(inArray(schema.organizationAiModels.organizationId, [fx.orgId]));
    expect(all.find((r) => r.role === "agent")?.deleted).not.toBeNull();
  });

  describe("on the org's own provider account (#1181)", () => {
    const KEY = "sk-ant-api03-ORGKEY-qrstuvwx-2468";
    let status = 200;
    let credentialId: string;
    // Runs inside the next provider call: another admin acting mid-test.
    let during: (() => Promise<unknown>) | null = null;
    const orgPick = (modelId = OPUS) => ({
      selections: {
        agent: { modelId, account: "org", credentialId },
      },
    });

    beforeEach(async () => {
      await db
        .update(schema.tiers)
        .set({ byoModelCredentials: true } as never)
        .where(eq(schema.tiers.slug, plusTier));
      setAiConfigForTesting(undefined);
      setAiConfigForTesting({
        ...getAiConfig(),
        byoPolicy: { enabled: true, connectionTypes: ["anthropic"] },
      });
      status = 200;
      during = null;
      const stub = stubEndpoint((async () => {
        const run = during;
        during = null;
        await run?.();
        return status === 200
          ? anthropicText("o")
          : new Response(JSON.stringify({ error: { message: "nope" } }), {
              status,
              headers: { "content-type": "application/json" },
            });
      }) as unknown as Parameters<typeof stubEndpoint>[0]);
      ProviderRegistry.setFetchForTesting(stub.fetch);
      OrgClientCache.clearForTesting();
      const created = await request(app)
        .post("/api/organization/ai-credentials")
        .send({ provider: "anthropic", name: "Acme prod", apiKey: KEY });
      expect(created.status).toBe(201);
      credentialId = created.body.payload.credential.id;
    });

    afterEach(() => {
      ProviderRegistry.setFetchForTesting(undefined);
      setAiConfigForTesting(undefined);
    });

    it("a PATCH onto or off the org's account needs ai_credential.manage as well as ai_model.write", async () => {
      // A member granted only ai_model.write can change platform models...
      await allowForUser(db, {
        organizationId: fx.orgId,
        userId: fx.memberId,
        verb: "write",
        resourceType: "ai_model",
      });
      currentSub = MEMBER_SUB;
      expect(
        (
          await patch({
            selections: { agent: { modelId: OPUS, account: "platform" } },
          })
        ).status
      ).toBe(200);
      // ...but not move a feature onto the org's account,
      const onto = await patch(orgPick());
      expect(onto.status).toBe(403);
      expect(onto.body.code).toBe(ApiCode.PERMISSION_DENIED);
      // and not off it either.
      currentSub = OWNER_SUB;
      expect((await patch(orgPick())).status).toBe(200);
      currentSub = MEMBER_SUB;
      const off = await patch({
        selections: { agent: { modelId: OPUS, account: "platform" } },
      });
      expect(off.status).toBe(403);
      const live = await liveRows(fx.orgId);
      expect(live.map((r) => [r.role, r.account, r.credentialId])).toEqual([
        ["agent", "org", credentialId],
      ]);
    });

    it("stores a picked org model with its credential, and GET names the account to a member", async () => {
      const res = await patch(orgPick());
      expect(res.status).toBe(200);
      expect(role(res, "agent").effective).toMatchObject({
        modelId: OPUS,
        account: "org",
        credentialId,
        accountName: "Acme prod",
      });
      currentSub = MEMBER_SUB;
      const read = await get();
      expect(read.status).toBe(200);
      expect(role(read, "agent").selected).toMatchObject({
        account: "org",
        accountName: "Acme prod",
      });
      expect(JSON.stringify(read.body)).not.toContain(KEY);
    });

    it("a failed check on the key saves nothing, and names the feature", async () => {
      status = 401;
      const res = await patch(orgPick());
      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_TEST_FAILED);
      expect(res.body.details).toMatchObject({
        cause: "invalid_key",
        role: "agent",
      });
      expect(JSON.stringify(res.body)).not.toContain("nope");
      expect(await liveRows(fx.orgId)).toHaveLength(0);
    });

    it("answers 404, not a 500, when the account is removed while its key is tested (code review #2)", async () => {
      during = () =>
        db
          .delete(schema.organizationAiCredentials)
          .where(eq(schema.organizationAiCredentials.id, credentialId));
      const res = await patch(orgPick());
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_NOT_FOUND);
      expect(await liveRows(fx.orgId)).toHaveLength(0);
    });

    it("refuses with 409 when the account's key is replaced while it's tested (code review #2)", async () => {
      during = () =>
        db
          .update(schema.organizationAiCredentials)
          .set({ version: 2 } as never)
          .where(eq(schema.organizationAiCredentials.id, credentialId));
      const res = await patch(orgPick());
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_CHANGED);
      expect(await liveRows(fx.orgId)).toHaveLength(0);
    });

    it("refuses another org's credential as not found", async () => {
      currentSub = OTHER_SUB;
      const res = await patch(orgPick());
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.AI_CREDENTIAL_NOT_FOUND);
      expect(await liveRows(fx.otherOrgId)).toHaveLength(0);
    });
  });
});
