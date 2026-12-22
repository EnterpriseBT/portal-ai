import { sql } from "drizzle-orm";

import { db } from "../db/client.js";

type ScopeTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * #1370: the one place the platform function library's environment is set
 * up. Every path that evaluates user or agent SQL calls it inside that
 * statement's transaction, so a function behaves the same in `sql_query`, a
 * pin, a curated view, a map tile, dissolve or a bulk transform.
 *
 * Agent SQL can't qualify a function name, so the `platform` schema goes on
 * the search path. `pg_catalog` stays implicitly first, so a native function
 * never changes meaning. `SET LOCAL`: it ends with the transaction.
 */
export async function applyPlatformSqlScope(tx: ScopeTx): Promise<void> {
  await tx.execute(sql.raw("SET LOCAL search_path = platform, public"));
}

/**
 * #1370: runs one statement that evaluates agent SQL outside a SQL session
 * (bulk transform reads on the API's own connection) in a transaction with
 * the platform scope, so it resolves functions exactly as `sql_query` does.
 */
export async function executeWithPlatformScope(text: string): Promise<unknown> {
  return db.transaction(async (tx) => {
    await applyPlatformSqlScope(tx);
    return tx.execute(sql.raw(text));
  });
}
