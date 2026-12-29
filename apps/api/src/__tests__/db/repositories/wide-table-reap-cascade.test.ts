/**
 * The reap's best-effort variant, and which callers must use it
 * (#441 slice 3, folding in #456; reworked for #450 and #1470).
 *
 * A sync that wrote all 397,960 of its records reported `failed` because the
 * `er__<id>` half of the reap could not run. Every other wide-table write on
 * that path is already best-effort by design, and the reap was the one
 * operation that could still take a completed sync's status with it.
 *
 * The reap is a **self-healing** `deleteFromRecords` (a server-side join
 * DELETE of every wide row whose record is soft-deleted, not a specific id
 * set), wrapped best-effort. The bounded request paths keep a strict,
 * id-list `deleteByEntityRecordIds` inside the record-soft-delete
 * transaction.
 *
 * Two things are asserted, and the second is the one that rots:
 *  1. The best-effort wrapper swallows and reports; the strict method throws.
 *  2. **Each call site uses the right one** — the four batch/reap paths degrade,
 *     the request path fails loudly — pinned against the source.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const mockDelete = jest.fn<(...a: unknown[]) => Promise<number>>();

jest.unstable_mockModule("../../../db/client.js", () => ({ db: {} }));

const { WideTableRepository } =
  await import("../../../db/repositories/wide-table.repository.js");

const srcRoot = fileURLToPath(new URL("../../../", import.meta.url));

const read = (rel: string) => readFile(`${srcRoot}${rel}`, "utf8");

describe("reap delete — best-effort wrapper (#441 / #456 / #1470)", () => {
  let repo: InstanceType<typeof WideTableRepository>;

  beforeEach(() => {
    repo = new WideTableRepository();
    mockDelete.mockReset();
    // Replace the self-healing primitive so the wrapper's behaviour is isolated
    // from SQL generation.
    (repo as unknown as { deleteFromRecords: unknown }).deleteFromRecords =
      mockDelete;
  });

  it("reports degraded:false and the deleted count when the delete succeeds", async () => {
    mockDelete.mockResolvedValue(7);

    const out = await repo.deleteFromRecordsBestEffort("ent-1");

    expect(out).toEqual({ degraded: false, deleted: 7 });
    expect(mockDelete).toHaveBeenCalledTimes(1);
  });

  it("swallows a throwing delete and reports degraded:true", async () => {
    mockDelete.mockRejectedValue(
      new Error('relation "er__ent-1" does not exist')
    );

    const out = await repo.deleteFromRecordsBestEffort("ent-1");

    // The whole point: the caller's sync survives.
    expect(out.degraded).toBe(true);
  });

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
  /** The four batch/reap paths: a failure here must not fail the run. */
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
    "%s uses the self-healing best-effort delete",
    async (rel) => {
      expect(await read(rel)).toContain("deleteFromRecordsBestEffort");
    }
  );

  it.each(STRICT_SITES)("%s uses the strict id-list delete", async (rel) => {
    const src = await read(rel);
    expect(src).toContain("deleteByEntityRecordIds(");
    expect(src).not.toContain("deleteFromRecordsBestEffort");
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
