/**
 * #1232 walk: `entity_record_delete` soft-deleted `entity_records` but left
 * the `er__<id>` wide row live, so a record the agent deleted stayed in every
 * query, chart and map. Since #1470 a record's delete removes its wide row.
 *
 * Scans the API source (tests excluded): a file that soft-deletes records by
 * id must also delete their wide rows. Bulk paths reap through their own
 * wide-table calls and don't use these two methods.
 */
import { describe, it, expect } from "@jest/globals";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const apiSrc = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" ? [] : sourceFiles(path);
    }
    return path.endsWith(".ts") ? [path] : [];
  });
}

describe("record deletes remove the wide row (#1232, #1470)", () => {
  it("every file that soft-deletes records by id deletes their wide rows", () => {
    const deleting = sourceFiles(apiSrc).filter((f) =>
      /entityRecords\.softDelete(Many)?\(/.test(readFileSync(f, "utf8"))
    );
    const unmarked = deleting
      .filter(
        (f) => !readFileSync(f, "utf8").includes("deleteByEntityRecordIds(")
      )
      .map((f) => relative(apiSrc, f));

    expect(deleting.length).toBeGreaterThanOrEqual(2);
    expect(unmarked).toEqual([]);
  });
});
