/**
 * #1181: two orgs with their own keys for one provider. A stub endpoint
 * records the key on every call: each org's calls carry only its key, and a
 * selection naming another org's credential never runs on it.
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
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import {
  getAiConfig,
  setAiConfigForTesting,
} from "../../../config/ai-catalog.config.js";
import { organizationAiCredentialsRepo } from "../../../db/repositories/organization-ai-credentials.repository.js";
import { AiCallError, AiService } from "../../../services/ai.service.js";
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

const TEST_TAG = "ORG_CREDENTIAL_ISOLATION_TEST";
const KEY_A = "sk-ant-api03-ORG-A-aaaaaaaa-1111";
const KEY_B = "sk-ant-api03-ORG-B-bbbbbbbb-2222";
const OPUS = "claude-opus-4-8";

describe("org credential isolation (#1181)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;
  let stub: StubEndpoint;

  const saveKey = (organizationId: string, actor: string, apiKey: string) =>
    organizationAiCredentialsRepo.createWithSecrets(
      organizationId,
      {
        name: "Prod",
        provider: "anthropic",
        region: null,
        resourceName: null,
        location: null,
        project: null,
        keyHint: `…${apiKey.slice(-4)}`,
      },
      { apiKey },
      actor
    );
  const useOnAgent = (organizationId: string, credentialId: string) =>
    db.insert(schema.organizationAiModels).values({
      id: generateId(),
      created: Date.now(),
      createdBy: TEST_TAG,
      organizationId,
      role: "agent",
      modelId: OPUS,
      account: "org",
      credentialId,
    } as never);
  const call = (organizationId: string) =>
    AiService.generateText({
      role: "agent",
      organizationId,
      prompt: "hello",
    });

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
      owner: "auth0|iso-owner",
      member: "auth0|iso-member",
      otherOwner: "auth0|iso-other",
    });
    const slug = `iso-${generateId().slice(0, 8)}`;
    await db.insert(schema.tiers).values({
      id: generateId(),
      created: Date.now(),
      createdBy: TEST_TAG,
      slug,
      displayName: slug,
      byoModelCredentials: true,
    } as never);
    for (const id of [fx.orgId, fx.otherOrgId]) {
      await db
        .update(schema.organizations)
        .set({ tier: slug })
        .where(eq(schema.organizations.id, id));
    }
    setAiConfigForTesting(undefined);
    setAiConfigForTesting({
      ...getAiConfig(),
      byoPolicy: { enabled: true, connectionTypes: ["anthropic"] },
    });
    stub = stubEndpoint(() => anthropicText("ok"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    OrgClientCache.clearForTesting();
  });

  afterEach(() => {
    ProviderRegistry.setFetchForTesting(undefined);
    setAiConfigForTesting(undefined);
  });

  it("each org's calls carry only its own key", async () => {
    const a = await saveKey(fx.orgId, fx.ownerId, KEY_A);
    const b = await saveKey(fx.otherOrgId, fx.otherOwnerId, KEY_B);
    await useOnAgent(fx.orgId, a.id);
    await useOnAgent(fx.otherOrgId, b.id);

    const first = await call(fx.orgId);
    await call(fx.otherOrgId);
    await call(fx.orgId);

    expect(stub.requests.map((r) => r.headers["x-api-key"])).toEqual([
      KEY_A,
      KEY_B,
      KEY_A,
    ]);
    expect(first.attribution).toMatchObject({
      account: "org",
      credentialId: a.id,
    });
  });

  it("a selection naming another org's credential fails closed and sends nothing", async () => {
    const a = await saveKey(fx.orgId, fx.ownerId, KEY_A);
    await useOnAgent(fx.otherOrgId, a.id);

    const err = await call(fx.otherOrgId).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AiCallError);
    expect((err as AiCallError).kind).toBe("org_credential_unavailable");
    expect(stub.requests).toHaveLength(0);
  });
});
