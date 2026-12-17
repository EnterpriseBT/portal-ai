import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import type { FilterExpression } from "@portalai/core/contracts";

import * as schema from "../../../db/schema/index.js";
import { DbService } from "../../../services/db.service.js";
import { EntityRecordFilterService } from "../../../services/entity-record-filter.service.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { teardownOrg } from "../utils/application.util.js";
import {
  seedRecordEntity,
  type RecordEntityFixture,
} from "../utils/record-entity-fixture.util.js";

// #1304: the record list's WHERE, shared by the list route and a bulk
// action's "all matching" selection, so both match the same rows.

const encode = (e: FilterExpression) =>
  Buffer.from(JSON.stringify(e)).toString("base64");

describe("EntityRecordFilterService.buildWhere (#1304)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let f: RecordEntityFixture;
  let ids: string[];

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

  async function seed() {
    f = await seedRecordEntity(db, "auth0|record-filter");
    ids = await f.insertRecords([
      { data: { label: "Acme", region: "NA" } },
      { data: { label: "Globex", region: "EMEA" } },
      { data: { label: "Acme EU", region: "EMEA" }, isValid: false },
    ]);
  }

  const match = async (
    q: Parameters<typeof EntityRecordFilterService.buildWhere>[1]
  ) => {
    const where = await EntityRecordFilterService.buildWhere(
      f.connectorEntityId,
      q
    );
    const rows = await DbService.repository.entityRecords.findHydratedMany(
      f.connectorEntityId,
      { where, includeData: false, limit: 50, offset: 0 }
    );
    return rows.map((r) => r.id).sort();
  };

  it("with nothing to narrow by, matches every record of the entity", async () => {
    await seed();
    expect(await match({})).toEqual([...ids].sort());
  });

  it("search is a case-insensitive literal substring over text columns", async () => {
    await seed();
    expect(await match({ search: "acme" })).toEqual([ids[0], ids[2]].sort());
    expect(await match({ search: "%" })).toEqual([]);
  });

  it("isValid narrows to valid or invalid records", async () => {
    await seed();
    expect(await match({ isValid: false })).toEqual([ids[2]]);
    expect(await match({ isValid: true })).toEqual([ids[0], ids[1]].sort());
  });

  it("applies a filter expression, combined with search", async () => {
    await seed();
    const filters = encode({
      combinator: "and",
      conditions: [{ field: "region", operator: "eq", value: "EMEA" }],
    } as FilterExpression);
    expect(await match({ filters })).toEqual([ids[1], ids[2]].sort());
    expect(await match({ filters, search: "acme" })).toEqual([ids[2]]);
  });

  it("refuses a malformed filter with the list route's 400", async () => {
    await seed();
    await expect(
      EntityRecordFilterService.buildWhere(f.connectorEntityId, {
        filters: "not-base64-json",
      })
    ).rejects.toMatchObject({
      status: 400,
      code: ApiCode.ENTITY_RECORD_INVALID_FILTER,
    });
  });
});
