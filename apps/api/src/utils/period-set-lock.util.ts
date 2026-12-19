/**
 * The per-org advisory lock every period-set write, delete and reference
 * change takes (#1350), so a delete's in-use check and a referrer's insert
 * can't interleave.
 */

import crypto from "crypto";

import { sql } from "drizzle-orm";

import type { DbClient } from "../db/repositories/base.repository.js";

export const periodSetsLockKey = (organizationId: string): bigint =>
  crypto
    .createHash("sha256")
    .update(`period_sets:${organizationId}`)
    .digest()
    .readBigInt64BE(0);

/** Takes the org's period-set lock until `tx` ends. */
export async function lockPeriodSets(
  organizationId: string,
  tx: DbClient
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(${periodSetsLockKey(organizationId)}::bigint)`
  );
}
