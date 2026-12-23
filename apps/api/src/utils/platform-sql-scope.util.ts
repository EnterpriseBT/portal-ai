import { sql } from "drizzle-orm";

import { db } from "../db/client.js";

type ScopeTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** #1370: the org's period view, which the period functions read. Not a
 *  relation agent SQL may name (the relation gate refuses it), and the
 *  reader role reads it only through the functions' grant in the session. */
export const PERIOD_VIEW = "_period_set_periods";

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/**
 * The org's stored periods by their set's key, plus its marked fiscal set's
 * periods again under `fiscal_year`. A temp view created by the API's role,
 * so it reads `period_set_periods` with the API's privileges and the reader
 * needs only `SELECT` on the view. The org id is embedded, so no row of
 * another org can appear in it; both branches use
 * `period_set_periods_lookup_idx`. The built-in calendar sets aren't here:
 * the functions compute them.
 */
export function periodViewSql(organizationId: string): string {
  const org = literal(organizationId);
  const branch = (key: string, where: string) =>
    `SELECT ${key} AS set_key, p.ordinal, p.fiscal_year, p.name, p.start_date, p.end_date
     FROM public.period_set_periods p
     JOIN public.period_sets s ON s.id = p.period_set_id
     WHERE p.organization_id = ${org} AND s.organization_id = ${org}
       AND s.deleted IS NULL${where}`;
  return `CREATE TEMP VIEW ${PERIOD_VIEW} AS
${branch("s.key", "")}
UNION ALL
${branch("'fiscal_year'::text", " AND s.is_fiscal_year")}`;
}

/**
 * #1370: the one place the platform function library's environment is set
 * up. Every path that evaluates user or agent SQL calls it inside that
 * statement's transaction, so a function behaves the same in `sql_query`, a
 * pin, a curated view, a map tile, dissolve or a bulk transform.
 *
 * 1. Agent SQL can't qualify a function name, so the `platform` schema goes
 *    on the search path. `pg_catalog` stays implicitly first, so a native
 *    function never changes meaning. `SET LOCAL`: it ends with the
 *    transaction.
 * 2. The organization's period view (`periodViewSql`). A temp view outlives
 *    a committed transaction on a pooled connection, so a caller that
 *    commits drops it first (`executeWithPlatformScope`); a SQL session
 *    always rolls back and starts with `DISCARD TEMP`.
 */
export async function applyPlatformSqlScope(
  tx: ScopeTx,
  organizationId: string
): Promise<void> {
  for (const statement of platformScopeStatements(organizationId)) {
    await tx.execute(sql.raw(statement));
  }
}

/**
 * #1417: the platform scope as statements, in order, for a caller that holds
 * a reserved connection rather than a drizzle transaction (a whole-source
 * transform's compute). Run them inside that caller's own transaction.
 */
export function platformScopeStatements(organizationId: string): string[] {
  return [
    "SET LOCAL search_path = platform, public",
    `DROP VIEW IF EXISTS pg_temp.${PERIOD_VIEW}`,
    periodViewSql(organizationId),
  ];
}

/**
 * #1370: runs one statement that evaluates agent SQL outside a SQL session
 * (bulk transform reads on the API's own connection) in a transaction with
 * the platform scope, so it resolves functions exactly as `sql_query` does.
 * The period view is dropped before the commit, so the pooled connection
 * never keeps it (a failure rolls its creation back).
 */
export async function executeWithPlatformScope(
  organizationId: string,
  text: string
): Promise<unknown> {
  return db.transaction(async (tx) => {
    await applyPlatformSqlScope(tx, organizationId);
    const result = await tx.execute(sql.raw(text));
    await tx.execute(sql.raw(`DROP VIEW pg_temp.${PERIOD_VIEW}`));
    return result;
  });
}
