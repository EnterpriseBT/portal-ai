/**
 * Integration tests for the period set repositories (#1350), against the
 * real Postgres the integration setup provides.
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import { generatePeriods } from "@portalai/core/utils";
import type { PeriodSetDefinition } from "@portalai/core/models";

import { PeriodSetsRepository } from "../../../../db/repositories/period-sets.repository.js";
import { PeriodSetPeriodsRepository } from "../../../../db/repositories/period-set-periods.repository.js";
import { PeriodSetReferencesRepository } from "../../../../db/repositories/period-set-references.repository.js";
import type { DbClient } from "../../../../db/repositories/base.repository.js";
import * as schema from "../../../../db/schema/index.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../../utils/application.util.js";

type Db = ReturnType<typeof drizzle>;

const WEEKLY: PeriodSetDefinition = {
  kind: "pattern",
  unit: "weeks",
  anchor: {
    type: "fixed",
    yearEnd: { weekday: 6, month: 1, rule: "nearest" },
  },
  periodWeeks: [1],
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy} W{n}",
};

const QUARTERS: PeriodSetDefinition = {
  kind: "pattern",
  unit: "months",
  anchor: { type: "fiscal_year" },
  monthsPerPeriod: 3,
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy} Q{n}",
};

describe("Period set repositories Integration Tests (#1350)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: Db;
  let client!: DbClient;
  const sets = new PeriodSetsRepository();
  const periods = new PeriodSetPeriodsRepository();
  const refs = new PeriodSetReferencesRepository();
  let orgId: string;
  let otherOrgId: string;
  let userId: string;

  async function seedOrg(): Promise<{ orgId: string; userId: string }> {
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    return { orgId: org.id, userId: user.id };
  }

  const createSet = (
    key: string,
    definition: PeriodSetDefinition,
    opts: { organizationId?: string; isFiscalYear?: boolean } = {}
  ) =>
    sets.create(
      {
        id: generateId(),
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
        organizationId: opts.organizationId ?? orgId,
        key,
        name: key,
        kind: definition.kind,
        definition,
        isFiscalYear: opts.isFiscalYear ?? false,
      },
      client
    );

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    client = db as unknown as DbClient;
    await teardownOrg(db);
    const a = await seedOrg();
    const b = await seedOrg();
    orgId = a.orgId;
    userId = a.userId;
    otherOrgId = b.orgId;
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("writes a weekly set's ~10.4k periods in chunks and replaces them whole", async () => {
    const set = await createSet("weeks", WEEKLY);
    const generated = generatePeriods(WEEKLY, null);
    expect(generated.length).toBeGreaterThan(10_000);

    expect(await periods.replaceForSet(orgId, set.id, generated, client)).toBe(
      generated.length
    );
    const spans = await periods.spans([set.id], client);
    expect(spans.get(set.id)).toEqual({
      periodSetId: set.id,
      periodCount: generated.length,
      firstStart: generated[0]!.start,
      lastEnd: generated[generated.length - 1]!.end,
    });

    // A rewrite replaces, never appends.
    await periods.replaceForSet(orgId, set.id, generated.slice(0, 3), client);
    expect(
      (await periods.spans([set.id], client)).get(set.id)?.periodCount
    ).toBe(3);
  });

  it("finds a period by date and by name, and reads a range", async () => {
    const set = await createSet("quarters", QUARTERS);
    const generated = generatePeriods(QUARTERS, {
      definition: {
        ...QUARTERS,
        anchor: { type: "fixed", startMonth: 2, startDay: 1 },
        monthsPerPeriod: 12,
        nameTemplate: "FY{fy}",
      },
    });
    await periods.replaceForSet(orgId, set.id, generated, client);

    expect(await periods.findAt(set.id, "2025-06-01", client)).toMatchObject({
      name: "FY2026 Q2",
      start: "2025-05-01",
      end: "2025-07-31",
    });
    expect(
      await periods.findByName(
        set.id,
        "FY2026 Q1",
        { fiscalYear: null, date: "2025-01-01" },
        client
      )
    ).toMatchObject({
      start: "2025-02-01",
      end: "2025-04-30",
    });
    const range = await periods.findForSet(
      set.id,
      { from: "2025-04-15", to: "2025-08-01" },
      client
    );
    expect(range.map((p) => p.name)).toEqual([
      "FY2026 Q1",
      "FY2026 Q2",
      "FY2026 Q3",
    ]);
  });

  it("keeps keys unique per org among live sets, and one fiscal year per org", async () => {
    await createSet("quarters", QUARTERS, { isFiscalYear: true });
    await expect(createSet("quarters", QUARTERS)).rejects.toThrow();
    // Another org may use the same key and hold its own fiscal year.
    await createSet("quarters", QUARTERS, {
      organizationId: otherOrgId,
      isFiscalYear: true,
    });
    await expect(
      createSet("other", QUARTERS, { isFiscalYear: true })
    ).rejects.toThrow();

    await sets.clearFiscalYear(orgId, userId, client);
    expect(await sets.findFiscalYear(orgId, client)).toBeNull();
    const marked = await createSet("other", QUARTERS, { isFiscalYear: true });
    expect((await sets.findFiscalYear(orgId, client))?.id).toBe(marked.id);
    expect(await sets.countByOrganization(orgId, client)).toBe(2);
    expect(
      (await sets.findFollowingFiscalYear(orgId, client)).map((s) => s.key)
    ).toEqual(["other", "quarters"]);
  });

  it("refuses to delete a referenced set (RESTRICT) and cascades its periods", async () => {
    const set = await createSet("goal", QUARTERS);
    await periods.replaceForSet(
      orgId,
      set.id,
      generatePeriods(QUARTERS, null).slice(0, 4),
      client
    );
    const pinId = generateId();
    await refs.replaceForReferrer(
      orgId,
      "pin",
      pinId,
      [set.id, set.id],
      client
    );
    expect(await refs.countBySet(set.id, client)).toBe(1);

    await expect(sets.hardDelete(set.id, client)).rejects.toThrow();

    await refs.replaceForReferrer(orgId, "pin", pinId, [], client);
    expect(await refs.findBySet(set.id, client)).toEqual([]);
    expect(await sets.hardDelete(set.id, client)).toBe(true);
    const left = await db
      .select()
      .from(schema.periodSetPeriods)
      .where(eq(schema.periodSetPeriods.periodSetId, set.id));
    expect(left).toHaveLength(0);
  });

  it("scopes by-id reads to the org", async () => {
    const set = await createSet("mine", QUARTERS);
    expect((await sets.findInOrganization(orgId, set.id, client))?.key).toBe(
      "mine"
    );
    expect(
      await sets.findInOrganization(otherOrgId, set.id, client)
    ).toBeNull();
    expect(await sets.findByKey(otherOrgId, "mine", client)).toBeNull();
  });
});
