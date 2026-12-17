import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
  jest,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { BULK_ACTION_HANDLERS } from "../../../services/bulk-action/handlers.js";
import { EntityRecordCountCache } from "../../../services/entity-record-count.cache.js";
import { SeatService } from "../../../services/seat.service.js";
import type { PermissionContext } from "../../../services/permission.service.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  addOrgMember,
  seedRecordEntity,
  type RecordEntityFixture,
} from "../utils/record-entity-fixture.util.js";

// #1304: each bulk action's handler applies one batch as its single-row
// counterpart would, and reports what it changed, saved invalid or skipped.

const AUDIT = { sourceIp: null, userAgent: "bulk-action" };

describe("bulk-action handlers (#1304)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let f: RecordEntityFixture;
  let owner: PermissionContext;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 2 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    // Seat methods write their audit rows unawaited; let them land first.
    await new Promise((r) => setTimeout(r, 150));
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  async function seed(sub: string, opts: { geometry?: boolean } = {}) {
    f = await seedRecordEntity(db, sub, opts);
    owner = {
      userId: f.userId,
      organizationId: f.organizationId,
      roles: ["owner"],
    };
  }
  const ctx = (caller: PermissionContext = owner) => ({
    caller,
    jobId: generateId(),
    auditCtx: AUDIT,
  });
  const recordTarget = () => ({
    kind: "entity_record" as const,
    connectorEntityId: f.connectorEntityId,
  });
  const recordRows = (ids: string[]) =>
    db
      .select()
      .from(schema.entityRecords)
      .where(inArray(schema.entityRecords.id, ids));

  describe("records", () => {
    it("delete removes the batch, reports an absent id as not found, refreshes the count", async () => {
      await seed("auth0|handlers-delete");
      const ids = await f.insertRecords([
        { data: { label: "A" } },
        { data: { label: "B" } },
      ]);
      const invalidate = jest.spyOn(EntityRecordCountCache, "invalidate");
      const nope = generateId();
      const out = await BULK_ACTION_HANDLERS["entity_record.delete"](
        ctx(),
        recordTarget(),
        [...ids, nope],
        {}
      );
      expect(out.succeeded.sort()).toEqual([...ids].sort());
      expect(out.invalid).toEqual([]);
      expect(out.skipped).toEqual([
        expect.objectContaining({
          id: nope,
          code: ApiCode.ENTITY_RECORD_NOT_FOUND,
        }),
      ]);
      expect((await recordRows(ids)).every((r) => r.deleted !== null)).toBe(
        true
      );
      expect(invalidate).toHaveBeenCalledWith(f.connectorEntityId);
    });

    it("edit sets the fields on every record and reports the ones saved invalid", async () => {
      await seed("auth0|handlers-edit");
      const ids = await f.insertRecords([
        { data: { label: "A", region: "NA" } },
        { data: { label: "B", region: "NA" } },
      ]);
      const out = await BULK_ACTION_HANDLERS["entity_record.edit"](
        ctx(),
        recordTarget(),
        ids,
        { data: { region: "EMEA" } }
      );
      expect(out.succeeded.sort()).toEqual([...ids].sort());
      expect(out.invalid).toEqual([]);
      for (const r of await recordRows(ids)) {
        expect(r.data).toMatchObject({ region: "EMEA" });
      }

      const cleared = await BULK_ACTION_HANDLERS["entity_record.edit"](
        ctx(),
        recordTarget(),
        ids,
        { data: { label: "" } }
      );
      expect(cleared.invalid.sort()).toEqual([...ids].sort());
      expect((await recordRows(ids)).every((r) => r.isValid === false)).toBe(
        true
      );
    });

    // Code review: one stored geometry the normalizer refuses used to roll
    // back, and fail, the whole batch on every retry.
    it("edit skips only a record whose stored geometry no longer parses, then refreshes the count", async () => {
      await seed("auth0|handlers-bad-geometry", { geometry: true });
      const [good, bad] = await f.insertRecords([
        { data: { label: "A" } },
        { data: { label: "B", location: "n/a" } },
      ]);
      const invalidate = jest.spyOn(EntityRecordCountCache, "invalidate");
      const out = await BULK_ACTION_HANDLERS["entity_record.edit"](
        ctx(),
        recordTarget(),
        [good, bad],
        { data: { region: "EMEA" } }
      );
      expect(out.succeeded).toEqual([good]);
      expect(out.skipped).toEqual([
        expect.objectContaining({
          id: bad,
          code: ApiCode.GEOMETRY_INVALID_ON_IMPORT,
        }),
      ]);
      const rows = await recordRows([good, bad]);
      expect(rows.find((r) => r.id === good)?.data).toMatchObject({
        region: "EMEA",
      });
      expect(rows.find((r) => r.id === bad)?.data).not.toHaveProperty("region");
      expect(invalidate).toHaveBeenCalledWith(f.connectorEntityId);
    });

    it("a caller who lost write skips the whole batch and writes nothing", async () => {
      await seed("auth0|handlers-lost-write");
      const ids = await f.insertRecords([{ data: { label: "A" } }]);
      const memberId = await addOrgMember(db, f.organizationId);
      const out = await BULK_ACTION_HANDLERS["entity_record.delete"](
        ctx({
          userId: memberId,
          organizationId: f.organizationId,
          roles: ["member"],
        }),
        recordTarget(),
        ids,
        {}
      );
      expect(out.succeeded).toEqual([]);
      expect(out.skipped).toHaveLength(1);
      // They read the entity but can't write it: the route's 403.
      expect(out.skipped[0]).toMatchObject({
        id: ids[0],
        code: ApiCode.PERMISSION_DENIED,
      });
      expect((await recordRows(ids))[0].deleted).toBeNull();
    });
  });

  describe("members", () => {
    const roleSlugs = async (userId: string) =>
      (await SeatService.getMember(f.organizationId, userId))?.roleSlugs.sort();

    // Code review: the confirmation says you're skipped; nothing did.
    it("remove skips the caller and removes the rest", async () => {
      await seed("auth0|handlers-remove-self");
      const a = await addOrgMember(db, f.organizationId);
      const admin = await addOrgMember(db, f.organizationId, "admin");
      const out = await BULK_ACTION_HANDLERS["member.remove"](
        ctx({
          userId: admin,
          organizationId: f.organizationId,
          roles: ["admin"],
        }),
        { kind: "member" },
        [admin, a],
        {}
      );
      expect(out.succeeded).toEqual([a]);
      expect(out.skipped).toEqual([
        expect.objectContaining({
          id: admin,
          code: ApiCode.BULK_ACTION_ROW_UNCHANGED,
          message: "You can't remove yourself",
        }),
      ]);
      expect(await SeatService.getMember(f.organizationId, admin)).toBeTruthy();
    });

    it("add role: adds it, skips a member who has it and one who isn't a member", async () => {
      await seed("auth0|handlers-add-role");
      const a = await addOrgMember(db, f.organizationId);
      const b = await addOrgMember(db, f.organizationId, "admin");
      const stranger = generateId();
      const out = await BULK_ACTION_HANDLERS["member.add_role"](
        ctx(),
        { kind: "member" },
        [a, b, stranger],
        { roleSlug: "admin" }
      );
      expect(out.succeeded).toEqual([a]);
      expect(out.skipped).toEqual([
        expect.objectContaining({
          id: b,
          code: ApiCode.BULK_ACTION_ROW_UNCHANGED,
        }),
        expect.objectContaining({
          id: stranger,
          code: ApiCode.ORGANIZATION_MEMBER_NOT_FOUND,
        }),
      ]);
      expect(await roleSlugs(a)).toEqual(["admin", "member"]);
    });

    it("remove role: removes it, skips one without it, and skips a refusal with its code", async () => {
      await seed("auth0|handlers-remove-role");
      const a = await addOrgMember(db, f.organizationId);
      await SeatService.setMemberRoles(owner, a, ["member", "admin"], AUDIT);
      const b = await addOrgMember(db, f.organizationId);
      const out = await BULK_ACTION_HANDLERS["member.remove_role"](
        ctx(),
        { kind: "member" },
        [a, b],
        { roleSlug: "admin" }
      );
      expect(out.succeeded).toEqual([a]);
      expect(out.skipped).toEqual([
        expect.objectContaining({
          id: b,
          code: ApiCode.BULK_ACTION_ROW_UNCHANGED,
        }),
      ]);
      expect(await roleSlugs(a)).toEqual(["member"]);

      // The org's only owner can't lose their last role: refused, skipped.
      const last = await BULK_ACTION_HANDLERS["member.remove_role"](
        ctx(),
        { kind: "member" },
        [f.userId],
        { roleSlug: "owner" }
      );
      expect(last.succeeded).toEqual([]);
      expect(last.skipped[0].code).toMatch(/MEMBER_MIN_ONE_ROLE|LAST_OWNER/);
    });

    it("remove: removes members and skips one outside the org", async () => {
      await seed("auth0|handlers-remove");
      const a = await addOrgMember(db, f.organizationId);
      const other = await seedRecordEntity(db, "auth0|handlers-remove-2");
      const out = await BULK_ACTION_HANDLERS["member.remove"](
        ctx(),
        { kind: "member" },
        [a, other.userId],
        {}
      );
      expect(out.succeeded).toEqual([a]);
      expect(out.skipped).toEqual([
        expect.objectContaining({
          id: other.userId,
          code: ApiCode.ORGANIZATION_MEMBER_NOT_FOUND,
        }),
      ]);
      expect(await SeatService.getMember(f.organizationId, a)).toBeNull();
    });
  });

  describe("invitations", () => {
    const invite = (email: string) =>
      SeatService.invite(
        owner,
        { email, role: "member", sendEmail: false },
        AUDIT
      );

    it("revoke revokes pending invitations and skips one that isn't pending", async () => {
      await seed("auth0|handlers-revoke");
      const a = await invite("a@example.com");
      const b = await invite("b@example.com");
      await SeatService.revoke(owner, b.id, AUDIT);
      const out = await BULK_ACTION_HANDLERS["invitation.revoke"](
        ctx(),
        { kind: "invitation" },
        [a.id, b.id],
        {}
      );
      expect(out.succeeded).toEqual([a.id]);
      expect(out.skipped).toEqual([
        expect.objectContaining({
          id: b.id,
          code: ApiCode.INVITATION_NOT_FOUND,
        }),
      ]);
      const [row] = await db
        .select()
        .from(schema.invitations)
        .where(eq(schema.invitations.id, a.id));
      expect(row.status).toBe("revoked");
    });

    it("resend resends pending invitations", async () => {
      await seed("auth0|handlers-resend");
      const a = await invite("a@example.com");
      const out = await BULK_ACTION_HANDLERS["invitation.resend"](
        ctx(),
        { kind: "invitation" },
        [a.id],
        { sendEmail: false }
      );
      expect(out).toEqual({ succeeded: [a.id], invalid: [], skipped: [] });
    });
  });
});
