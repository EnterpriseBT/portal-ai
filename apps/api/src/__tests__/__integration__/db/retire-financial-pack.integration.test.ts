/**
 * #1370: migration 0167 retires the Financial toolpack. Its station rows are
 * soft-deleted by the system principal and tier rows stop listing it. A
 * station whose only pack was Financial stays live, with no packs. Both
 * statements match nothing on a second run.
 *
 * The global setup has already applied 0167, so each case seeds `financial`
 * rows and re-runs the migration's SQL in a transaction with the setting
 * set, the way db-migrate runs it.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import {
  createOrganization,
  createUser,
  generateId,
  teardownOrg,
} from "../utils/application.util.js";

const PRINCIPAL = process.env.SYSTEM_ID!;

const MIGRATION = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../drizzle/0167_retire-financial-pack.sql"
  ),
  "utf8"
);
const STATEMENTS = MIGRATION.split("--> statement-breakpoint")
  .map((s) => s.trim())
  .filter(Boolean);

describe("0167 retire-financial-pack (#1370)", () => {
  let connection!: ReturnType<typeof postgres>;
  let d!: ReturnType<typeof drizzle>;
  let ownerId!: string;
  const createdTiers: string[] = [];

  async function runMigration() {
    await connection.begin(async (tx) => {
      await tx`SELECT set_config('portalai.system_id', ${PRINCIPAL}, true)`;
      for (const stmt of STATEMENTS) await tx.unsafe(stmt);
    });
  }

  /** A live station in a new org carrying `slugs`. */
  async function seedStation(slugs: string[]): Promise<string> {
    const org = createOrganization(ownerId);
    await d.insert(schema.organizations).values(org as never);
    const id = generateId();
    const base = {
      created: Date.now(),
      createdBy: ownerId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    };
    await d.insert(schema.stations).values({
      id,
      organizationId: org.id,
      name: "Finance",
      description: null,
      ...base,
    } as never);
    for (const builtinSlug of slugs) {
      await d.insert(schema.stationToolpacks).values({
        id: generateId(),
        stationId: id,
        builtinSlug,
        organizationToolpackId: null,
        ...base,
      } as never);
    }
    return id;
  }

  async function seedTier(builtinToolpacks: string[]): Promise<string> {
    const slug = `m0167-${generateId()}`;
    createdTiers.push(slug);
    await d.insert(schema.tiers).values({
      id: generateId(),
      created: Date.now(),
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      slug,
      displayName: slug,
      periodKind: "monthly",
      periodAnchorDay: 1,
      overage: "hard-deny",
      freeUnitsPerPeriod: null,
      freeRatePerMin: null,
      meteredUnitsPerPeriod: null,
      meteredRatePerMin: null,
      expensiveUnitsPerPeriod: null,
      expensiveRatePerMin: null,
      perToolCaps: null,
      stripePriceId: null,
      selectable: true,
      builtinToolpacks,
      customToolpacks: false,
      cta: "none",
      description: null,
      visibleToOrganizationId: null,
    } as never);
    return slug;
  }

  async function packsOf(stationId: string) {
    return connection`
      SELECT builtin_slug, deleted, deleted_by FROM station_toolpacks
      WHERE station_id = ${stationId}
      ORDER BY builtin_slug`;
  }

  async function tierPacks(slug: string): Promise<string[]> {
    const [row] =
      await connection`SELECT builtin_toolpacks FROM tiers WHERE slug = ${slug}`;
    return row.builtin_toolpacks as string[];
  }

  beforeEach(async () => {
    connection = postgres(process.env.DATABASE_URL!, { max: 1 });
    d = drizzle(connection, { schema });
    await teardownOrg(d);
    const owner = createUser(`auth0|m0167-${generateId()}`);
    await d.insert(schema.users).values(owner as never);
    ownerId = owner.id as string;
  });

  afterEach(async () => {
    if (createdTiers.length > 0) {
      await d
        .delete(schema.tiers)
        .where(inArray(schema.tiers.slug, createdTiers));
      createdTiers.length = 0;
    }
    await teardownOrg(d);
    await connection.end();
  });

  it("retires the station rows as the system principal and keeps the other packs", async () => {
    const station = await seedStation([
      "data_query",
      "financial",
      "statistics",
    ]);

    await runMigration();

    const rows = await packsOf(station);
    const live = rows.filter((r) => r.deleted === null);
    expect(live.map((r) => r.builtin_slug)).toEqual([
      "data_query",
      "statistics",
    ]);
    const [retired] = rows.filter((r) => r.builtin_slug === "financial");
    expect(retired.deleted).not.toBeNull();
    expect(retired.deleted_by).toBe(PRINCIPAL);
  });

  it("strips the slug from tier rows and leaves the rest in order", async () => {
    const tier = await seedTier(["data_query", "financial", "web_search"]);
    const untouched = await seedTier(["data_query", "statistics"]);

    await runMigration();

    expect(await tierPacks(tier)).toEqual(["data_query", "web_search"]);
    expect(await tierPacks(untouched)).toEqual(["data_query", "statistics"]);
  });

  it("leaves a station whose only pack was Financial live, with no packs, and changes nothing on a second run", async () => {
    const station = await seedStation(["financial"]);
    const tier = await seedTier(["financial"]);

    await runMigration();
    const [first] = await packsOf(station);
    await runMigration();

    const [station_row] =
      await connection`SELECT deleted FROM stations WHERE id = ${station}`;
    expect(station_row.deleted).toBeNull();
    const rows = await packsOf(station);
    expect(rows).toHaveLength(1);
    expect(rows[0].deleted).toBe(first.deleted);
    expect(await tierPacks(tier)).toEqual([]);
  });
});
