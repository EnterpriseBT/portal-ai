/**
 * #1304: POST /api/bulk-actions starts a bulk action, refused as the
 * single-row action would be.
 */
import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { allowForUser, teardownOrg } from "../utils/application.util.js";
import {
  addOrgMember,
  seedRecordEntity,
  type RecordEntityFixture,
} from "../utils/record-entity-fixture.util.js";

let currentSub = "auth0|bulk-route-owner";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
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
const { SeatService } = await import("../../../services/seat.service.js");
const { BulkActionStartTool } =
  await import("../../../tools/bulk-action-start.tool.js");

const OWNER_SUB = "auth0|bulk-route-owner";
const AUDIT = { sourceIp: null, userAgent: "test" };

describe("POST /api/bulk-actions (#1304)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let f: RecordEntityFixture;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 2 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    currentSub = OWNER_SUB;
    await new Promise((r) => setTimeout(r, 150));
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  async function seed() {
    f = await seedRecordEntity(db, OWNER_SUB);
  }
  const owner = () => ({
    userId: f.userId,
    organizationId: f.organizationId,
    roles: ["owner" as const],
  });
  /** Adds a plain member and signs in as them. */
  async function asMember(): Promise<string> {
    const id = await addOrgMember(db, f.organizationId);
    const [u] = await db
      .select({ auth0Id: schema.users.auth0Id })
      .from(schema.users)
      .where(eq(schema.users.id, id));
    currentSub = u.auth0Id;
    return id;
  }
  const post = (body: unknown) =>
    request(app)
      .post("/api/bulk-actions")
      .send(body as object);
  const deleteRecords = (ids: string[], entityId = f.connectorEntityId) => ({
    actionId: "entity_record.delete",
    target: { kind: "entity_record", connectorEntityId: entityId },
    selection: { kind: "ids", ids },
    input: {},
  });

  describe("starts", () => {
    it("a record action: 202 with the job and the rows it expects", async () => {
      await seed();
      const ids = await f.insertRecords([
        { data: { label: "A" } },
        { data: { label: "B" } },
      ]);
      const res = await post(deleteRecords(ids));
      expect(res.status).toBe(202);
      expect(res.body.payload).toEqual({
        jobId: expect.any(String),
        expectedRows: 2,
      });
      const [job] = await db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, res.body.payload.jobId));
      expect(job).toMatchObject({ type: "bulk_action", status: "pending" });
      expect(job.lockScopes).toEqual([`entity:${f.connectorEntityId}`]);
    });

    it("a filter selection counts the matching records", async () => {
      await seed();
      await f.insertRecords([
        { data: { label: "Acme" } },
        { data: { label: "Globex" } },
      ]);
      const res = await post({
        actionId: "entity_record.edit",
        target: {
          kind: "entity_record",
          connectorEntityId: f.connectorEntityId,
        },
        selection: { kind: "filter", search: "acme" },
        input: { data: { region: "EMEA" } },
      });
      expect(res.status).toBe(202);
      expect(res.body.payload.expectedRows).toBe(1);
    });

    it("a member action", async () => {
      await seed();
      const a = await addOrgMember(db, f.organizationId);
      const res = await post({
        actionId: "member.add_role",
        target: { kind: "member" },
        selection: { kind: "ids", ids: [a] },
        input: { roleSlug: "admin" },
      });
      expect(res.status).toBe(202);
      expect(res.body.payload.expectedRows).toBe(1);
    });

    it("an invitation action", async () => {
      await seed();
      const inv = await SeatService.invite(
        owner(),
        { email: "bulk@example.com", role: "member", sendEmail: false },
        AUDIT
      );
      const res = await post({
        actionId: "invitation.revoke",
        target: { kind: "invitation" },
        selection: { kind: "ids", ids: [inv.id] },
        input: {},
      });
      expect(res.status).toBe(202);
    });
  });

  describe("refuses a bad body with 400", () => {
    it.each([
      [
        "an unknown key",
        {
          ...{ actionId: "member.remove", target: { kind: "member" } },
          selection: { kind: "ids", ids: ["a"] },
          input: {},
          extra: 1,
        },
      ],
      [
        "more than 500 ids",
        {
          actionId: "member.remove",
          target: { kind: "member" },
          selection: {
            kind: "ids",
            ids: Array.from({ length: 501 }, (_, i) => `id${i}`),
          },
          input: {},
        },
      ],
      [
        "a filter selection on members",
        {
          actionId: "member.remove",
          target: { kind: "member" },
          selection: { kind: "filter" },
          input: {},
        },
      ],
      [
        "an action on the wrong kind of row",
        {
          actionId: "member.remove",
          target: { kind: "invitation" },
          selection: { kind: "ids", ids: ["a"] },
          input: {},
        },
      ],
      [
        "an action's input missing",
        {
          actionId: "member.add_role",
          target: { kind: "member" },
          selection: { kind: "ids", ids: ["a"] },
          input: {},
        },
      ],
    ])("%s", async (_name, body) => {
      await seed();
      const res = await post(body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.BULK_ACTION_INVALID_PAYLOAD);
    });

    it("a filter that doesn't decode, with the list's code", async () => {
      await seed();
      const res = await post({
        actionId: "entity_record.delete",
        target: {
          kind: "entity_record",
          connectorEntityId: f.connectorEntityId,
        },
        selection: { kind: "filter", filters: "not-base64-json" },
        input: {},
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.ENTITY_RECORD_INVALID_FILTER);
    });
  });

  describe("refuses as the single-row action would", () => {
    // Code review: a value no record could store is refused before a job
    // is queued, not by every batch of it.
    it("an edit with a geometry that can't be parsed: 400, no job", async () => {
      f = await seedRecordEntity(db, OWNER_SUB, { geometry: true });
      await f.insertRecords([{ data: { label: "A" } }]);
      const res = await post({
        actionId: "entity_record.edit",
        target: {
          kind: "entity_record",
          connectorEntityId: f.connectorEntityId,
        },
        selection: { kind: "filter" },
        input: { data: { location: "nope" } },
      });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.GEOMETRY_INVALID_ON_IMPORT);
      const jobs = await db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.organizationId, f.organizationId));
      expect(jobs).toEqual([]);
    });

    it("an entity in another org: 404", async () => {
      await seed();
      const other = await seedRecordEntity(db, "auth0|bulk-route-other");
      const res = await post(deleteRecords(["x"], other.connectorEntityId));
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
    });

    it("read without write: 403 naming the permission", async () => {
      await seed();
      const memberId = await asMember();
      await allowForUser(db, {
        organizationId: f.organizationId,
        userId: memberId,
        verb: "read",
        resourceType: "entity",
      });
      const res = await post(deleteRecords(["x"]));
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    });

    it("a connector with writes off: 422", async () => {
      await seed();
      await db
        .update(schema.connectorInstances)
        .set({ enabledCapabilityFlags: { read: true, write: false } } as never)
        .where(eq(schema.connectorInstances.id, f.connectorInstanceId));
      const res = await post(deleteRecords(["x"]));
      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED);
    });

    it("while a job holds the entity: 409", async () => {
      await seed();
      const [id] = await f.insertRecords([{ data: { label: "A" } }]);
      expect((await post(deleteRecords([id]))).status).toBe(202);
      const res = await post(deleteRecords([id]));
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.ENTITY_LOCKED_BY_JOB);
    });

    it("a member action without its permission: 403", async () => {
      await seed();
      await asMember();
      const res = await post({
        actionId: "member.remove",
        target: { kind: "member" },
        selection: { kind: "ids", ids: [f.userId] },
        input: {},
      });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
      expect(res.body.message).not.toMatch(/owner|admin/i);
    });
  });

  it("another member reads the job without its selection or input", async () => {
    await seed();
    const [id] = await f.insertRecords([{ data: { label: "A" } }]);
    const started = await post(deleteRecords([id]));
    await asMember();
    const res = await request(app).get(
      `/api/jobs/${started.body.payload.jobId}`
    );
    expect(res.status).toBe(200);
    const job = res.body.payload.job ?? res.body.payload;
    expect(job.metadata).toEqual({});
  });

  // Slice 8: bulk_action_start runs the route's service, so the agent starts
  // the same job under the same refusals.
  describe("the agent tool", () => {
    type Built = {
      execute: (input: unknown) => Promise<Record<string, unknown>>;
    };
    const tool = (caller: { userId: string; organizationId: string }) =>
      new BulkActionStartTool().build(
        "portal-x",
        "station-x",
        caller as never,
        new Set(["entity_management", "member_management"]),
        {
          // The fixture attaches no station; scope is the tool's own unit test.
          assertEntityInScope: async () => {},
        }
      ) as unknown as Built;

    it("starts the route's job, recording the session", async () => {
      await seed();
      const ids = await f.insertRecords([{ data: { label: "A" } }]);
      const out = await tool(owner()).execute(deleteRecords(ids));
      expect(out).toMatchObject({
        expectedRows: 1,
        blockKind: "bulk-job-progress",
      });
      const [job] = await db
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, out.jobId as string));
      expect(job).toMatchObject({ type: "bulk_action", createdBy: f.userId });
      expect(job.lockScopes).toEqual([`entity:${f.connectorEntityId}`]);
      expect((job.metadata as { portalId: string }).portalId).toBe("portal-x");
    });

    it("relays the lock refusal while a job holds the entity", async () => {
      await seed();
      const [id] = await f.insertRecords([{ data: { label: "A" } }]);
      expect((await post(deleteRecords([id]))).status).toBe(202);
      const out = await tool(owner()).execute(deleteRecords([id]));
      expect(out).toMatchObject({
        success: false,
        code: ApiCode.ENTITY_LOCKED_BY_JOB,
      });
    });

    it("relays a member action's missing permission", async () => {
      await seed();
      const memberId = await addOrgMember(db, f.organizationId);
      const out = await tool({
        userId: memberId,
        organizationId: f.organizationId,
        roles: ["member"],
      } as never).execute({
        actionId: "member.remove",
        target: { kind: "member" },
        selection: { kind: "ids", ids: [f.userId] },
        input: {},
      });
      expect(out).toMatchObject({
        success: false,
        code: ApiCode.PERMISSION_DENIED,
      });
    });
  });
});
