import { z } from "zod";

import { BoundsSchema } from "../plan/region.schema.js";
import { recordsAxisOf } from "../plan/index.js";
import type { DriftReport, LayoutPlan } from "../plan/index.js";

/**
 * #1009: what a replay skipped or read blank because the plan no longer fits
 * its workbook, in a typed shape commit and sync carry to the job result.
 * Bounds are 1-based, as stored on the plan.
 */
export const REPLAY_WARNINGS_MAX = 20;

/**
 * Fields both kinds carry. `recordsAxis` is the axis that holds the records
 * ("row" for records-are-rows, "column" for a transposed region, null for a
 * crosstab whose records are cells), so a message can say which lost lines
 * were records and which were fields. `targetEntityLabel` is the entity's
 * name, filled by the caller that knows it (commit), not by replay.
 */
const replayWarningBase = {
  regionId: z.string().min(1),
  sheet: z.string().min(1),
  targetEntityDefinitionId: z.string().min(1),
  targetEntityLabel: z.string().min(1).optional(),
  bounds: BoundsSchema,
  recordsAxis: z.enum(["row", "column"]).nullable(),
};

export const ReplayWarningSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("bounds-overflow"),
    ...replayWarningBase,
    sheetLastRow: z.number().int().min(0),
    sheetLastCol: z.number().int().min(0),
  }),
  z.object({
    kind: z.literal("sheet-missing"),
    ...replayWarningBase,
  }),
  // #1458: the region's entity had records, and this run read none, so all
  // of them were removed.
  z.object({
    kind: z.literal("records-emptied"),
    ...replayWarningBase,
    recordsRemoved: z.number().int().positive(),
  }),
]);
export type ReplayWarning = z.infer<typeof ReplayWarningSchema>;

interface WarningDetails {
  boundsOverflow?: { sheetLastRow: number; sheetLastCol: number };
}

/**
 * The plan's overflowing and orphaned regions, in plan order: the first
 * `REPLAY_WARNINGS_MAX`, with `omitted` counting the rest so the job result
 * can't scale with the plan.
 *
 * `emptied` (#1458) maps a target to the records its region lost because it
 * read none this run; that region's warning says so instead of naming the
 * overflow. A missing sheet's region is never emptied: its records are kept.
 */
export function summarizeReplayWarnings(
  plan: LayoutPlan,
  drift: DriftReport,
  emptied: ReadonlyMap<string, number> = new Map()
): { warnings: ReplayWarning[]; omitted: number } {
  const driftByRegion = new Map(drift.regionDrifts.map((d) => [d.regionId, d]));
  const all: ReplayWarning[] = [];
  for (const region of plan.regions) {
    const regionDrift = driftByRegion.get(region.id);
    const recordsRemoved = emptied.get(region.targetEntityDefinitionId) ?? 0;
    if (!regionDrift && recordsRemoved === 0) continue;
    const base = {
      regionId: region.id,
      sheet: region.sheet,
      targetEntityDefinitionId: region.targetEntityDefinitionId,
      bounds: { ...region.bounds },
      recordsAxis: recordsAxisOf(region) ?? null,
    };
    if (regionDrift?.kinds.includes("sheet-missing")) {
      all.push({ kind: "sheet-missing", ...base });
      continue;
    }
    if (recordsRemoved > 0) {
      all.push({ kind: "records-emptied", ...base, recordsRemoved });
      continue;
    }
    if (!regionDrift) continue;
    const overflow = (regionDrift.details as WarningDetails | undefined)
      ?.boundsOverflow;
    if (regionDrift.kinds.includes("bounds-overflow") && overflow) {
      all.push({
        kind: "bounds-overflow",
        ...base,
        sheetLastRow: overflow.sheetLastRow,
        sheetLastCol: overflow.sheetLastCol,
      });
    }
  }
  return {
    warnings: all.slice(0, REPLAY_WARNINGS_MAX),
    omitted: Math.max(0, all.length - REPLAY_WARNINGS_MAX),
  };
}
