/**
 * The advisory lock on one org unit (#1349). A unit delete takes it
 * exclusively before its in-use check; a column-definition create or edit
 * that attaches the unit takes it shared before checking the unit is live,
 * so a unit can't be attached while it is being deleted.
 */

import crypto from "crypto";

import { sql } from "drizzle-orm";

import type { DbClient } from "../db/repositories/base.repository.js";

export const unitLockKey = (unitId: string): bigint =>
  crypto
    .createHash("sha256")
    .update(`units:${unitId}`)
    .digest()
    .readBigInt64BE(0);

/** Takes the unit's lock until `tx` ends: shared to attach, exclusive to delete. */
export async function lockUnit(
  unitId: string,
  mode: "shared" | "exclusive",
  tx: DbClient
): Promise<void> {
  const key = unitLockKey(unitId);
  await tx.execute(
    mode === "shared"
      ? sql`SELECT pg_advisory_xact_lock_shared(${key}::bigint)`
      : sql`SELECT pg_advisory_xact_lock(${key}::bigint)`
  );
}
