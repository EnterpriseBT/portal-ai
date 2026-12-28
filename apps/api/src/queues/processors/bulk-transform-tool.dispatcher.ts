/**
 * Per-batch tool-dispatch fan-out for the bulk_transform processor
 * (#85 Phase 4 slice 0).
 *
 * Invoked by the bulk-transform processor when `expression.kind ===
 * "tool"`. For each source row in the batch, build the tool input
 * (merge static args with the source row's keyField value), invoke
 * the tool with bounded concurrency + optional rate limit + per-call
 * timeout, and collect success / failure tuples.
 *
 * No DB I/O here — the processor handles per-batch UPSERT against the
 * target wide table using the dispatcher's `successes[]`. This module
 * is pure compute, mock-friendly via the injected `toolExecutor`.
 */

import { pLimit } from "../../adapters/rest-api/p-limit.util.js";
import { TokenBucket } from "../../utils/token-bucket.util.js";
import { stripNulDeep } from "../../utils/nul-character.util.js";

export interface BulkDispatchMetadata {
  /** Max concurrent in-flight invocations per batch. */
  maxConcurrency: number;
  /** Per-call wall-clock budget. Calls past this reject as failures. */
  timeoutMs: number;
  /** Optional token-bucket rate cap across all in-flight calls. */
  ratePerSec?: number;
  /** Documents whether retrying a failed call is safe (advisory). */
  idempotent?: boolean;
  /** Used by `transform_entity_records`' ETA estimate. */
  estimatedMsPerCall?: number;
  /** Drives the cost-acknowledgement gate in `transform_entity_records`. */
  costHint?: "free" | "metered" | "expensive";
}

export interface DispatchOptions {
  toolMetadata: BulkDispatchMetadata;
  /** Static args from `expression.args` merged into every per-record input. */
  staticArgs?: Record<string, unknown>;
  /** Wide-column name on the source whose value seeds `sourceKey` for the
   *  upsert + the per-record input. #1418: absent when every write targets
   *  the source entity; the key is then the row's `entity_record_id`. */
  keyField?: string;
  /** Committed batch of source rows. */
  batch: Array<Record<string, unknown>>;
  /** Closed-over Tool.execute. Tests pass a stub; production passes the
   *  resolved tool from `ToolService.lookupBulkDispatchable`. */
  toolExecutor: (input: Record<string, unknown>) => Promise<unknown>;
}

export interface DispatchSuccess {
  sourceKey: string;
  /** #1418: the source record's entity_record_id, and its row. */
  recordId: string;
  sourceRow: Record<string, unknown>;
  value: Record<string, unknown>;
}

export interface DispatchFailure {
  sourceKey: string;
  recordId: string;
  error: {
    code: string;
    message: string;
    recommendation?: string;
  };
}

export interface DispatchResult {
  successes: DispatchSuccess[];
  /** #805: strings whose U+0000 was stripped from the tool results. */
  nulStrippedValues: number;
  failures: DispatchFailure[];
  batchDurationMs: number;
}

/**
 * Wrap a promise with a wall-clock timeout. Rejects with a tagged
 * error so the caller can branch on `error.code`.
 */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => {
      reject(
        Object.assign(new Error(`Call timed out after ${ms}ms`), {
          code: "BULK_DISPATCH_CALL_TIMEOUT",
        })
      );
    }, ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

export async function dispatchBatch(
  opts: DispatchOptions
): Promise<DispatchResult> {
  const start = Date.now();
  const limit = pLimit(opts.toolMetadata.maxConcurrency);
  const bucket = opts.toolMetadata.ratePerSec
    ? new TokenBucket({ ratePerSec: opts.toolMetadata.ratePerSec })
    : null;

  const successes: DispatchSuccess[] = [];
  const failures: DispatchFailure[] = [];
  let nulStrippedValues = 0;

  const results = await Promise.allSettled(
    opts.batch.map((row) => {
      const sourceKey = String(row[opts.keyField ?? "entity_record_id"] ?? "");
      const recordId = String(row["entity_record_id"] ?? "");
      return limit(async () => {
        if (bucket) await bucket.acquire();
        // Tools declare their `parameterSchema` against the source
        // row's columns (e.g. `c_id`, `c_diameter_km_min`) and expect
        // those values at the top level of `input`. Spread the row
        // last so its columns ALWAYS win over `staticArgs` — agents
        // sometimes pass static args that overlap row keys (e.g. as
        // "field-name hints"), and we don't want those literal strings
        // clobbering the real values. `sourceKey` + `sourceRow` are
        // kept alongside as canonical helpers for tools that need
        // metadata or full-row access.
        const input = {
          ...(opts.staticArgs ?? {}),
          ...row,
          sourceKey,
          sourceRow: row,
        };
        try {
          const value = (await withTimeout(
            opts.toolExecutor(input),
            opts.toolMetadata.timeoutMs
          )) as Record<string, unknown>;
          return { kind: "ok" as const, sourceKey, recordId, row, value };
        } catch (err) {
          const code =
            (err as { code?: string }).code ?? "BULK_DISPATCH_CALL_FAILED";
          const message = err instanceof Error ? err.message : String(err);
          return {
            kind: "err" as const,
            sourceKey,
            recordId,
            error: { code, message },
          };
        }
      });
    })
  );

  if (bucket) bucket.destroy();

  for (const r of results) {
    if (r.status === "fulfilled") {
      const v = r.value;
      if (v.kind === "ok") {
        // #805: tool results are written into the target's wide table, and a
        // custom webhook's output can carry U+0000, which Postgres can't store.
        const { value, stripped } = stripNulDeep(v.value);
        nulStrippedValues += stripped;
        successes.push({
          sourceKey: v.sourceKey,
          recordId: v.recordId,
          sourceRow: v.row,
          value,
        });
      } else {
        failures.push({
          sourceKey: v.sourceKey,
          recordId: v.recordId,
          error: v.error,
        });
      }
    } else {
      // pLimit shouldn't reject (we catch inside the closure) but
      // guard so an unexpected throw still surfaces.
      failures.push({
        sourceKey: "<unknown>",
        recordId: "<unknown>",
        error: {
          code: "BULK_DISPATCH_CALL_FAILED",
          message:
            r.reason instanceof Error ? r.reason.message : String(r.reason),
        },
      });
    }
  }

  return {
    successes,
    failures,
    nulStrippedValues,
    batchDurationMs: Date.now() - start,
  };
}
