import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

/** Any drizzle client: only `execute` is used. */
interface SqlClient {
  execute: (query: SQL) => PromiseLike<unknown>;
}

/**
 * #1470: run `fn` as if this release had been applied at `appliedAt` (or
 * with no release time recorded, for `null`): the time its migration
 * records on the function it creates, restored after.
 */
export async function asIfReleasedAt(
  db: SqlClient,
  appliedAt: number | null,
  fn: () => Promise<void>
): Promise<void> {
  const [{ note }] = (await db.execute(
    sql`SELECT obj_description(
          'portalai_supported_shape(geometry)'::regprocedure, 'pg_proc'
        ) AS note`
  )) as Array<{ note: string | null }>;
  const set = (text: string | null) =>
    db.execute(
      sql.raw(
        `COMMENT ON FUNCTION portalai_supported_shape(geometry) IS ${
          text === null ? "NULL" : `'${text.replace(/'/g, "''")}'`
        }`
      )
    );
  await set(appliedAt === null ? null : `Applied at ${appliedAt}`);
  try {
    await fn();
  } finally {
    await set(note);
  }
}
