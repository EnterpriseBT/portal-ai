/**
 * #1349: `UnitService` against the real Postgres: the per-org limit, the
 * in-use refusal's hidden count, and a delete racing a column attach.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { DbService } from "../../../services/db.service.js";
import { ColumnDefinitionValidationService } from "../../../services/column-definition-validation.service.js";
import { PermissionService } from "../../../services/permission.service.js";
import { MAX_ORG_UNITS, UnitService } from "../../../services/unit.service.js";
import {
  denyForUser,
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";

describe("UnitService (#1349)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;

  const ownerSet = () =>
    PermissionService.loadSet({
      userId: fx.ownerId,
      organizationId: fx.orgId,
      roles: ["owner"],
    });
  const desk = () =>
    UnitService.create(fx.orgId, fx.ownerId, {
      key: "desk",
      label: "Desks",
      suffix: "desks",
    }).then((r) => r.unit);
  const column = (unitId: string, label: string) => ({
    id: generateId(),
    organizationId: fx.orgId,
    key: `c_${generateId().replace(/-/g, "").slice(0, 8)}`,
    label,
    type: "number" as const,
    description: null,
    validationPattern: null,
    validationMessage: null,
    canonicalFormat: null,
    system: false,
    geoRole: null,
    scale: null,
    unitCurrency: null,
    unitBuiltin: null,
    unitOrgUnitId: unitId,
    created: Date.now(),
    createdBy: fx.ownerId,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  });

  beforeAll(() => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
  });

  afterAll(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  beforeEach(async () => {
    await teardownOrg(db);
    fx = await seedTenancyFixture(db, {
      owner: "auth0|unit-svc-owner",
      member: "auth0|unit-svc-member",
      otherOwner: "auth0|unit-svc-other",
    });
  });

  it(`refuses the ${MAX_ORG_UNITS + 1}th unit`, async () => {
    await db.insert(schema.units).values(
      Array.from({ length: MAX_ORG_UNITS }, (_, i) => ({
        id: generateId(),
        organizationId: fx.orgId,
        key: `u${i}`,
        label: `Unit ${i}`,
        suffix: `u${i}`,
        created: Date.now(),
        createdBy: fx.ownerId,
      })) as never
    );
    await expect(desk()).rejects.toMatchObject({
      code: ApiCode.UNIT_LIMIT_REACHED,
    });
  });

  it("counts the columns the caller can't read without naming them", async () => {
    const unit = await desk();
    await DbService.repository.columnDefinitions.create(
      column(unit.id, "Desk count")
    );
    await denyForUser(db, {
      organizationId: fx.orgId,
      userId: fx.memberId,
      verb: "read",
      resourceType: "column_definition",
    });
    const memberSet = await PermissionService.loadSet({
      userId: fx.memberId,
      organizationId: fx.orgId,
      roles: ["member"],
    });
    const err = await UnitService.remove(
      fx.orgId,
      fx.memberId,
      unit.id,
      memberSet
    ).catch((e) => e);
    expect(err).toMatchObject({
      code: ApiCode.UNIT_IN_USE,
      details: { referrers: [], hiddenCount: 1 },
    });
  });

  it("a delete waits for a column attaching the unit, then refuses", async () => {
    const unit = await desk();
    let attached!: () => void;
    const attaching = new Promise<void>((r) => (attached = r));

    const attach = DbService.transaction(async (tx) => {
      await ColumnDefinitionValidationService.assertOrgUnitAttachable(
        fx.orgId,
        unit.id,
        tx
      );
      attached();
      // Hold the shared lock while the delete starts.
      await new Promise((r) => setTimeout(r, 300));
      await DbService.repository.columnDefinitions.create(
        column(unit.id, "Desk count"),
        tx
      );
    });

    await attaching;
    const remove = UnitService.remove(
      fx.orgId,
      fx.ownerId,
      unit.id,
      await ownerSet()
    ).catch((e) => e);

    await attach;
    expect(await remove).toMatchObject({ code: ApiCode.UNIT_IN_USE });
  });

  it("an attach after a delete finds the unit gone", async () => {
    const unit = await desk();
    await UnitService.remove(fx.orgId, fx.ownerId, unit.id, await ownerSet());
    await expect(
      DbService.transaction((tx) =>
        ColumnDefinitionValidationService.assertOrgUnitAttachable(
          fx.orgId,
          unit.id,
          tx
        )
      )
    ).rejects.toMatchObject({ code: ApiCode.COLUMN_DEFINITION_UNIT_UNKNOWN });
  });
});
