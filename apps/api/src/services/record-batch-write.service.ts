import { DbService } from "./db.service.js";
import { NormalizationService } from "./normalization.service.js";
import { RecordWriteService, sourceValue } from "./record-write.service.js";
import { wideTableStatementCache } from "./wide-table-statement.cache.js";
import type { DbClient } from "../db/repositories/base.repository.js";

type Data = Record<string, unknown>;

export interface RecordPatch {
  recordId: string;
  patch: { data?: Data; normalizedData?: Data };
}

/**
 * #1304: record writes over many records of one entity, in one transaction,
 * with one statement per store per chunk. The single-record PATCH and DELETE
 * are these over one record, so a bulk edit or delete behaves exactly as the
 * single one: the same merge, normalization and validity, the same wide-table
 * write and tombstone.
 */
export class RecordBatchWriteService {
  /**
   * Merge each patch into its record's stored `data` and store the
   * normalized values and validity, as `RecordWriteService` defines them.
   * The records are locked (in id order) before their `data` is read, and the
   * mappings read once, in `tx`. A value that fails validation is saved with
   * the record marked invalid (`invalid` lists them), as a single edit saves
   * it; a geometry the normalizer can't parse refuses the whole call with
   * #757's 400. A geometry field no patch changes keeps its stored shape and
   * isn't audited again (#1482), so a shape saved before a rule refused it
   * doesn't block an edit to another field. A record that isn't a live record of this entity is in
   * `missing` and untouched. Patches for one record apply in order.
   */
  static async patchMany(
    tx: DbClient,
    args: { connectorEntityId: string; patches: RecordPatch[]; userId: string }
  ): Promise<{ updated: string[]; invalid: string[]; missing: string[] }> {
    const { connectorEntityId, patches, userId } = args;
    if (patches.length === 0) return { updated: [], invalid: [], missing: [] };

    const ids = [...new Set(patches.map((p) => p.recordId))];
    const rows =
      await DbService.repository.entityRecords.findLiveByIdsForUpdate(
        connectorEntityId,
        ids,
        tx
      );
    const live = new Set(rows.map((r) => r.id));
    const missing = ids.filter((id) => !live.has(id));
    if (rows.length === 0) return { updated: [], invalid: [], missing };

    const mappings = await NormalizationService.loadMappings(
      connectorEntityId,
      tx
    );
    const merged = rows.map((row) => ({
      row,
      data: patches
        .filter((p) => p.recordId === row.id)
        .reduce(
          (acc, p) => RecordWriteService.mergePatch(mappings, acc, p.patch),
          (row.data ?? {}) as Data
        ),
    }));
    const geometryMappings = mappings.filter(
      (m) => m.columnDefinition?.type === "geometry"
    );
    // Named, or its source value replaced: two fields can read one source, so
    // the patch's keys alone don't say which shapes it changes. The merge
    // keeps the reference of a value it doesn't replace.
    const untouchedGeometry = (row: (typeof rows)[number], data: Data) => {
      const named = new Set(
        patches
          .filter((p) => p.recordId === row.id)
          .flatMap(({ patch }) => [
            ...Object.keys(patch.data ?? {}),
            ...Object.keys(patch.normalizedData ?? {}),
          ])
      );
      const stored = (row.data ?? {}) as Data;
      return new Set(
        geometryMappings
          .filter(
            (m) =>
              !named.has(m.normalizedKey) &&
              !named.has(m.sourceField) &&
              sourceValue(m, stored) === sourceValue(m, data)
          )
          .map((m) => m.normalizedKey)
      );
    };
    const results = RecordWriteService.normalize(
      mappings,
      merged.map((m) => ({ sourceId: m.row.sourceId, input: m.data }))
    );

    await DbService.repository.entityRecords.bulkUpdateData(
      merged.map((m, i) => ({
        id: m.row.id,
        data: m.data,
        isValid: results[i].isValid,
        validationErrors: results[i].validationErrors,
      })),
      userId,
      tx
    );
    // Before the reconciler has run there is no wide row to write; the
    // reconcile fills it from `entity_records`.
    const stmt = await wideTableStatementCache.get(connectorEntityId, tx);
    if (stmt.columns.length > 0) {
      await DbService.repository.wideTable.updateMany(
        connectorEntityId,
        merged.map((m, i) => {
          const untouched = untouchedGeometry(m.row, m.data);
          return {
            entityRecordId: m.row.id,
            normalizedData: Object.fromEntries(
              Object.entries(results[i].normalizedData).filter(
                ([key]) => !untouched.has(key)
              )
            ),
            isValid: results[i].isValid,
          };
        }),
        tx
      );
    }
    // `isValid` is part of the count fingerprint: the caller invalidates
    // `EntityRecordCountCache` after its transaction commits, as a delete's
    // does, so a count read can't cache the pre-edit totals (#1232).
    return {
      updated: merged.map((m) => m.row.id),
      invalid: merged
        .filter((_, i) => !results[i].isValid)
        .map((m) => m.row.id),
      missing,
    };
  }

  /**
   * Soft-delete records and mark their wide rows deleted with the same stamp,
   * in `tx` (#450: no orphan window). A record that isn't a live record of
   * this entity is in `missing` and untouched. The caller invalidates
   * `EntityRecordCountCache` after its transaction commits, so a count read
   * can't cache the pre-delete total (#1232).
   */
  static async deleteMany(
    tx: DbClient,
    args: { connectorEntityId: string; recordIds: string[]; userId: string }
  ): Promise<{ deleted: string[]; missing: string[] }> {
    const { connectorEntityId, recordIds, userId } = args;
    const ids = [...new Set(recordIds)];
    if (ids.length === 0) return { deleted: [], missing: [] };
    const rows =
      await DbService.repository.entityRecords.findLiveByIdsForUpdate(
        connectorEntityId,
        ids,
        tx
      );
    const deleted = rows.map((r) => r.id);
    const live = new Set(deleted);
    const missing = ids.filter((id) => !live.has(id));
    if (deleted.length > 0) {
      const deletedAt = Date.now();
      await DbService.repository.entityRecords.softDeleteMany(
        deleted,
        userId,
        tx,
        deletedAt
      );
      await DbService.repository.wideTable.deleteByEntityRecordIds(
        connectorEntityId,
        deleted,
        tx
      );
    }
    return { deleted, missing };
  }
}
