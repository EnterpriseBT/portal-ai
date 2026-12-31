/**
 * Commit a layout plan: run `replay(plan, workbook)`, gate on drift, then
 * materialize `ConnectorEntity` / `FieldMapping` / `entity_records` rows.
 *
 * Records come from the parser module's `@portalai/spreadsheet-parsing/replay`
 * output, then bulk-write through `entityRecords.upsertManyBySourceId`.
 *
 * TODO(sync-history): No `sync_history` table exists today. When one lands,
 * insert a row here with `layout_plan_id: planId` so each commit run is
 * auditable.
 */

import { and, eq, inArray, sql } from "drizzle-orm";

import type {
  ColumnBinding,
  DriftReport,
  ExtractedRecord,
  LayoutPlan,
  LayoutPlanCommitResult,
  Region,
} from "@portalai/core/contracts";
import {
  sourceFieldFromBinding,
  summarizeReplayWarnings,
} from "@portalai/spreadsheet-parsing";
import type { Workbook, WorkbookData } from "@portalai/spreadsheet-parsing";
import { computeChecksum, replay } from "@portalai/spreadsheet-parsing/replay";

import { ApiCode } from "../constants/api-codes.constants.js";
import { DbService } from "./db.service.js";
import { NormalizationService } from "./normalization.service.js";
import { ApiError } from "./http.service.js";
import { CuratedViewDependencyService } from "./curated-view-dependency.service.js";
import { ParentAccessService } from "./parent-access.service.js";
import {
  FieldMappingValidationService,
  isRetiredNumberFormat,
} from "./field-mapping-validation.service.js";
import type { PermissionSet } from "./permission-set.js";
import {
  reconcileFieldMappings,
  resolveNormalizedKey,
} from "./field-mappings/reconcile.js";
import { SystemUtilities } from "../utils/system.util.js";
import { createLogger } from "../utils/logger.util.js";
import { db } from "../db/client.js";
import { WIDE_TABLE_CHUNK_SIZE } from "../db/repositories/wide-table.repository.js";
import { keyInUseMessage } from "../db/repositories/connector-entities.repository.js";
import {
  columnDefinitions,
  connectorEntities,
  connectorInstances,
  fieldMappings,
} from "../db/schema/index.js";
import type {
  ColumnDefinitionSelect,
  EntityRecordInsert,
} from "../db/schema/zod.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { withEntityLock } from "../db/advisory-lock.util.js";
import { wideTableStatementCache } from "./wide-table-statement.cache.js";
import { wideTableReconcilerService } from "./wide-table-reconciler.service.js";
import {
  projectToWideRow,
  buildMappingsForProjection,
  recordsAsWritten,
} from "./wide-table-projection.util.js";

/**
 * Optional behavioral overrides for the commit pipeline. Used by Phase D's
 * sync flow, which calls into the same replay + per-entity write
 * machinery but with two differences:
 *
 *   - `syncedAt` overrides the per-record `synced_at` timestamp so
 *     `reapBeforeWatermark` (Phase D Slice 1) can reap rows that
 *     pre-date the run. Commit's default is `Date.now()` per-record.
 *   - `skipDriftGate` lets sync proceed against a workbook whose
 *     data has shifted since the plan was committed (header renames,
 *     added/removed columns). The IDENTITY gate is NOT affected by
 *     this flag — identity drift always halts both commit and sync
 *     because it changes the `source_id` derivation, which silently
 *     corrupts upserts. The user must reconfirm the plan in the edit
 *     flow before either operation can proceed.
 */
export interface CommitSyncOptions {
  /** Run-scoped watermark stamped on every upserted row's `syncedAt`. */
  syncedAt?: number;
  /**
   * When true, skip the severity-based drift gates (blocker / warn).
   * Identity drift ALWAYS halts regardless — see
   * `assertIdentityStable`.
   */
  skipDriftGate?: boolean;
  /**
   * Receives commit-pipeline progress as a 0-100 integer. Wired from
   * the layout-plan-commit processor to `bullJob.updateProgress` so
   * the SSE stream — and therefore the job list + detail views —
   * advance mid-flight instead of jumping from 0 to 100.
   *
   * Milestones: 10 after replay, 10→85 during writeRecords (per
   * upsert chunk, throttled to 5-point steps so a 396-chunk write
   * fires ~16 events rather than ~400), 90 after all targets,
   * then the processor's auto-emitted 100 on completion.
   */
  onProgress?: (percent: number) => void;
}

export class LayoutPlanCommitService {
  static async commit(
    connectorInstanceId: string,
    planId: string,
    organizationId: string,
    userId: string,
    body: {
      workbook: Workbook | WorkbookData;
      /** #1480: a new entity's label, by key; absent keys use the key. */
      entityLabels?: Record<string, string>;
    },
    syncOptions: CommitSyncOptions = {}
  ): Promise<LayoutPlanCommitResult> {
    // ── 1. Verify ownership + load plan row ────────────────────────────
    await LayoutPlanCommitService.ensureInstanceInOrg(
      connectorInstanceId,
      organizationId
    );

    const planRow =
      await DbService.repository.connectorInstanceLayoutPlans.findById(planId);
    if (!planRow || planRow.connectorInstanceId !== connectorInstanceId) {
      throw new ApiError(
        404,
        ApiCode.LAYOUT_PLAN_NOT_FOUND,
        "Layout plan not found for this connector instance"
      );
    }
    const plan = planRow.plan as LayoutPlan;
    const logger = createLogger({
      module: "layout-plan-commit",
      connectorInstanceId,
      planId,
      layoutPlanVersion: plan.planVersion,
      organizationId,
    });
    logger.info({ event: "commit.started" }, "layout plan commit started");

    // ── 2a. Blocker-warnings gate ─────────────────────────────────────
    // Regions the interpreter flagged with blocker-severity warnings
    // (e.g. SEGMENT_MISSING_AXIS_NAME) must be edited via PATCH
    // before commit. Short-circuits before replay so the workbook isn't
    // even consulted when the plan is known-broken.
    LayoutPlanCommitService.assertNoBlockerWarnings(plan);

    // ── 2b. C1 — each target may appear on at most one region ────────
    LayoutPlanCommitService.assertUniqueEntityTargets(plan);

    // ── 2. Run replay ─────────────────────────────────────────────────
    // The body's workbook is typed at the seam (`Workbook | WorkbookData`):
    // the lazy-cache factory produces `Workbook` directly; legacy test
    // fixtures pass `WorkbookData` literals and replay adapts via
    // `makeWorkbook` internally. No runtime validation here — the
    // upstream cache/route layer is the validation seam.
    let records: ExtractedRecord[];
    let drift: DriftReport;
    try {
      const result = await replay(plan, body.workbook);
      records = result.records;
      drift = result.drift;
    } catch (err) {
      throw new ApiError(
        500,
        ApiCode.LAYOUT_PLAN_COMMIT_FAILED,
        err instanceof Error ? err.message : "Replay failed"
      );
    }

    // ── 3. Drift gating ───────────────────────────────────────────────
    // Sync (Phase D) bypasses the SEVERITY gates — drift in the data
    // itself (header shifts, added/removed columns) is exactly what
    // sync exists to surface, and stopping every sync to ask the user
    // about a renamed column makes sync useless.
    //
    // BUT — the identity-changing gate always fires, even on sync. A
    // change to the way records are keyed (the `source_id` derivation)
    // silently corrupts the upsert: records that used to match by one
    // column would now match by another, so previously-distinct rows
    // collapse into one or vice versa. That is not a "drift you'd want
    // to absorb" — it requires the user to look at the plan and
    // either accept the new keying or pick a different identity
    // strategy. So we run the identity check unconditionally and only
    // skip the severity checks when the caller asks.
    LayoutPlanCommitService.assertIdentityStable(drift);
    if (!syncOptions.skipDriftGate) {
      LayoutPlanCommitService.assertDriftSeverityAllowsCommit(drift);
    }

    // Replay + drift gate done — about to start the write phase. The
    // remaining 75 points are split proportional to records-written
    // across all targets (10..85), then a final 90 jump after the
    // write loop closes out.
    const PROGRESS_AFTER_REPLAY = 10;
    const PROGRESS_AFTER_WRITES = 90;
    const totalRecords = records.length;
    syncOptions.onProgress?.(PROGRESS_AFTER_REPLAY);
    let rowsWritten = 0;
    let lastBucket = -1;
    const reportRowsWritten = (rowsThisChunk: number) => {
      if (totalRecords === 0 || !syncOptions.onProgress) return;
      rowsWritten += rowsThisChunk;
      const percent =
        PROGRESS_AFTER_REPLAY +
        Math.floor(
          (rowsWritten / totalRecords) *
            (PROGRESS_AFTER_WRITES - 5 - PROGRESS_AFTER_REPLAY)
        );
      // Throttle to 5-point buckets so a ~400-chunk run fires
      // ~15 events rather than one per chunk — the receiving SSE
      // stream + DB write per event isn't free.
      const bucket = Math.floor(percent / 5);
      if (bucket > lastBucket) {
        lastBucket = bucket;
        syncOptions.onProgress(percent);
      }
    };

    // ── 4. Load ColumnDefinition catalog for normalizedKey resolution ──
    const catalogRows =
      await DbService.repository.columnDefinitions.findByOrganizationId(
        organizationId
      );
    const catalogById = new Map(
      (catalogRows as ColumnDefinitionSelect[]).map((r) => [r.id, r])
    );

    // ── 5. Group records + bindings by targetEntityDefinitionId ────────
    //    Under C1 each target yields exactly one region; the grouping is
    //    kept for downstream per-entity write coordination (entity upsert,
    //    reconcile, record writes).
    const recordsByTarget = new Map<string, ExtractedRecord[]>();
    for (const record of records) {
      const bucket =
        recordsByTarget.get(record.targetEntityDefinitionId) ??
        (recordsByTarget
          .set(record.targetEntityDefinitionId, [])
          .get(record.targetEntityDefinitionId) as ExtractedRecord[]);
      bucket.push(record);
    }

    const bindingsByTarget = LayoutPlanCommitService.bindingsByTarget(plan);
    // #1458: every region replay read is reconciled, records or not, so a
    // header-only region gets its entity and an emptied one is reaped.
    const targets = LayoutPlanCommitService.readTargets(plan, drift);

    // #834: every column definition a reconciled target binds must still be
    // in the org catalog (not another org's, not since deleted). Refused here,
    // before the first target writes, so a commit is never left part-done;
    // reconcile re-checks per target.
    for (const targetId of targets) {
      const missing = (bindingsByTarget.get(targetId) ?? []).find(
        (b) => !b.excluded && !catalogById.has(b.columnDefinitionId)
      );
      if (missing) {
        throw new ApiError(
          404,
          ApiCode.COLUMN_DEFINITION_NOT_FOUND,
          `Column definition ${missing.columnDefinitionId} not found. Bind that column to another column definition in the plan.`
        );
      }
    }

    // #802: committing soft-deletes each reconciled entity's mappings the
    // plan no longer binds — refuse before any write if a curated view uses
    // one, so the common case leaves nothing half-written. Every read target
    // is reconciled below, so every one is checked. Each target's transaction
    // re-checks under the lock (the race backstop).
    await DbService.transaction((tx) =>
      LayoutPlanCommitService.assertCommitKeepsViewMappings(
        plan,
        organizationId,
        connectorInstanceId,
        tx,
        { targets, catalogById }
      )
    );

    // Precompute per-target normalized-key sets across the whole plan so
    // reference bindings can validate `refNormalizedKey` against staged
    // siblings. Excluded bindings contribute no FieldMapping, so they
    // shouldn't be reachable as ref targets either.
    const stagedEntityKeys = new Set(bindingsByTarget.keys());
    const stagedNormalizedKeysByEntityKey = new Map<string, Set<string>>();
    for (const [targetKey, bucket] of bindingsByTarget.entries()) {
      const keys = new Set<string>();
      for (const binding of bucket) {
        if (binding.excluded === true) continue;
        keys.add(resolveNormalizedKey(binding, catalogById));
      }
      stagedNormalizedKeysByEntityKey.set(targetKey, keys);
    }

    // #1458: a target that read no records loses every record it had (sync
    // reaps them; a re-commit reconciles them away). Counted before any write
    // so the result can name the region and what it lost.
    const emptied = await LayoutPlanCommitService.countEmptiedTargets(
      connectorInstanceId,
      targets,
      recordsByTarget
    );

    // ── 6. Per-target: upsert entity, reconcile mappings, write records ─
    const connectorEntityIds: string[] = [];
    const totals: LayoutPlanCommitResult["recordCounts"] = {
      created: 0,
      updated: 0,
      unchanged: 0,
      invalid: 0,
    };

    for (const targetId of targets) {
      const groupRecords = recordsByTarget.get(targetId) ?? [];
      const bindings = bindingsByTarget.get(targetId) ?? [];
      await DbService.transaction(async (tx) => {
        const entity = await DbService.repository.connectorEntities.upsertByKey(
          {
            id: SystemUtilities.id.v4.generate(),
            organizationId,
            connectorInstanceId,
            key: targetId,
            // #1480: used only on insert; an existing entity keeps its label.
            // Own properties only: a key such as `constructor` would
            // otherwise read Object.prototype's.
            label:
              body.entityLabels && Object.hasOwn(body.entityLabels, targetId)
                ? body.entityLabels[targetId]!
                : targetId,
            created: Date.now(),
            createdBy: userId,
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          },
          tx
        );
        connectorEntityIds.push(entity.id);

        // #802: authoritative re-check, under the entity's view-dependency
        // lock and in the transaction that reconciles, so a view created
        // since the early check can't lose a mapping this commit drops.
        await LayoutPlanCommitService.assertCommitKeepsViewMappings(
          plan,
          organizationId,
          connectorInstanceId,
          tx,
          { targets: new Set([targetId]), catalogById }
        );

        const { rulesChanged } = await reconcileFieldMappings(
          {
            connectorEntityId: entity.id,
            organizationId,
            userId,
            bindings,
            catalogById,
            stagedEntityKeys,
            stagedNormalizedKeysByEntityKey,
          },
          tx
        );
        if (rulesChanged) {
          logger.info(
            { event: "commit.rules_changed", connectorEntityId: entity.id },
            "Field rules changed; re-checking every record of the entity"
          );
        }

        // Reconcile the wide table for this entity. The field-mappings
        // reconciler just landed the canonical mappings; the wide-table
        // reconciler now creates `er__<id>` (if absent) and adds the
        // matching `c_*` columns. `writeRecords` immediately below
        // requires the table to exist.
        await wideTableReconcilerService.reconcileEntity(entity.id, tx);

        // Build the `recordFieldKey → normalizedKey` map the record writer
        // needs so the wide-table values line up with the
        // `FieldMapping.normalizedKey` values reconcile wrote. Static field
        // bindings expose values under their source-field name; pivot +
        // cellValueField bindings under their axis or field name —
        // each binding declares its own `recordFieldKey` so the lookup is
        // uniform. Skip excluded bindings — they have no FieldMapping row.
        const normalizedKeyByRecordFieldKey = new Map<string, string>();
        for (const binding of bindings) {
          if (binding.excluded === true) continue;
          if (!normalizedKeyByRecordFieldKey.has(binding.recordFieldKey)) {
            normalizedKeyByRecordFieldKey.set(
              binding.recordFieldKey,
              resolveNormalizedKey(binding, catalogById)
            );
          }
        }

        const counts = await LayoutPlanCommitService.writeRecords(
          entity.id,
          groupRecords,
          catalogById,
          normalizedKeyByRecordFieldKey,
          organizationId,
          userId,
          tx,
          syncOptions.syncedAt,
          reportRowsWritten,
          rulesChanged
        );
        totals.created += counts.created;
        totals.updated += counts.updated;
        totals.unchanged += counts.unchanged;
        totals.invalid += counts.invalid;
      });
    }

    syncOptions.onProgress?.(PROGRESS_AFTER_WRITES);

    logger.info(
      {
        event: "commit.completed",
        connectorEntityCount: connectorEntityIds.length,
        recordCounts: totals,
      },
      "layout plan commit completed"
    );

    // #1009: what this replay read blank or skipped because the plan no
    // longer fits its workbook. Advisory (info drift): it never halts the
    // commit; sync carries it to the job result.
    const { warnings: summarized, omitted: replayWarningsOmitted } =
      summarizeReplayWarnings(plan, drift, emptied);
    // Name each region's entity as the user did; replay only knows the key.
    let replayWarnings = summarized;
    if (summarized.length > 0) {
      const labelByKey = new Map(
        (
          await DbService.repository.connectorEntities.findByConnectorInstanceId(
            connectorInstanceId
          )
        ).map((e) => [e.key, e.label] as const)
      );
      replayWarnings = summarized.map((w) => {
        const label = labelByKey.get(w.targetEntityDefinitionId);
        return label ? { ...w, targetEntityLabel: label } : w;
      });
    }
    return {
      connectorEntityIds,
      recordCounts: totals,
      ...(replayWarnings.length > 0 ? { replayWarnings } : {}),
      ...(replayWarningsOmitted > 0 ? { replayWarningsOmitted } : {}),
    };
  }

  // ── Helpers ────────────────────────────────────────────────────────

  /**
   * #1458: for each read target whose region produced no records, the live
   * records its existing entity holds, keyed by target; targets with no
   * entity yet, or none to lose, are left out.
   */
  private static async countEmptiedTargets(
    connectorInstanceId: string,
    targets: Set<string>,
    recordsByTarget: Map<string, ExtractedRecord[]>
  ): Promise<Map<string, number>> {
    const emptied = new Map<string, number>();
    const emptyTargets = [...targets].filter(
      (t) => (recordsByTarget.get(t)?.length ?? 0) === 0
    );
    if (emptyTargets.length === 0) return emptied;
    const entities =
      await DbService.repository.connectorEntities.findByConnectorInstanceId(
        connectorInstanceId
      );
    for (const entity of entities) {
      if (!emptyTargets.includes(entity.key)) continue;
      const live =
        await DbService.repository.entityRecords.countByConnectorEntityId(
          entity.id
        );
      if (live > 0) emptied.set(entity.key, live);
    }
    return emptied;
  }

  /**
   * #1458: the targets this commit reads: every plan region whose sheet
   * replay found, in plan order. A region whose sheet is gone (a
   * `sheet-missing` drift, #1009) is skipped, so its entity and records are
   * left alone; a target with any such region is skipped whole. Every other
   * target is upserted, reconciled and reaped,
   * whether or not its region produced records.
   */
  static readTargets(plan: LayoutPlan, drift: DriftReport): Set<string> {
    const missing = new Set(
      drift.regionDrifts
        .filter((d) => d.kinds.includes("sheet-missing"))
        .map((d) => d.regionId)
    );
    // A target with any region on a missing sheet is left out whole, so
    // that region's records are kept (C1 makes this one region today).
    const missingTargets = new Set<string>();
    for (const region of plan.regions as Region[]) {
      if (missing.has(region.id))
        missingTargets.add(region.targetEntityDefinitionId);
    }
    const targets = new Set<string>();
    for (const region of plan.regions as Region[]) {
      if (!missingTargets.has(region.targetEntityDefinitionId)) {
        targets.add(region.targetEntityDefinitionId);
      }
    }
    return targets;
  }

  /**
   * The FieldMapping bindings each plan target produces, keyed by target
   * entity key — static column bindings, pivot segments, intersection and
   * cell-value fields. Pure: shared by `commit` and the #802 view-dependency
   * pre-check, so both see exactly the bindings reconcile will.
   */
  static bindingsByTarget(
    plan: LayoutPlan
  ): Map<string, PlanBindingWithSource[]> {
    const bindingsByTarget = new Map<string, PlanBindingWithSource[]>();
    for (const region of plan.regions as Region[]) {
      const bucket =
        bindingsByTarget.get(region.targetEntityDefinitionId) ??
        (bindingsByTarget
          .set(region.targetEntityDefinitionId, [])
          .get(region.targetEntityDefinitionId) as PlanBindingWithSource[]);

      // Static field bindings — replay emits these in `record.fields` keyed
      // by the binding's source-field name (the header text or a derived
      // `<axis>_<index>` for byPositionIndex). Source-field keying is
      // unique per binding even when two bindings share a
      // `columnDefinitionId` — colDefId-keyed fields would silently
      // overwrite each other in `record.fields`.
      for (const binding of region.columnBindings as ColumnBinding[]) {
        // Skip bindings without a columnDefinitionId — the schema's
        // refinement enforces this can only happen when `excluded: true`,
        // and excluded bindings contribute no FieldMapping row anyway
        // (`reconcileFieldMappings` filters them out).
        // Skipping here keeps the bucket strictly typed and avoids a
        // narrow-via-nonnull-assertion at the push site.
        if (!binding.columnDefinitionId) continue;
        const sourceField = sourceFieldFromBinding(binding);
        bucket.push({
          columnDefinitionId: binding.columnDefinitionId,
          sourceField,
          recordFieldKey: sourceField,
          isPrimaryKey: false,
          excluded: binding.excluded,
          normalizedKey: binding.normalizedKey,
          required: binding.required,
          defaultValue: binding.defaultValue,
          // #1349: `currency` / `precision:N` no longer mean anything (a
          // column's decimal places do), so a stored plan saved before then
          // commits without them rather than with a format that's ignored.
          format: isRetiredNumberFormat(binding.format) ? null : binding.format,
          enumValues: binding.enumValues,
          refEntityKey: binding.refEntityKey,
          refNormalizedKey: binding.refNormalizedKey,
        });
      }

      // Pivot segments — replay emits `record.fields[segment.axisName]`,
      // so the recordFieldKey is the human-readable axisName. Each pivot
      // gets its own FieldMapping; the segment's `columnDefinitionId` is
      // populated by `classify-logical-fields` (text-fallback when the
      // classifier doesn't match). `excluded` segments are omitted by the
      // user via the review-step "Omit" toggle and skipped here so no
      // FieldMapping is materialised, parallel to the columnBindings
      // `binding.excluded === true` path.
      for (const axis of ["row", "column"] as const) {
        for (const seg of region.segmentsByAxis?.[axis] ?? []) {
          if (seg.kind !== "pivot" || !seg.columnDefinitionId) continue;
          bucket.push({
            columnDefinitionId: seg.columnDefinitionId,
            sourceField: seg.axisName,
            recordFieldKey: seg.axisName,
            isPrimaryKey: false,
            excluded: seg.excluded,
          });
        }
      }

      // Per-intersection cell-value overrides — when a 2D region carries
      // `intersectionCellValueFields[key]`, replay emits the body cells
      // inside that intersection under the override's `name`. Each entry
      // becomes its own FieldMapping so distinct intersections can carry
      // distinct value types. Done before the region-level cellValueField
      // emission so a downstream identical-name collision is detected by
      // reconcile (LAYOUT_PLAN_DUPLICATE_NORMALIZED_KEY) rather than
      // silently winning the second push.
      if (region.intersectionCellValueFields) {
        for (const field of Object.values(region.intersectionCellValueFields)) {
          if (!field?.columnDefinitionId) continue;
          bucket.push({
            columnDefinitionId: field.columnDefinitionId,
            sourceField: field.name,
            recordFieldKey: field.name,
            isPrimaryKey: false,
            excluded: field.excluded,
          });
        }
      }

      // Cell-value field — replay emits `record.fields[cellValueField.name]`
      // for any pivot×pivot body cell that doesn't match an entry in
      // `intersectionCellValueFields`. When every (rowPivot, colPivot)
      // pair has its own override, the region-level cellValueField is
      // never written by replay and would land as an empty FieldMapping
      // here — skip the push in that case so commit doesn't materialise
      // an unused field.
      if (region.cellValueField?.columnDefinitionId) {
        const overrides = region.intersectionCellValueFields ?? {};
        const rowPivotIds: string[] = [];
        const colPivotIds: string[] = [];
        for (const seg of region.segmentsByAxis?.row ?? []) {
          if (seg.kind === "pivot") rowPivotIds.push(seg.id);
        }
        for (const seg of region.segmentsByAxis?.column ?? []) {
          if (seg.kind === "pivot") colPivotIds.push(seg.id);
        }
        let unusedByOverrides = false;
        if (
          region.headerAxes.length === 2 &&
          rowPivotIds.length > 0 &&
          colPivotIds.length > 0
        ) {
          let allCovered = true;
          outer: for (const rid of rowPivotIds) {
            for (const cid of colPivotIds) {
              if (!overrides[`${rid}__${cid}`]) {
                allCovered = false;
                break outer;
              }
            }
          }
          unusedByOverrides = allCovered;
        }
        if (!unusedByOverrides) {
          bucket.push({
            columnDefinitionId: region.cellValueField.columnDefinitionId,
            sourceField: region.cellValueField.name,
            recordFieldKey: region.cellValueField.name,
            isPrimaryKey: false,
            excluded: region.cellValueField.excluded,
          });
        }
      }
    }
    return bindingsByTarget;
  }

  /**
   * #834: the column definitions committing `plan` would map. An excluded
   * binding maps nothing, so it references nothing.
   */
  /**
   * #1349: each binding's format must suit its column's type, as a field
   * mapping's must (`FieldMappingValidationService.validateFormat`), so a
   * number binding can't carry `currency` or `precision:N`. `400
   * FIELD_MAPPING_INVALID_FORMAT` naming the column. Runs where a user
   * submits a plan; a sync's stored plan isn't refused, and the commit
   * drops a retired format from it instead.
   */
  static async assertBindingFormats(
    plan: LayoutPlan,
    organizationId: string
  ): Promise<void> {
    // The plan's own bindings: `bindingsByTarget` drops a retired format.
    const formatted = (plan.regions as Region[])
      .flatMap((region) => region.columnBindings as ColumnBinding[])
      .filter(
        (b): b is ColumnBinding & { columnDefinitionId: string } =>
          !b.excluded && b.format != null && !!b.columnDefinitionId
      );
    if (formatted.length === 0) return;
    const ids = [...new Set(formatted.map((b) => b.columnDefinitionId))];
    const definitions = await DbService.repository.columnDefinitions.findMany(
      and(
        eq(columnDefinitions.organizationId, organizationId),
        inArray(columnDefinitions.id, ids)
      )
    );
    const byId = new Map(definitions.map((cd) => [cd.id, cd]));
    for (const binding of formatted) {
      const cd = byId.get(binding.columnDefinitionId);
      if (!cd) continue;
      try {
        FieldMappingValidationService.validateFormat(binding.format, cd.type);
      } catch (error) {
        if (error instanceof ApiError) {
          throw new ApiError(
            error.status ?? 400,
            error.code,
            `${cd.label}: ${error.message}`
          );
        }
        throw error;
      }
    }
  }

  static referencedColumnDefinitionIds(plan: LayoutPlan): string[] {
    const ids = new Set<string>();
    for (const bindings of LayoutPlanCommitService.bindingsByTarget(
      plan
    ).values()) {
      for (const b of bindings) if (!b.excluded) ids.add(b.columnDefinitionId);
    }
    return [...ids];
  }

  /**
   * #834: a mapping's column definition is a reference, so the caller must
   * read it (#832). `404 COLUMN_DEFINITION_NOT_FOUND` unless every id is in
   * the org and readable, checked before anything is written.
   */
  static async assertColumnDefinitionsReadable(
    permissions: PermissionSet,
    organizationId: string,
    ids: string[]
  ): Promise<void> {
    const refusal = await ParentAccessService.firstRefusal(
      permissions,
      organizationId,
      "column_definition",
      ids,
      "read"
    );
    if (refusal) {
      throw new ApiError(
        404,
        ApiCode.COLUMN_DEFINITION_NOT_FOUND,
        `Column definition ${refusal.id} not found`
      );
    }
  }

  /**
   * #1480: refuse with `409 CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR`,
   * naming that connector, when a plan target's key belongs to another
   * connector's entity in the organization. The enqueue route runs it before
   * preparing, so nothing is written and a Sheets or Excel import doesn't
   * navigate away into a failed job. `upsertByKey` re-checks in the commit
   * transaction, which with the unique index stays authoritative.
   */
  static async assertTargetKeysAvailable(
    plan: LayoutPlan,
    organizationId: string,
    ownConnectorInstanceId: string | null
  ): Promise<void> {
    const keys = [
      ...new Set(plan.regions.map((r) => r.targetEntityDefinitionId)),
    ];
    const inUse = await DbService.repository.connectorEntities.findKeysInUse(
      organizationId,
      keys
    );
    const clash = inUse.find(
      (r) => r.connectorInstanceId !== ownConnectorInstanceId
    );
    if (!clash) return;
    throw new ApiError(
      409,
      ApiCode.CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR,
      keyInUseMessage(clash.key, clash.connectorName),
      {
        key: clash.key,
        conflictingConnectorInstanceId: clash.connectorInstanceId,
        conflictingConnectorName: clash.connectorName,
      }
    );
  }

  /**
   * #802: refuse with `409 FIELD_MAPPING_DELETE_IN_VIEW` when committing
   * `plan` would drop a field mapping a curated view uses. Committing
   * reconciles each target entity's mappings to the plan's bindings and
   * soft-deletes the rest (`reconcileFieldMappings`); a view projecting or
   * filtering on one of those would break, so the commit can't go ahead
   * until the view is edited or deleted.
   *
   * `targets` narrows the check to the targets actually reconciled (the
   * in-commit call); omitted, every plan target is checked (the enqueue
   * routes, which haven't replayed yet). Entities are matched by
   * `(organizationId, key)` as `upsertByKey` matches them, and only this
   * connector's: `upsertByKey` refuses a key another connector owns, so
   * that entity is never reconciled.
   *
   * Runs on `tx` and takes the view-dependency lock on every entity it
   * checks, so it's authoritative in the transaction that reconciles: no view
   * can start using a dropped mapping before that transaction commits.
   */
  static async assertCommitKeepsViewMappings(
    plan: LayoutPlan,
    organizationId: string,
    connectorInstanceId: string,
    tx: DbClient,
    opts: {
      targets?: Set<string>;
      catalogById?: Map<string, ColumnDefinitionSelect>;
    } = {}
  ): Promise<void> {
    const bindings = LayoutPlanCommitService.bindingsByTarget(plan);
    const targets = [...bindings.keys()].filter(
      (key) => !opts.targets || opts.targets.has(key)
    );
    if (targets.length === 0) return;

    const entities = await DbService.repository.connectorEntities.findMany(
      and(
        eq(connectorEntities.organizationId, organizationId),
        eq(connectorEntities.connectorInstanceId, connectorInstanceId),
        inArray(connectorEntities.key, targets)
      ),
      {},
      tx
    );
    if (entities.length === 0) return;
    await CuratedViewDependencyService.lockEntities(
      tx,
      entities.map((e) => e.id)
    );

    const catalogById =
      opts.catalogById ??
      new Map(
        (
          (await DbService.repository.columnDefinitions.findByOrganizationId(
            organizationId
          )) as ColumnDefinitionSelect[]
        ).map((r) => [r.id, r])
      );

    const mappings = await DbService.repository.fieldMappings.findMany(
      inArray(
        fieldMappings.connectorEntityId,
        entities.map((e) => e.id)
      ),
      {},
      tx
    );
    const keyByEntityId = new Map(entities.map((e) => [e.id, e.key]));
    const keptByTarget = new Map<string, Set<string>>();
    for (const [target, bucket] of bindings) {
      keptByTarget.set(
        target,
        new Set(
          bucket
            .filter((b) => b.excluded !== true)
            .map((b) => resolveNormalizedKey(b, catalogById))
        )
      );
    }

    const dropped = mappings.filter((m) => {
      const target = keyByEntityId.get(m.connectorEntityId);
      const kept = target ? keptByTarget.get(target) : undefined;
      return kept !== undefined && !kept.has(m.normalizedKey);
    });
    if (dropped.length === 0) return;

    const names = dropped.map((m) => `"${m.sourceField}"`).join(", ");
    await CuratedViewDependencyService.assertMappingsNotInViews(
      organizationId,
      dropped,
      `field mapping${dropped.length === 1 ? "" : "s"} ${names}, which this layout plan no longer includes`,
      tx
    );
  }

  private static assertUniqueEntityTargets(plan: LayoutPlan): void {
    const seen = new Set<string>();
    for (const region of plan.regions) {
      if (!region.targetEntityDefinitionId) continue;
      if (seen.has(region.targetEntityDefinitionId)) {
        throw new ApiError(
          400,
          ApiCode.LAYOUT_PLAN_DUPLICATE_ENTITY,
          `Plan contains multiple regions targeting entity "${region.targetEntityDefinitionId}". Each entity must be produced by exactly one region.`
        );
      }
      seen.add(region.targetEntityDefinitionId);
    }
  }

  private static assertNoBlockerWarnings(plan: LayoutPlan): void {
    const blockerWarnings: Array<{
      regionId: string;
      code: string;
      message: string;
    }> = [];
    for (const region of plan.regions) {
      for (const warning of region.warnings) {
        if (warning.severity === "blocker") {
          blockerWarnings.push({
            regionId: region.id,
            code: warning.code,
            message: warning.message,
          });
        }
      }
    }
    if (blockerWarnings.length > 0) {
      const codes = Array.from(new Set(blockerWarnings.map((w) => w.code)));
      throw new ApiError(
        409,
        ApiCode.LAYOUT_PLAN_BLOCKER_WARNINGS,
        `Plan carries ${blockerWarnings.length} blocker warning(s); commit halted.`,
        { warnings: blockerWarnings, codes }
      );
    }
  }

  /**
   * Always-on identity gate — runs on commit AND sync. A change to the
   * `source_id` derivation silently corrupts upserts (record keying
   * shifts under the user), so the user must reconfirm the plan
   * before any write proceeds.
   */
  private static assertIdentityStable(drift: DriftReport): void {
    if (drift.identityChanging) {
      throw new ApiError(
        409,
        ApiCode.LAYOUT_PLAN_DRIFT_IDENTITY_CHANGED,
        "Drift would change the source_id derivation — user confirmation required before commit.",
        { drift }
      );
    }
  }

  /**
   * Severity-based drift gate — runs on commit only. Sync passes
   * `skipDriftGate: true` because data drift (header shifts, added /
   * removed columns) is the expected, normal output of a sync.
   */
  private static assertDriftSeverityAllowsCommit(drift: DriftReport): void {
    if (drift.severity === "blocker") {
      throw new ApiError(
        409,
        ApiCode.LAYOUT_PLAN_DRIFT_BLOCKER,
        "Blocker-level drift detected — commit halted.",
        { drift }
      );
    }
    if (drift.severity === "warn") {
      throw new ApiError(
        409,
        ApiCode.LAYOUT_PLAN_DRIFT_HALT,
        "Drift at 'warn' severity — region drift knobs require halt.",
        { drift }
      );
    }
  }

  private static async ensureInstanceInOrg(
    connectorInstanceId: string,
    organizationId: string,
    client: DbClient = db
  ): Promise<void> {
    const [row] = await (client as typeof db)
      .select({ id: connectorInstances.id })
      .from(connectorInstances)
      .where(
        and(
          eq(connectorInstances.id, connectorInstanceId),
          eq(connectorInstances.organizationId, organizationId)
        )
      )
      .limit(1);
    if (!row) {
      throw new ApiError(
        404,
        ApiCode.LAYOUT_PLAN_CONNECTOR_INSTANCE_NOT_FOUND,
        "Connector instance not found for this organization"
      );
    }
  }

  /**
   * Write one group's records into `entity_records` via
   * `upsertManyBySourceId`. Translates `ExtractedRecord.fields` (whose keys
   * are the source-field name for static field segments, and
   * `segment.axisName` / `cellValueField.name` for pivot regions)
   * into `normalizedData` keyed by the binding's resolved `normalizedKey` —
   * the same value reconcile wrote to `FieldMapping.normalizedKey`, so
   * downstream readers can look the record's fields up by the mapping's key.
   * The caller-supplied `normalizedKeyByRecordFieldKey` covers both keying
   * conventions; the catalog-key / raw-field-name fallbacks below remain as
   * safety nets for entries the bindings list didn't cover. Computes
   * created / updated / unchanged by comparing against existing rows by
   * (entity, sourceId, checksum).
   */
  private static async writeRecords(
    connectorEntityId: string,
    records: ExtractedRecord[],
    catalogById: Map<string, ColumnDefinitionSelect>,
    normalizedKeyByRecordFieldKey: Map<string, string>,
    organizationId: string,
    userId: string,
    tx: DbClient,
    /**
     * Run-scoped watermark for `synced_at`. When undefined, defaults to
     * `Date.now()` per record (commit's original behavior). Sync passes
     * `runStartedAt` so a downstream `reapBeforeWatermark` can
     * reap rows that pre-date the run.
     */
    syncedAtOverride?: number,
    /**
     * Per-chunk row-count callback for progress reporting. The caller
     * (`commit`) accumulates rows across targets and converts to a
     * 10..85 percentage that feeds Bull's progress event. Optional —
     * sync's call path doesn't currently pass one.
     */
    reportRowsWritten?: (rowsThisChunk: number) => void,
    /**
     * #973: this commit changed the entity's validation rules, so a row
     * whose checksum matches is still normalized and validated again rather
     * than skipped. It counts as `updated`.
     */
    revalidateUnchanged = false
  ): Promise<LayoutPlanCommitResult["recordCounts"]> {
    if (records.length === 0) {
      return { created: 0, updated: 0, unchanged: 0, invalid: 0 };
    }

    // Dedup records by sourceId within the group — two regions that contribute
    // the same source_id to the same entity (common when regions merge) must
    // collapse into one row. Merge fields last-writer-wins; re-compute the
    // checksum over the merged fields so upsert change detection stays honest.
    const mergedBySourceId = new Map<string, ExtractedRecord>();
    for (const record of records) {
      const prev = mergedBySourceId.get(record.sourceId);
      if (!prev) {
        mergedBySourceId.set(record.sourceId, record);
        continue;
      }
      const mergedFields = { ...prev.fields, ...record.fields };
      mergedBySourceId.set(record.sourceId, {
        ...record,
        fields: mergedFields,
        checksum: computeChecksum(mergedFields),
      });
    }
    const dedupedRecords = Array.from(mergedBySourceId.values());

    const sourceIds = dedupedRecords.map((r) => r.sourceId);
    const existingRows =
      await DbService.repository.entityRecords.findBySourceIds(
        connectorEntityId,
        sourceIds,
        { includeDeleted: true },
        tx
      );
    // #1442: a key can hold a live record and deleted ones (a write after a
    // delete adds a new record). Match the live one; bring a deleted one back
    // only when no live record holds the key, or the resurrected row would
    // collide with the live one on the entity's source-id index.
    const existingBySourceId = new Map<string, (typeof existingRows)[number]>();
    for (const row of existingRows) {
      const held = existingBySourceId.get(row.sourceId);
      if (!held || (held.deleted !== null && row.deleted === null)) {
        existingBySourceId.set(row.sourceId, row);
      }
    }

    // #968: coerce each value to its column's type, as REST sync and
    // revalidation do. Raw cell text bound into a typed wide-table column
    // made Postgres parse it, and one unparseable cell (`10 HP` in a number
    // column) failed the whole commit with 22P02. Read in this transaction,
    // after reconcile wrote the mappings.
    const normalizationMappings = await NormalizationService.loadMappings(
      connectorEntityId,
      tx
    );

    const toUpsert: EntityRecordInsert[] = [];
    /**
     * `normalizedData` lives on the wide table after slice 6; carry it
     * here keyed by `entity_records.id` so the wide-table projection
     * below can find it. (EntityRecordInsert no longer has the field.)
     */
    const normalizedByRecordId = new Map<string, Record<string, unknown>>();
    const toResurrect: Array<{
      id: string;
      sourceId: string;
      organizationId: string;
      normalizedData: Record<string, unknown>;
      data: Partial<EntityRecordInsert>;
    }> = [];
    /**
     * IDs of unchanged rows. The data hasn't changed so we skip the
     * upsert to avoid churn — but we still need to bump `synced_at` to
     * the run's watermark, otherwise the post-write
     * `reapBeforeWatermark` would treat them as "didn't
     * appear in this run" and soft-delete them all.
     */
    const unchangedIds: string[] = [];
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    let invalid = 0;
    const now = Date.now();
    const syncedAt = syncedAtOverride ?? now;

    for (const record of dedupedRecords) {
      const prev = existingBySourceId.get(record.sourceId);
      if (
        !revalidateUnchanged &&
        prev &&
        prev.checksum === record.checksum &&
        prev.deleted === null
      ) {
        unchanged++;
        unchangedIds.push(prev.id);
        continue;
      }

      const keyedData: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(record.fields)) {
        // Map the record-field key (source-field name for statics, axis or
        // field name for pivot/cellValueField) to the same normalizedKey reconcile
        // wrote on the FieldMapping. Catalog-key / raw-field-name remain as
        // last-resort fallbacks for entries no binding covered.
        const key =
          normalizedKeyByRecordFieldKey.get(k) ?? catalogById.get(k)?.key ?? k;
        keyedData[key] = v;
      }
      // Keyed by normalizedKey, which the normalizer reads first. A mapping
      // whose key the record lacks gets an explicit empty slot: otherwise
      // the normalizer falls back to its sourceField (its header text), which
      // can be another binding's normalizedKey and hand it that value.
      for (const m of normalizationMappings) {
        if (!(m.normalizedKey in keyedData)) keyedData[m.normalizedKey] = null;
      }
      const { normalizedData, validationErrors, isValid } =
        NormalizationService.normalizeWithMappings(
          normalizationMappings,
          keyedData
        );
      if (!isValid) invalid++;

      // Resurrection branch: a prior soft-delete (manual "clear records"
      // or watermark reap) left a row with this `(connector_entity_id,
      // source_id)` and `deleted IS NOT NULL`. The partial unique index
      // backing the upsert excludes that row, so reusing its id in the
      // bulk INSERT would collide on the primary key. Instead, do an
      // explicit per-row UPDATE that clears `deleted`/`deletedBy` and
      // stamps the fresh data. Preserves the original row's id so any
      // group-membership / tag-assignment FKs still resolve.
      if (prev && prev.deleted !== null) {
        toResurrect.push({
          id: prev.id,
          // `sourceId`, `organizationId`, and `normalizedData` are NOT
          // updated on the `entity_records` row — the first two are
          // invariant, and after Phase 2 slice 6 there's no JSONB
          // column to hold the third. We carry them on the top-level
          // payload as a convenience for the wide-table projection;
          // `bulkResurrect` only writes the entries under `data`.
          sourceId: prev.sourceId,
          organizationId: prev.organizationId,
          normalizedData,
          data: {
            data: record.fields,
            checksum: record.checksum,
            syncedAt,
            validationErrors,
            isValid,
            updated: now,
            updatedBy: userId,
            deleted: null,
            deletedBy: null,
          },
        });
        // Conceptually a "create" from the user's perspective: the row
        // wasn't visible before this sync, now it is.
        created++;
        continue;
      }

      // Carry `normalizedData` on a sidecar map so the wide-table
      // projection below sees it; `EntityRecordInsert` no longer has
      // a `normalizedData` field after slice 6.
      const rowId = prev?.id ?? SystemUtilities.id.v4.generate();
      toUpsert.push({
        id: rowId,
        organizationId,
        connectorEntityId,
        data: record.fields,
        sourceId: record.sourceId,
        checksum: record.checksum,
        syncedAt,
        origin: "sync",
        validationErrors,
        isValid,
        created: prev?.created ?? now,
        // #731: the record's audit stamp (kept on update), not a permission object.
        createdBy: prev?.createdBy ?? userId,
        updated: prev ? now : null,
        updatedBy: prev ? userId : null,
        deleted: null,
        deletedBy: null,
      });
      normalizedByRecordId.set(rowId, normalizedData);
      if (prev) updated++;
      else created++;
    }

    // The entity-records writes and the matching wide-table upserts run
    // inside a per-entity advisory lock so they serialise with the
    // reconciler's DDL on the same entity. `withEntityLock` opens a
    // savepoint inside the caller's transaction; the lock auto-releases
    // on commit/rollback.
    await withEntityLock(tx, connectorEntityId, async (locked) => {
      // Resolve the (normalizedKey → columnName) map once per write
      // call. The statement cache joins field_mappings + wide_table_columns
      // so this is cheap (no extra DB hit beyond the cache build).
      const stmt = await wideTableStatementCache.get(connectorEntityId, locked);
      const mappings = buildMappingsForProjection(stmt.columns);

      if (toUpsert.length > 0) {
        const written =
          await DbService.repository.entityRecords.upsertManyBySourceId(
            toUpsert,
            locked,
            reportRowsWritten
          );
        await DbService.repository.wideTable.upsertMany(
          connectorEntityId,
          recordsAsWritten(toUpsert, written).map(([r, id]) =>
            projectToWideRow(
              {
                id,
                organizationId: r.organizationId,
                sourceId: r.sourceId,
                syncedAt: r.syncedAt,
                isValid: r.isValid,
                normalizedData: normalizedByRecordId.get(r.id) ?? null,
              },
              mappings
            )
          ),
          locked,
          // #1470: this transaction just wrote these records.
          { recordsWrittenInTransaction: true }
        );
      }

      if (toResurrect.length > 0) {
        // Resurrection runs per-row inside the repo and is typically tiny
        // (only fires when a prior sync soft-deleted rows that have
        // reappeared). Bill the whole batch to the progress reporter so
        // the percent doesn't stall mid-write.
        const resurrected = new Set(
          await DbService.repository.entityRecords.bulkResurrect(
            toResurrect,
            locked
          )
        );
        reportRowsWritten?.(toResurrect.length);

        // A record removed since it was read can't be brought back, so it is
        // added again under a new id. Either way it counted as created.
        const gone = toResurrect.filter((r) => !resurrected.has(r.id));
        const readded =
          gone.length > 0
            ? recordsAsWritten(
                gone,
                await DbService.repository.entityRecords.upsertManyBySourceId(
                  gone.map(
                    (r) =>
                      ({
                        ...r.data,
                        id: SystemUtilities.id.v4.generate(),
                        organizationId: r.organizationId,
                        connectorEntityId,
                        sourceId: r.sourceId,
                        origin: "sync",
                        created: now,
                        createdBy: userId,
                        updated: null,
                        updatedBy: null,
                        deleted: null,
                        deletedBy: null,
                      }) as EntityRecordInsert
                  ),
                  locked
                )
              )
            : [];

        await DbService.repository.wideTable.upsertMany(
          connectorEntityId,
          [
            ...toResurrect
              .filter((r) => resurrected.has(r.id))
              .map((r): [(typeof toResurrect)[number], string] => [r, r.id]),
            ...readded,
          ].map(([r, id]) =>
            projectToWideRow(
              {
                id,
                organizationId: r.organizationId,
                sourceId: r.sourceId,
                syncedAt: (r.data.syncedAt ?? syncedAt) as number,
                isValid: (r.data.isValid ?? true) as boolean,
                normalizedData: r.normalizedData,
              },
              mappings
            )
          ),
          locked,
          // #1470: this transaction just wrote these records.
          { recordsWrittenInTransaction: true }
        );
      }

      if (unchangedIds.length > 0) {
        await DbService.repository.entityRecords.bulkUpdateSyncedAt(
          unchangedIds,
          syncedAt,
          locked,
          reportRowsWritten
        );
        // Wide rows need their `synced_at` bumped to the run's watermark
        // too, otherwise a downstream watermark sweep that consults the
        // wide table (phase 3+) would treat them as stale.
        //
        // Chunked (#436): `unchangedIds` grows with the entity, and an
        // unbounded `IN (…)` built by `sql.join` overflows the V8 stack when
        // Drizzle serialises it. Same remedy as `wideTable.upsertMany` and
        // `deleteByEntityRecordIds`.
        for (let i = 0; i < unchangedIds.length; i += WIDE_TABLE_CHUNK_SIZE) {
          const chunk = unchangedIds.slice(i, i + WIDE_TABLE_CHUNK_SIZE);
          const idList = sql.join(
            chunk.map((id) => sql`${id}`),
            sql`, `
          );
          await (locked as typeof db).execute(
            sql`UPDATE ${sql.raw(`"er__${connectorEntityId}"`)} SET "synced_at" = ${syncedAt} WHERE "entity_record_id" IN (${idList})`
          );
        }
      }
    });

    return { created, updated, unchanged, invalid };
  }
}

interface PlanBindingWithSource {
  columnDefinitionId: string;
  sourceField: string;
  /**
   * The key under which this binding's value will appear in
   * `ExtractedRecord.fields`. Replay emits static field-segment values keyed
   * by source-field name, and pivot segment + cellValueField values
   * keyed by their human-readable name (axisName / cellValueField.name).
   * `writeRecords` consults this key to translate `record.fields` into
   * `normalizedData` keyed by the FieldMapping's normalizedKey.
   */
  recordFieldKey: string;
  isPrimaryKey?: boolean;
  excluded?: boolean;
  normalizedKey?: string;
  required?: boolean;
  defaultValue?: string | null;
  format?: string | null;
  enumValues?: string[] | null;
  refEntityKey?: string | null;
  refNormalizedKey?: string | null;
}
