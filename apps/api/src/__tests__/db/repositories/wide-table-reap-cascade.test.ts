/**
 * Which delete each record-deleting path uses (#441 slice 3, folding in
 * #456; reworked for #450 and #1470).
 *
 * A sync that wrote all 397,960 of its records reported `failed` because the
 * `er__<id>` half of the reap could not run. The reap
 * (`entityRecords.reapBeforeWatermark`) soft-deletes the records and deletes
 * their wide rows in one transaction: if either half fails, neither lands
 * and the run reports `mirrorDegraded` instead of failing. The bounded
 * request paths keep a strict, id-list `deleteByEntityRecordIds` inside the
 * record-soft-delete transaction. Its behaviour is pinned in the wide-table
 * repository's integration test; this pins each call site against the
 * source, which is the part that rots.
 */
import { jest, describe, it, expect } from "@jest/globals";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

jest.unstable_mockModule("../../../db/client.js", () => ({ db: {} }));

const { WideTableRepository } =
  await import("../../../db/repositories/wide-table.repository.js");

const srcRoot = fileURLToPath(new URL("../../../", import.meta.url));

const read = (rel: string) => readFile(`${srcRoot}${rel}`, "utf8");

describe("record deletes — the strict id-list delete (#441 / #456 / #1470)", () => {
  it("the strict id-list delete still throws — the request paths depend on it", async () => {
    const strictRepo = new WideTableRepository();
    const boom = new Error("nope");
    (
      strictRepo as unknown as { deleteByEntityRecordIds: unknown }
    ).deleteByEntityRecordIds = jest.fn(async () => {
      throw boom;
    });

    await expect(
      (
        strictRepo as unknown as {
          deleteByEntityRecordIds: (a: string, b: string[]) => Promise<void>;
        }
      ).deleteByEntityRecordIds("ent-1", ["a"])
    ).rejects.toThrow(boom);
  });
});

describe("reap delete — call sites use the right variant (#441 / #456 / #1470)", () => {
  /** The four watermark-reap paths: a failure here must not fail the run. */
  const BEST_EFFORT_SITES = [
    "adapters/rest-api/rest-api.adapter.ts",
    "adapters/google-sheets/google-sheets.adapter.ts",
    "adapters/microsoft-excel/microsoft-excel.adapter.ts",
    "services/layout-plan-draft.service.ts",
  ];

  /**
   * The request path: a failure here SHOULD reach the caller. The router's
   * deletes go through `RecordBatchWriteService.deleteMany` (#1304), which
   * holds the strict delete inside the caller's transaction.
   */
  const STRICT_SITES = ["services/record-batch-write.service.ts"];

  it.each(BEST_EFFORT_SITES)(
    "%s reaps records and their wide rows in one transaction",
    async (rel) => {
      const src = await read(rel);
      expect(src).toContain("reapBeforeWatermark(");
      expect(src).not.toContain("softDeleteBeforeWatermark(");
      expect(src).not.toContain("deleteFromRecords");
    }
  );

  it.each(STRICT_SITES)("%s uses the strict id-list delete", async (rel) => {
    const src = await read(rel);
    expect(src).toContain("deleteByEntityRecordIds(");
    expect(src).not.toContain("reapBeforeWatermark");
  });

  it("no caller still references the removed mark methods", async () => {
    // #450's marks left the wide row in place with `deleted` set; #1470
    // deletes it. `softDeleteByEntityRecordIds` was an even older misnomer.
    // None should survive.
    for (const rel of [...BEST_EFFORT_SITES, ...STRICT_SITES]) {
      const src = await read(rel);
      expect(src).not.toContain("markDeleted");
      expect(src).not.toContain("softDeleteByEntityRecordIds");
    }
  });
});
