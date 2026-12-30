import { sql } from "drizzle-orm";
import { UnrecoverableError } from "bullmq";

import { DISSOLVE_ZOOM_BANDS } from "@portalai/core/constants";
import type {
  DissolvePrecomputeResult,
  PinDefinerPrincipalType,
} from "@portalai/core/models";

import type { TypedJobProcessor } from "../jobs.worker.js";
import { db } from "../../db/client.js";
import {
  SyncLockService,
  DISSOLVE_LOCK_NAMESPACE,
} from "../../services/sync-lock.service.js";
import {
  PortalSqlService,
  resolveScopeHash,
  openSqlSession,
  userPrincipal,
  type SessionOptions,
  type SessionPrincipal,
  stationScope,
  barriersSafeToLift,
} from "../../services/portal-sql.service.js";
import { PinDefinerService } from "../../services/pin-definer.service.js";
import { PortalSqlReaderRoleService } from "../../services/portal-sql-reader-role.service.js";
import { OrganizationTimeZoneService } from "../../services/organization-time-zone.service.js";
import {
  tileSimplifyTolerance,
  coverageSnapTolerance,
  DISSOLVE_ALL_KEY,
} from "../../services/portal-map-tile.service.js";
import { SystemUtilities } from "../../utils/system.util.js";
import { createLogger } from "../../utils/logger.util.js";
import { ApiError } from "../../services/http.service.js";
import { ApiCode } from "../../constants/api-codes.constants.js";
import {
  assertRelationsAllowed,
  fenceSql,
  validatePortalSql,
} from "../../services/portal-sql-validation.util.js";
import { unwrapPgError } from "../../utils/pg-error.util.js";

const logger = createLogger({ module: "dissolve-precompute" });

/**
 * Off-request statement budget for a dissolve pass (#472, #532). Far above the
 * 10s tile budget because this runs in a background job, not on a tile request —
 * the point is to pay the simplify/union cost once, off the request path. The
 * individuals scan is ~10s/band; the merged coverage's single finest `ST_Union`
 * is the expensive step (measured 130–153s on a 211k @ ~226-vertex layer), which
 * this budget must clear or the merged pass fails degraded (individuals still
 * serve). The fine bands are the costly ones.
 */
const DISSOLVE_STATEMENT_TIMEOUT_MS = 180_000;

/** Max vertices per stored **merged-coverage** piece — `ST_Subdivide` splits the
 *  dissolved region so a tile clips only the pieces its envelope overlaps (via
 *  the GiST index), never one giant multipolygon. Individuals are never
 *  subdivided (each source polygon is already small). */
const SUBDIVIDE_MAX_VERTICES = 512;

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

/**
 * Precompute owner (#542): a pin or a transient message block. The rows, the
 * delete-then-insert idempotency, and the advisory lock all key on it.
 */
type Owner =
  | { kind: "pin"; portalResultId: string }
  | { kind: "message"; messageId: string; blockIndex: number };

/** SQL literal for the `(portal_result_id, message_id, block_index)` INSERT
 *  values — exactly one owner set (the DB CHECK enforces it). Ids are trusted
 *  (from validated job metadata / the DB). */
const ownerValues = (o: Owner): string =>
  o.kind === "pin"
    ? `'${o.portalResultId}', NULL, NULL`
    : `NULL, '${o.messageId}', ${o.blockIndex}`;

/** SQL WHERE fragment scoping a query to this owner's rows. */
const ownerWhere = (o: Owner): string =>
  o.kind === "pin"
    ? `portal_result_id = '${o.portalResultId}'`
    : `message_id = '${o.messageId}' AND block_index = ${o.blockIndex}`;

/** #643: owner WHERE + the per-scope key, so a recompute of one scope replaces
 *  only its own rows and never touches another scope's coverage. `scopeHash` is
 *  a 32-char hex from `resolveScopeHash` — no escaping needed. */
const ownerScopeWhere = (o: Owner, scopeHash: string): string =>
  `${ownerWhere(o)} AND scope_hash = '${scopeHash}'`;

/** Advisory-lock subject — a message block locks on a composite key so two
 *  precomputes of the same block can't race, mirroring the pin lock. */
const ownerLockKey = (o: Owner): string =>
  o.kind === "pin"
    ? o.portalResultId
    : `message:${o.messageId}:${o.blockIndex}`;

type SkipReason = NonNullable<DissolvePrecomputeResult["skipped"]>;
const skip = (
  reason: SkipReason,
  columnName: string | null = null
): DissolvePrecomputeResult => ({
  columnName,
  valuesDissolved: 0,
  rowsWritten: 0,
  skipped: reason,
});

/**
 * The dissolve key for a polygon spec (#532): the first polygon layer's colorBy
 * column (per-value choropleth), or `null` when a polygon layer has no colorBy
 * (dissolve-all — one merged coverage). `skip:"non-polygon"` only when there is
 * no polygon layer at all.
 */
function resolvePolygonColorBy(
  spec: unknown
): { colorByColumn: string | null } | { skip: SkipReason } {
  const layers =
    (spec as { layers?: Array<Record<string, unknown>> } | undefined)?.layers ??
    [];
  const polys = layers.filter((l) => l?.kind === "polygons");
  if (polys.length === 0) return { skip: "non-polygon" };
  for (const l of polys) {
    const c = (l?.style as { colorBy?: { column?: string } } | undefined)
      ?.colorBy?.column;
    if (typeof c === "string" && c) return { colorByColumn: c };
  }
  return { colorByColumn: null }; // dissolve-all
}

/**
 * Precompute per-zoom polygon geometry for a pinned map (#472, #532). Runs the
 * pin's durable `pipeline` and stores TWO representations per band, tagged by
 * `merged`: individual per-polygon rows (for a tile at/under the feature cap)
 * and a dissolved coverage (for a tile over it, so nothing is dropped). Both are
 * tagged with the colorBy value (or the dissolve-all sentinel). Serves low-zoom
 * tiles as real polygons without re-running the pipeline; a miss falls back to
 * raw-simplify at serve time. Off-request, under an advisory lock on the pin so
 * two refreshes cannot race.
 */
async function runDissolve(
  owner: Owner,
  organizationId: string,
  userId: string
): Promise<DissolvePrecomputeResult> {
  // Load the owner's block content + station. A pin reads its portal_results row;
  // a message block reads blocks[blockIndex].content from its portal_messages row
  // (a message's station lives in the block's pipeline, not a message column).
  let content: Record<string, unknown>;
  let stationId: string;
  // Whose access the coverage is computed with: the job's user for a message
  // block, the pin's execution for a pin (#1248: its definer or group).
  let principal: SessionPrincipal = userPrincipal(userId);
  let session: SessionOptions | undefined;
  if (owner.kind === "pin") {
    const rows = (await db.execute(
      sql`SELECT id, content, station_id AS "stationId", organization_id AS "organizationId",
                 definer_principal_type AS "definerPrincipalType",
                 definer_principal_id AS "definerPrincipalId"
          FROM portal_results WHERE id = ${owner.portalResultId} AND deleted IS NULL`
    )) as unknown as Array<{
      id: string;
      content: Record<string, unknown> | null;
      stationId: string;
      organizationId: string;
      definerPrincipalType: PinDefinerPrincipalType;
      definerPrincipalId: string | null;
    }>;
    const row = rows[0];
    if (!row || row.organizationId !== organizationId)
      return skip("non-polygon");
    content = (row.content ?? {}) as Record<string, unknown>;
    stationId = row.stationId;
    let execution;
    try {
      execution = await PinDefinerService.resolveExecution(row, { userId });
    } catch (err) {
      // A lost definer, a deleted group or no viewer source: no retry can
      // change it, and the tiles serve nothing meanwhile.
      if (PinDefinerService.isUnavailable(err)) {
        throw new UnrecoverableError(
          `pin ${row.id} has no execution to dissolve under (${(err as Error).name})`
        );
      }
      throw err;
    }
    principal = execution.principal;
    session = execution.aliases ? { aliases: execution.aliases } : undefined;
  } else {
    const rows = (await db.execute(
      sql`SELECT blocks, organization_id AS "organizationId"
          FROM portal_messages WHERE id = ${owner.messageId} AND deleted IS NULL`
    )) as unknown as Array<{
      blocks: Array<Record<string, unknown>> | null;
      organizationId: string;
    }>;
    const row = rows[0];
    if (!row || row.organizationId !== organizationId)
      return skip("non-polygon");
    const block = (row.blocks ?? [])[owner.blockIndex] as
      | Record<string, unknown>
      | undefined;
    content = (block?.content ?? {}) as Record<string, unknown>;
    stationId =
      (content.pipeline as { stationId?: string } | undefined)?.stationId ?? "";
  }

  const spec = content.spec;
  const pipeline = content.pipeline as { sql?: string } | undefined;

  const resolved = resolvePolygonColorBy(spec);
  if ("skip" in resolved) return skip(resolved.skip);
  const { colorByColumn } = resolved;
  // colorBy → group by the real column (per-value choropleth); no colorBy →
  // group by a constant (#532 dissolve-all) and key the rows by the sentinel.
  const valueExpr = colorByColumn
    ? `(${quoteIdent(colorByColumn)})::text`
    : `'${DISSOLVE_ALL_KEY}'`;
  const storedColumn = colorByColumn ?? DISSOLVE_ALL_KEY;

  // A geo polygon map is handle-backed and always carries a re-runnable
  // pipeline; without one there is nothing to dissolve from.
  if (!pipeline?.sql) return skip("non-polygon", colorByColumn);
  const rawPipelineSql = pipeline.sql;
  // Set only once the SQL gate below has passed (#667).
  let pipelineSql = "";
  // #1470: the validated pipeline, whose lifts each transaction decides.
  let validatedSql = "";

  // #643: dissolve the caller's own view scope, not the org-wide data. The
  // scope hash keys the rows so a viewer is only ever served coverage computed
  // for exactly their entitlement.
  const build = await PortalSqlService.resolveViewsForSession(
    stationScope(stationId),
    organizationId,
    principal,
    db,
    session
  );
  const scopeHash = resolveScopeHash(build);

  // #660: a pinned pipeline only ever passed the pre-#660 gate, so re-validate
  // it against this caller's session views before running it. A rejection is
  // terminal (retrying can't make the SQL valid) and writes nothing.
  try {
    const validated = validatePortalSql(rawPipelineSql);
    assertRelationsAllowed(validated.relations, build);
    // #667: every embed below runs exactly the validated text, fenced.
    pipelineSql = fenceSql(validated.cleaned);
    validatedSql = validated.cleaned;
  } catch (err) {
    if (err instanceof ApiError && err.code === ApiCode.PORTAL_SQL_FORBIDDEN) {
      logger.warn(
        { event: "dissolve.pipeline-rejected", owner, reason: err.message },
        "Pinned map pipeline rejected by the SQL gate; failing the precompute"
      );
      // Rows previously precomputed for this owner/scope may have come from
      // this pipeline before the gate existed — never leave them to be served.
      await db.execute(
        sql`DELETE FROM map_dissolve_geometries WHERE ${sql.raw(ownerScopeWhere(owner, scopeHash))}`
      );
      throw new UnrecoverableError(
        `pipeline rejected by the SQL gate: ${err.message}`
      );
    }
    throw err;
  }

  // #660: refuse rather than run the pipeline as the API's role. Not
  // UnrecoverableError: provisioning the role lets a retry succeed.
  await PortalSqlReaderRoleService.assertUsable();
  // #1407: the org's clock, as the agent's run of the same SQL had.
  const { timeZone } =
    await OrganizationTimeZoneService.resolve(organizationId);

  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
  const reader = quoteIdent(PortalSqlReaderRoleService.roleName());
  // #660: the pipeline runs under the reader role, which can read only this
  // caller's session views and write nothing but the staging table. The
  // owner creates `_dissolve_rows` and lets the role insert into it; after
  // `RESET ROLE` the owner copies the rows into map_dissolve_geometries. The
  // pipeline is gate-validated above, so it can't issue its own RESET ROLE.
  const STAGE = "_dissolve_rows";
  // #1470: decided in each transaction, against the tables as they are then.
  const liftBarriersOf = (tx: Tx) =>
    barriersSafeToLift(build, validatedSql, tx, { geometryColumn: "geom" });
  const openStagedSession = async (tx: Tx) =>
    openSqlSession(tx, build, {
      statementTimeoutMs: DISSOLVE_STATEMENT_TIMEOUT_MS,
      timeZone,
      organizationId,
      liftBarriersOf: await liftBarriersOf(tx),
      readOnly: false,
      beforeRole: async (t) => {
        await t.execute(
          sql.raw(
            `CREATE TEMP TABLE ${STAGE} (value text, fc int, g geometry) ON COMMIT DROP`
          )
        );
        await t.execute(sql.raw(`GRANT INSERT ON ${STAGE} TO ${reader}`));
      },
    });

  // Geometry probe + reporting count. The area-ranked store keeps one row per
  // polygon regardless of colorBy cardinality (a high-category choropleth is no
  // longer a storage problem — it was, when each value got its own union), so
  // there is no cardinality ceiling: this pass only detects "no geometry → clear
  // and stop" and reports the distinct colorBy value count for the result.
  // #660: these transactions commit (the band ones write), so drop this
  // session's temp views, and their grants to the shared reader role, before
  // they can outlive it on the pooled connection.
  const distinctCount = await db.transaction(async (tx) => {
    await openSqlSession(tx, build, {
      statementTimeoutMs: DISSOLVE_STATEMENT_TIMEOUT_MS,
      timeZone,
      organizationId,
      liftBarriersOf: await liftBarriersOf(tx),
    });
    const countExpr = colorByColumn
      ? `count(DISTINCT (${quoteIdent(colorByColumn)})::text)`
      : `LEAST(count(*), 1)`;
    const r = (await tx.execute(
      sql.raw(
        `SELECT ${countExpr}::int AS n
         FROM (${pipelineSql}) src WHERE src.geom IS NOT NULL`
      )
    )) as unknown as Array<{ n: number }>;
    await tx.execute(sql.raw("DISCARD TEMP"));
    return r[0]?.n ?? 0;
  });

  // An owner that no longer qualifies must not keep serving stale dissolve rows.
  if (distinctCount === 0) {
    await db.execute(
      sql`DELETE FROM map_dissolve_geometries WHERE ${sql.raw(ownerScopeWhere(owner, scopeHash))}`
    );
    return { columnName: colorByColumn, valuesDissolved: 0, rowsWritten: 0 };
  }

  let rowsWritten = 0;
  let degraded = false;

  const insertHead = `INSERT INTO map_dissolve_geometries
         (id, created, created_by, scope_hash, organization_id,
          portal_result_id, message_id, block_index,
          column_name, value, zoom_band, feature_count, merged, geom)`;
  // #643: written as the system actor (a platform materialization), tagged with
  // the caller's scope hash. Both values are trusted (SYSTEM_ID env; 32-hex).
  const rowMeta = `gen_random_uuid()::text,
              (extract(epoch from now()) * 1000)::bigint,
              '${SystemUtilities.id.system}', '${scopeHash}', '${organizationId}', ${ownerValues(owner)}`;
  const escapedColumn = storedColumn.replace(/'/g, "''");

  // #532: two representations per band, distinguished by `merged`. The serve
  // picks by per-tile feature count — individuals when ≤ cap, merged coverage
  // when over — so every polygon is represented (never-drop) AND a sparse tile
  // shows real individual shapes.

  // (A) Individuals (`merged = false`): one row per source polygon, simplified
  // to the band tolerance, tagged with its value. Per-band transaction (a band
  // failure keeps its prior rows). No union, no ST_MakeValid — ST_Simplify-
  // PreserveTopology preserves validity and ST_AsMVTGeom tolerates the rest.
  for (const { band, representativeZoom } of DISSOLVE_ZOOM_BANDS) {
    const tol = tileSimplifyTolerance(representativeZoom);
    try {
      const inserted = await db.transaction(async (tx) => {
        await openStagedSession(tx);
        // Under the reader role: evaluate the pipeline into the stage. The
        // pipeline is read whole first (#1470), so this query's own
        // conditions never run on a row a lifted view hides.
        await tx.execute(
          sql.raw(
            `INSERT INTO ${STAGE} (value, fc, g)
             WITH src AS MATERIALIZED (${pipelineSql}),
             simplified AS (
               SELECT ${valueExpr} AS value,
                      ST_Multi(ST_CollectionExtract(ST_SimplifyPreserveTopology(src.geom, ${tol}), 3)) AS g
               FROM src WHERE src.geom IS NOT NULL
             )
             SELECT value, 1, g
             FROM simplified WHERE g IS NOT NULL AND NOT ST_IsEmpty(g)`
          )
        );
        // Back as the owner: replace this band's rows from the stage.
        await tx.execute(sql.raw("RESET ROLE"));
        await tx.execute(
          sql`DELETE FROM map_dissolve_geometries
              WHERE ${sql.raw(ownerScopeWhere(owner, scopeHash))} AND zoom_band = ${band}
                AND merged = false`
        );
        await tx.execute(
          sql.raw(
            `${insertHead}
             SELECT ${rowMeta},
                    '${escapedColumn}', value, ${band}, fc, false, g
             FROM ${STAGE}`
          )
        );
        const c = (await tx.execute(
          sql`SELECT count(*)::int AS n FROM map_dissolve_geometries
              WHERE ${sql.raw(ownerScopeWhere(owner, scopeHash))} AND zoom_band = ${band}
                AND merged = false`
        )) as unknown as Array<{ n: number }>;
        await tx.execute(sql.raw("DISCARD TEMP"));
        return c[0]?.n ?? 0;
      });
      rowsWritten += inserted;
    } catch (err) {
      degraded = true;
      logger.error(
        { event: "dissolve.band-failed", owner, band, err },
        "Dissolve individuals band failed; keeping its prior rows and continuing"
      );
    }
  }

  // (B) Merged coverage (`merged = true`): the never-drop representation for a
  // tile OVER the cap. Per-band **bounded** union (#541): the union input is
  // snapped to a coarse per-band grid (`coverageSnapTolerance`) BEFORE ST_Union,
  // so the union cost is O(distinct snapped cells), not O(vertices) — this is what
  // clears the per-band budget at 200k+ scale (derive-from-finest's single
  // unbounded union measured 130–153s on a 211k layer). The coverage is only
  // served for over-cap (dense, low-zoom) tiles where the coarse snap is invisible;
  // it refines to individuals on zoom-in. Per-band transaction: a band failure
  // isolates (degraded, prior rows kept), and slice-1's serve fallback (#541)
  // covers any band left without coverage rather than blanking.
  for (const { band, representativeZoom } of DISSOLVE_ZOOM_BANDS) {
    const snap = coverageSnapTolerance(representativeZoom);
    try {
      const inserted = await db.transaction(async (tx) => {
        await openStagedSession(tx);
        // Under the reader role: evaluate the pipeline into the stage. The
        // pipeline is read whole first (#1470), so this query's own
        // conditions never run on a row a lifted view hides.
        await tx.execute(
          sql.raw(
            `INSERT INTO ${STAGE} (value, fc, g)
             WITH src AS MATERIALIZED (${pipelineSql}),
             snapped AS (
               SELECT ${valueExpr} AS value,
                      ST_CollectionExtract(ST_MakeValid(ST_SnapToGrid(src.geom, ${snap})), 3) AS g
               FROM src WHERE src.geom IS NOT NULL
             ),
             dissolved AS (
               SELECT value, ST_Union(g) AS geom, count(*)::int AS fc
               FROM snapped WHERE g IS NOT NULL AND NOT ST_IsEmpty(g)
               GROUP BY value
             ),
             pieces AS (
               SELECT value, fc, ST_Subdivide(geom, ${SUBDIVIDE_MAX_VERTICES}) AS piece
               FROM dissolved
             )
             SELECT value, fc, ST_Multi(ST_CollectionExtract(piece, 3))
             FROM pieces
             WHERE piece IS NOT NULL AND NOT ST_IsEmpty(piece)
               AND ST_CollectionExtract(piece, 3) IS NOT NULL
               AND NOT ST_IsEmpty(ST_CollectionExtract(piece, 3))`
          )
        );
        // Back as the owner: replace this band's rows from the stage.
        await tx.execute(sql.raw("RESET ROLE"));
        await tx.execute(
          sql`DELETE FROM map_dissolve_geometries
              WHERE ${sql.raw(ownerScopeWhere(owner, scopeHash))} AND zoom_band = ${band}
                AND merged = true`
        );
        await tx.execute(
          sql.raw(
            `${insertHead}
             SELECT ${rowMeta},
                    '${escapedColumn}', value, ${band}, fc, true, g
             FROM ${STAGE}`
          )
        );
        const c = (await tx.execute(
          sql`SELECT count(*)::int AS n FROM map_dissolve_geometries
              WHERE ${sql.raw(ownerScopeWhere(owner, scopeHash))} AND zoom_band = ${band}
                AND merged = true`
        )) as unknown as Array<{ n: number }>;
        await tx.execute(sql.raw("DISCARD TEMP"));
        return c[0]?.n ?? 0;
      });
      rowsWritten += inserted;
    } catch (err) {
      degraded = true;
      logger.error(
        { event: "dissolve.merged-band-failed", owner, band, err },
        "Dissolve merged band failed; keeping its prior rows and continuing"
      );
    }
  }

  return {
    columnName: colorByColumn,
    valuesDissolved: distinctCount,
    rowsWritten,
    ...(degraded ? { degraded: true as const } : {}),
  };
}

/**
 * #727: a stored pipeline naming a view or column the caller's views no longer
 * expose (42P01 / 42703 while running it) can't succeed on a retry, so it's
 * terminal, like a gate rejection. Without this, every dissolve-band tile of a
 * stale polygon pin enqueued a fill that failed and burned its retry budget.
 */
async function runDissolveTerminalOnStale(
  owner: Owner,
  organizationId: string,
  userId: string
) {
  try {
    return await runDissolve(owner, organizationId, userId);
  } catch (err) {
    const code = unwrapPgError(err).code;
    if (code === "42703" || code === "42P01") {
      logger.warn(
        { event: "dissolve.pipeline-stale", owner, code },
        "Pinned map pipeline names a view or column the caller's views don't expose; failing the precompute"
      );
      throw new UnrecoverableError(
        `pipeline names a view or column the caller's views don't expose (${code})`
      );
    }
    throw err;
  }
}

export const dissolvePrecomputeProcessor: TypedJobProcessor<
  "dissolve_precompute"
> = async (bullJob) => {
  const { portalResultId, messageId, blockIndex, organizationId, userId } =
    bullJob.data;
  // #643: userId keys the per-scope dissolve — resolveViewsForSession(…, userId)
  // resolves the entitlement whose scope the rows are written under. Job data is
  // typed but NOT re-validated on read (bullJob.data is cast, not parsed), so a
  // job enqueued before this deploy carries no userId. Fail loudly rather than
  // resolving an empty scope and silently deleting the owner's rows / writing
  // nothing. (New jobs can't reach here without it — model.parse() rejects at
  // create; migration 0117 truncates the pre-#643 cache so nothing is lost.)
  // #777: terminally, since a retry can't add the missing userId.
  if (!userId) {
    throw new UnrecoverableError(
      "dissolve_precompute job is missing userId (pre-#643 metadata); refusing to run with an empty scope"
    );
  }
  // #542: the job owns a pin OR a message block (the metadata refine guarantees
  // exactly one). Build the owner + lock on its key so two passes can't race.
  const owner: Owner =
    portalResultId != null
      ? { kind: "pin", portalResultId }
      : { kind: "message", messageId: messageId!, blockIndex: blockIndex! };
  const lockKey = ownerLockKey(owner);
  logger.info({ lockKey }, "dissolve_precompute started");

  const outcome = await SyncLockService.withAdvisoryLock(
    DISSOLVE_LOCK_NAMESPACE,
    lockKey,
    () => runDissolveTerminalOnStale(owner, organizationId, userId),
    { event: "dissolve-lock", subject: "owner" }
  );

  if (!outcome.acquired) {
    // Another pass is already dissolving this owner — nothing to do.
    return {
      columnName: null,
      valuesDissolved: 0,
      rowsWritten: 0,
      skipped: "superseded",
    };
  }

  logger.info(
    { lockKey, result: outcome.value },
    "dissolve_precompute completed"
  );
  return outcome.value;
};
