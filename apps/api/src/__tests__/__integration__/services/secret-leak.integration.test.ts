/**
 * #1181: plant a known key and drive every path that touches it: a save
 * whose test the provider refuses (echoing the key back), a save, a
 * feature moved onto it, a call the provider refuses, the list and the
 * audit log. Neither the key nor any 8-character piece of it may appear
 * in a response, a log line, an audit row or the error a caller gets.
 *
 * Log lines are read from the root logger's destination, which every module
 * and request logger writes through, after pino's serializers and redaction.
 */

import { jest, describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import request from "supertest";
import type {
  Request,
  Response as ExpressResponse,
  NextFunction,
} from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { eq } from "drizzle-orm";

const OWNER_SUB = "auth0|leak-owner";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: ExpressResponse, next: NextFunction) => {
    req.auth = { payload: { sub: OWNER_SUB } } as never;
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

const pino = (await import("pino")).default;
const { logger } = await import("../../../utils/logger.util.js");
const { app } = await import("../../../app.js");
const schema = await import("../../../db/schema/index.js");
const { getAiConfig, setAiConfigForTesting } =
  await import("../../../config/ai-catalog.config.js");
const { AiService } = await import("../../../services/ai.service.js");
const { ProviderRegistry } =
  await import("../../../services/ai-providers/provider-registry.js");
const { OrgClientCache } =
  await import("../../../services/ai-providers/org-client-cache.js");
const { anthropicText, stubEndpoint } =
  await import("../../services/ai-providers/stub-endpoint.js");
const { generateId, seedTenancyFixture, teardownOrg } =
  await import("../utils/application.util.js");

const TEST_TAG = "SECRET_LEAK_TEST";
const KEY = "sk-ant-api03-LEAKCANARY-zyxwvuts-7531";

/** Every string reachable from `value`, an Error's message, stack and
 *  cause included (they aren't enumerable). */
function textOf(value: unknown, seen = new WeakSet<object>()): string {
  if (typeof value === "string") return value;
  if (value === null || typeof value !== "object") return String(value);
  if (seen.has(value)) return "";
  seen.add(value);
  const parts: string[] = [];
  if (value instanceof Error) {
    parts.push(value.message, value.stack ?? "");
    parts.push(textOf((value as { cause?: unknown }).cause, seen));
  }
  for (const key of Object.keys(value)) {
    parts.push(key, textOf((value as Record<string, unknown>)[key], seen));
  }
  return parts.join("\n");
}

const pieces = Array.from({ length: KEY.length - 7 }, (_, i) =>
  KEY.slice(i, i + 8)
);
const leaks = (text: string) => pieces.filter((p) => text.includes(p));

describe("a planted provider key leaks nowhere (#1181)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;

  /** Every serialized log line written meanwhile. */
  const logged: string[] = [];
  const stream = (
    logger as unknown as Record<symbol, { write: (s: string) => boolean }>
  )[pino.symbols.streamSym];
  const write = stream.write;
  const level = logger.level;

  beforeAll(() => {
    // The suites run silent; this one reads every line, at every level.
    logger.level = "trace";
    stream.write = (line: string) => {
      logged.push(line);
      return true;
    };
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
  });

  afterAll(async () => {
    stream.write = write;
    logger.level = level;
    ProviderRegistry.setFetchForTesting(undefined);
    setAiConfigForTesting(undefined);
    await teardownOrg(db);
    await db.delete(schema.tiers).where(eq(schema.tiers.createdBy, TEST_TAG));
    await connection.end();
  });

  it("in responses, logs, audit rows and call errors", async () => {
    await teardownOrg(db);
    const fx = await seedTenancyFixture(db, {
      owner: OWNER_SUB,
      member: "auth0|leak-member",
      otherOwner: "auth0|leak-other",
    });
    const slug = `leak-${generateId().slice(0, 8)}`;
    await db.insert(schema.tiers).values({
      id: generateId(),
      created: Date.now(),
      createdBy: TEST_TAG,
      slug,
      displayName: slug,
      byoModelCredentials: true,
    } as never);
    await db
      .update(schema.organizations)
      .set({ tier: slug })
      .where(eq(schema.organizations.id, fx.orgId));
    setAiConfigForTesting({
      ...getAiConfig(),
      byoPolicy: { enabled: true, connectionTypes: ["anthropic"] },
    });
    let status = 401;
    // A hostile provider echoes the key it refused, whole and truncated.
    const stub = stubEndpoint(() =>
      status === 200
        ? anthropicText("ok")
        : new Response(
            JSON.stringify({
              type: "error",
              error: {
                type: "authentication_error",
                message: `invalid x-api-key ${KEY} (${KEY.slice(4, 20)})`,
              },
            }),
            { status, headers: { "content-type": "application/json" } }
          )
    );
    ProviderRegistry.setFetchForTesting(stub.fetch);
    OrgClientCache.clearForTesting();

    const bodies: unknown[] = [];
    const body = { provider: "anthropic", name: "Canary", apiKey: KEY };

    // A save the provider refuses.
    const refused = await request(app)
      .post("/api/organization/ai-credentials")
      .send(body);
    expect(refused.status).toBe(422);
    bodies.push(refused.body);

    // A save, and a feature moved onto it.
    status = 200;
    const saved = await request(app)
      .post("/api/organization/ai-credentials")
      .send(body);
    expect(saved.status).toBe(201);
    bodies.push(saved.body);
    const credentialId = saved.body.payload.credential.id;
    const moved = await request(app)
      .patch("/api/organization/ai-models")
      .send({
        selections: {
          agent: {
            modelId: "claude-sonnet-4-6",
            account: "org",
            credentialId,
          },
        },
      });
    expect(moved.status).toBe(200);
    bodies.push(moved.body);

    // A live call the provider refuses.
    status = 401;
    const callError = await AiService.generateText({
      role: "agent",
      organizationId: fx.orgId,
      prompt: "hello",
    }).catch((e: unknown) => e);
    expect((callError as { kind?: string }).kind).toBe(
      "org_credential_rejected"
    );

    // The list and the audit log.
    const list = await request(app).get("/api/organization/ai-credentials");
    expect(list.status).toBe(200);
    bodies.push(list.body);
    // Audit writes land after their responses.
    await new Promise((r) => setTimeout(r, 500));
    const audit = await request(app).get("/api/organization/audit-log");
    expect(audit.status).toBe(200);
    bodies.push(audit.body);
    const auditRows = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.organizationId, fx.orgId));
    expect(auditRows.length).toBeGreaterThan(0);

    // The provider did see the key: the canary is real.
    expect(stub.requests.some((r) => r.headers["x-api-key"] === KEY)).toBe(
      true
    );
    expect(leaks(textOf(bodies))).toEqual([]);
    expect(leaks(textOf(callError))).toEqual([]);
    expect(leaks(textOf(auditRows))).toEqual([]);
    // The run did log (the refused test and call among them).
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.some((l) => l.includes("ai.error"))).toBe(true);
    expect(leaks(logged.join("\n"))).toEqual([]);
    // Stored encrypted, never as text.
    const [row] = await db
      .select()
      .from(schema.organizationAiCredentials)
      .where(eq(schema.organizationAiCredentials.id, credentialId));
    expect(leaks(textOf(row))).toEqual([]);
  });
});
