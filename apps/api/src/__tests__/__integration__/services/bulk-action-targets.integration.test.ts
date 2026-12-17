import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import type { FilterExpression } from "@portalai/core/contracts";
import { BULK_ACTIONS } from "@portalai/core/registries";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  BULK_TARGETS,
  idsBatch,
} from "../../../services/bulk-action/targets.js";
import type { PermissionContext } from "../../../services/permission.service.js";
import { allowForUser, teardownOrg } from "../utils/application.util.js";
import {
  addOrgMember,
  seedRecordEntity,
  type RecordEntityFixture,
} from "../utils/record-entity-fixture.util.js";

// #1304: how a bulk action authorizes its start and walks its rows.

const records = BULK_TARGETS.entity_record;
const del = BULK_ACTIONS["entity_record.delete"];
const encode = (e: FilterExpression) =>
  Buffer.from(JSON.stringify(e)).toString("base64");

describe("bulk-action targets (#1304)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let f: RecordEntityFixture;
  let owner: PermissionContext;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  async function seed(sub: string) {
    f = await seedRecordEntity(db, sub);
    owner = {
      userId: f.userId,
      organizationId: f.organizationId,
      roles: ["owner"],
    };
  }
  const target = () => ({
    kind: "entity_record" as const,
    connectorEntityId: f.connectorEntityId,
  });

  describe("records: authorizeStart", () => {
    it("allows write on a writable entity", async () => {
      await seed("auth0|targets-allow");
      await expect(
        records.authorizeStart(owner, target(), del)
      ).resolves.toBeUndefined();
    });

    it("an entity in another org is not found", async () => {
      await seed("auth0|targets-xorg");
      const other = await seedRecordEntity(db, "auth0|targets-xorg-2");
      await expect(
        records.authorizeStart(
          owner,
          { kind: "entity_record", connectorEntityId: other.connectorEntityId },
          del
        )
      ).rejects.toMatchObject({
        status: 404,
        code: ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
      });
    });

    it("read without write is refused, naming the permission", async () => {
      await seed("auth0|targets-readonly");
      const memberId = await addOrgMember(db, f.organizationId);
      await allowForUser(db, {
        organizationId: f.organizationId,
        userId: memberId,
        verb: "read",
        resourceType: "entity",
      });
      await expect(
        records.authorizeStart(
          {
            userId: memberId,
            organizationId: f.organizationId,
            roles: ["member"],
          },
          target(),
          del
        )
      ).rejects.toMatchObject({ status: 403, code: ApiCode.PERMISSION_DENIED });
    });

    it("a connector with writes off is refused as a record write is", async () => {
      await seed("auth0|targets-synced");
      await db
        .update(schema.connectorInstances)
        .set({ enabledCapabilityFlags: { read: true, write: false } } as never)
        .where(eq(schema.connectorInstances.id, f.connectorInstanceId));
      await expect(
        records.authorizeStart(owner, target(), del)
      ).rejects.toMatchObject({
        status: 422,
        code: ApiCode.CONNECTOR_INSTANCE_WRITE_DISABLED,
      });
    });
  });

  describe("records: count and nextBatch", () => {
    it("walks every matching record in (created, id) order, a page at a time", async () => {
      await seed("auth0|targets-walk");
      const t0 = Date.now() - 10_000;
      const ids = await f.insertRecords(
        [0, 1, 2, 3, 4].map((i) => ({
          data: { label: `R${i}`, region: "NA" },
          created: t0 + i,
        }))
      );
      const selection = { kind: "filter" as const };
      const fence = Date.now();
      expect(await records.count(owner, target(), selection, fence)).toBe(5);

      const seen: string[] = [];
      let cursor: string | null = null;
      for (let guard = 0; guard < 10; guard++) {
        const batch = await records.nextBatch(
          owner,
          target(),
          selection,
          fence,
          cursor,
          2
        );
        seen.push(...batch.ids);
        cursor = batch.cursor;
        if (cursor === null) break;
      }
      expect(seen).toEqual(ids);
    });

    it("leaves out records created after the fence", async () => {
      await seed("auth0|targets-fence");
      const fence = Date.now() - 5_000;
      const [before] = await f.insertRecords([
        { data: { label: "old" }, created: fence - 1 },
        { data: { label: "new" }, created: fence + 1 },
      ]);
      const selection = { kind: "filter" as const };
      expect(await records.count(owner, target(), selection, fence)).toBe(1);
      const batch = await records.nextBatch(
        owner,
        target(),
        selection,
        fence,
        null,
        10
      );
      expect(batch).toEqual({ ids: [before], cursor: null });
    });

    it("narrows by the list's filter and search", async () => {
      await seed("auth0|targets-filter");
      const ids = await f.insertRecords([
        { data: { label: "Acme", region: "EMEA" } },
        { data: { label: "Globex", region: "EMEA" } },
        { data: { label: "Acme NA", region: "NA" } },
      ]);
      const selection = {
        kind: "filter" as const,
        search: "acme",
        filters: encode({
          combinator: "and",
          conditions: [{ field: "region", operator: "eq", value: "EMEA" }],
        } as FilterExpression),
      };
      const fence = Date.now();
      expect(await records.count(owner, target(), selection, fence)).toBe(1);
      const batch = await records.nextBatch(
        owner,
        target(),
        selection,
        fence,
        null,
        10
      );
      expect(batch.ids).toEqual([ids[0]]);
    });

    it("an ids selection walks the given ids, sorted, whether or not they exist", async () => {
      await seed("auth0|targets-ids");
      const selection = { kind: "ids" as const, ids: ["c", "a", "b"] };
      expect(await records.count(owner, target(), selection, Date.now())).toBe(
        3
      );
      const first = await records.nextBatch(
        owner,
        target(),
        selection,
        Date.now(),
        null,
        2
      );
      expect(first).toEqual({ ids: ["a", "b"], cursor: "b" });
      expect(
        await records.nextBatch(owner, target(), selection, Date.now(), "b", 2)
      ).toEqual({ ids: ["c"], cursor: null });
    });
  });

  describe("seats: authorizeStart", () => {
    it("checks the action's permission", async () => {
      await seed("auth0|targets-seat");
      const memberId = await addOrgMember(db, f.organizationId);
      const member = {
        userId: memberId,
        organizationId: f.organizationId,
        roles: ["member" as const],
      };
      await expect(
        BULK_TARGETS.member.authorizeStart(
          owner,
          { kind: "member" },
          BULK_ACTIONS["member.remove"]
        )
      ).resolves.toBeUndefined();
      await expect(
        BULK_TARGETS.member.authorizeStart(
          member,
          { kind: "member" },
          BULK_ACTIONS["member.remove"]
        )
      ).rejects.toMatchObject({ status: 403, code: ApiCode.PERMISSION_DENIED });
    });
  });
});

describe("idsBatch (#1304)", () => {
  it("returns a batch and the anchor after it, null once nothing remains", () => {
    expect(idsBatch(["b", "a"], null, 5)).toEqual({
      ids: ["a", "b"],
      cursor: null,
    });
    expect(idsBatch(["a", "b", "c"], "a", 1)).toEqual({
      ids: ["b"],
      cursor: "b",
    });
    expect(idsBatch(["a"], "a", 1)).toEqual({ ids: [], cursor: null });
  });
});
