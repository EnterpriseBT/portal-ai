/**
 * The only module that imports sql-formatter (#1220), reached only through
 * `import()` in `code-format.util.ts`. It names just the PostgreSQL dialect:
 * a dynamic `import("sql-formatter")` takes the whole namespace, so every
 * dialect ships (≈61 KB brotli against ≈18 KB). Filters run on PostgreSQL.
 */

import { formatDialect, postgresql } from "sql-formatter";

/** Lays out a filter; throws the parser's error, which names a line and column. */
export function formatPostgres(text: string): string {
  return formatDialect(text, {
    dialect: postgresql,
    keywordCase: "preserve",
    tabWidth: 2,
  });
}
