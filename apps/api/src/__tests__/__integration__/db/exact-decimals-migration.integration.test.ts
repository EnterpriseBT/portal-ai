import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";

import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

/**
 * #1349: 0161 trades number columns' canonical format for a scale and a
 * unit, folds mappings' `currency` / `precision:N` formats into the column's
 * scale, and validates the new CHECKs. The test database already carries the
 * migration, so each case drops the CHECKs, seeds pre-migration rows, replays
 * the CHECK, data and VALIDATE statements, and rolls everything back.
 */
describe("0161 exact-decimals-units (#1349)", () => {
  let connection!: ReturnType<typeof postgres>;
  let orgId: string;

  const statements = readFileSync(
    join(process.cwd(), "drizzle/0161_exact-decimals-units.sql"),
    "utf8"
  )
    .split("--> statement-breakpoint")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  // From the first CHECK on: the CHECKs (NOT VALID), the data step, VALIDATE.
  const replay = statements.slice(
    statements.findIndex((s) => s.includes(" CHECK ("))
  );
  const CHECKS = [
    "column_definitions_number_fields_check",
    "column_definitions_one_named_unit_check",
    "column_definitions_number_canonical_format_check",
    "column_definitions_scale_range_check",
  ];

  type Tx = postgres.TransactionSql;
  class Rollback extends Error {}

  /** Runs `body` against pre-migration state, then the migration, then rolls back. */
  async function withPreMigration(
    seed: (tx: Tx) => Promise<void>,
    assert: (tx: Tx) => Promise<void>
  ) {
    await connection
      .begin(async (tx) => {
        for (const name of CHECKS) {
          await tx.unsafe(
            `ALTER TABLE "column_definitions" DROP CONSTRAINT "${name}"`
          );
        }
        await seed(tx);
        for (const s of replay) await tx.unsafe(s);
        await assert(tx);
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
  }

  const now = Date.now();
  async function column(
    tx: Tx,
    type: string,
    canonicalFormat: string | null,
    extra: { scale?: number } = {}
  ): Promise<string> {
    const id = generateId();
    await tx`
      INSERT INTO column_definitions
        (id, created, created_by, organization_id, key, label, type,
         canonical_format, system, scale)
      VALUES (${id}, ${now}, 'SYSTEM_TEST', ${orgId}, ${"k_" + id.slice(0, 8)},
        'L', ${type}, ${canonicalFormat}, false, ${extra.scale ?? null})`;
    return id;
  }

  let entityId: string;
  async function mapping(tx: Tx, columnId: string, format: string | null) {
    const id = generateId();
    await tx`
      INSERT INTO field_mappings
        (id, created, created_by, organization_id, connector_entity_id,
         column_definition_id, source_field, is_primary_key, normalized_key,
         required, format)
      VALUES (${id}, ${now}, 'SYSTEM_TEST', ${orgId}, ${entityId}, ${columnId},
        ${"f_" + id.slice(0, 8)}, false, ${"n_" + id.slice(0, 8)}, false,
        ${format})`;
    return id;
  }

  const read = async (tx: Tx, id: string) =>
    (
      await tx`
        SELECT scale, unit_currency, unit_builtin, canonical_format
        FROM column_definitions WHERE id = ${id}`
    )[0];

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    const db = drizzle(connection, { schema });
    await teardownOrg(db);
    ({ organizationId: orgId } = await seedUserAndOrg(
      db,
      "auth0|exact-decimals-migration"
    ));
    const defId = generateId();
    await db.insert(schema.connectorDefinitions).values({
      id: defId,
      slug: `slug-${defId}`,
      display: "Test",
      category: "crm",
      authType: "none",
      configSchema: null,
      capabilityFlags: { sync: true, read: true, write: false },
      isActive: true,
      version: "1.0.0",
      created: now,
      createdBy: "SYSTEM_TEST",
    } as never);
    const instanceId = generateId();
    await db.insert(schema.connectorInstances).values({
      id: instanceId,
      connectorDefinitionId: defId,
      organizationId: orgId,
      name: "Test",
      status: "active",
      created: now,
      createdBy: "SYSTEM_TEST",
    } as never);
    entityId = generateId();
    await db.insert(schema.connectorEntities).values({
      id: entityId,
      organizationId: orgId,
      connectorInstanceId: instanceId,
      key: `entity_${entityId.slice(0, 8)}`,
      label: "Test",
      created: now,
      createdBy: "SYSTEM_TEST",
    } as never);
  });

  afterEach(async () => {
    await connection.end();
  });

  it("maps every canonical format in the table, and clears the format", async () => {
    const cases: Array<
      [string | null, string | null, string | null, number | null]
    > = [
      ["$#,##0.00", "USD", null, 2],
      ["€#,##0.00", "EUR", null, 2],
      ["£#,##0.00", "GBP", null, 2],
      ["¥#,##0", "JPY", null, 0],
      ["#,##0.00", null, null, 2],
      ["#,##0.000", null, null, 3],
      ["#,##0", null, null, 0],
      ["0.00%", null, "percent", 2],
      ["0.0 bananas", null, null, null],
      [null, null, null, null],
    ];
    const ids: string[] = [];
    await withPreMigration(
      async (tx) => {
        for (const [format] of cases)
          ids.push(await column(tx, "number", format));
      },
      async (tx) => {
        for (const [i, [, currency, builtin, scale]] of cases.entries()) {
          expect(await read(tx, ids[i])).toEqual({
            scale,
            unit_currency: currency,
            unit_builtin: builtin,
            canonical_format: null,
          });
        }
      }
    );
  });

  it("leaves other types' canonical format alone", async () => {
    let id = "";
    await withPreMigration(
      async (tx) => {
        id = await column(tx, "string", "lowercase");
      },
      async (tx) => {
        expect(await read(tx, id)).toMatchObject({
          canonical_format: "lowercase",
          scale: null,
        });
      }
    );
  });

  it("folds agreeing mapping formats into an unscaled column's scale", async () => {
    let currency = "";
    let precision = "";
    let mixed = "";
    let scaled = "";
    const mappingIds: string[] = [];
    await withPreMigration(
      async (tx) => {
        currency = await column(tx, "number", null);
        mappingIds.push(await mapping(tx, currency, "currency"));
        mappingIds.push(await mapping(tx, currency, "precision:2"));
        precision = await column(tx, "number", null);
        mappingIds.push(await mapping(tx, precision, "precision:4"));
        mappingIds.push(await mapping(tx, precision, null));
        mixed = await column(tx, "number", null);
        mappingIds.push(await mapping(tx, mixed, "precision:1"));
        mappingIds.push(await mapping(tx, mixed, "precision:3"));
        scaled = await column(tx, "number", "#,##0");
        mappingIds.push(await mapping(tx, scaled, "currency"));
      },
      async (tx) => {
        expect((await read(tx, currency)).scale).toBe(2);
        expect((await read(tx, precision)).scale).toBe(4);
        // Disagreeing mappings leave the column exact.
        expect((await read(tx, mixed)).scale).toBe(null);
        // A scale from the column's own format wins.
        expect((await read(tx, scaled)).scale).toBe(0);
        const formats = await tx`
          SELECT format FROM field_mappings WHERE id IN ${tx(mappingIds)}`;
        expect(formats.every((r) => r.format === null)).toBe(true);
      }
    );
  });

  it("caps a folded precision at 12 places", async () => {
    let id = "";
    await withPreMigration(
      async (tx) => {
        id = await column(tx, "number", null);
        await mapping(tx, id, "precision:20");
      },
      async (tx) => {
        expect((await read(tx, id)).scale).toBe(12);
      }
    );
  });

  // #1349 review: free text held any digits; a long run can't overflow int.
  it("caps a precision too long for an integer, rather than failing", async () => {
    let id = "";
    await withPreMigration(
      async (tx) => {
        id = await column(tx, "number", null);
        await mapping(tx, id, "precision:99999999999999999999");
      },
      async (tx) => {
        expect((await read(tx, id)).scale).toBe(12);
      }
    );
  });

  it("leaves a mapping's other formats alone", async () => {
    let id = "";
    let eu = "";
    await withPreMigration(
      async (tx) => {
        id = await column(tx, "number", null);
        eu = await mapping(tx, id, "eu");
      },
      async (tx) => {
        const [row] =
          await tx`SELECT format FROM field_mappings WHERE id = ${eu}`;
        expect(row.format).toBe("eu");
      }
    );
  });

  it("validates the CHECKs, which then refuse a number column with a format", async () => {
    await withPreMigration(
      async () => undefined,
      async (tx) => {
        const valid = await tx`
          SELECT conname, convalidated FROM pg_constraint
          WHERE conname IN ${tx(CHECKS)}`;
        expect(valid).toHaveLength(4);
        expect(valid.every((r) => r.convalidated)).toBe(true);
        await expect(
          tx.savepoint((sp) => column(sp as unknown as Tx, "number", "#,##0"))
        ).rejects.toThrow(/number_canonical_format_check/);
      }
    );
  });
});
