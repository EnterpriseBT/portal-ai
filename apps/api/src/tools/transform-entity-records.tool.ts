import { z } from "zod";
import { tool } from "ai";

import { Tool } from "../types/tools.js";
import {
  ApiCode,
  ApiCodeDefaultRecommendation,
} from "../constants/api-codes.constants.js";
import { ApiError } from "../services/http.service.js";
import { DbService } from "../services/db.service.js";
import { JobLockService } from "../services/job-lock.service.js";
import { BulkTransformService } from "../services/bulk-transform.service.js";
import {
  assertNoFramingAliases,
  parsePortalSqlExpression,
  parseTransformProjection,
} from "../services/portal-sql-parse.util.js";
import { ToolService } from "../services/tools.service.js";
import { wideTableStatementCache } from "../services/wide-table-statement.cache.js";
import {
  CostAcknowledgementService,
  computeJobSignature,
} from "../services/cost-acknowledgement.service.js";
import { createLogger } from "../utils/logger.util.js";
import { ConnectorTypePolicy } from "../services/connector-type-policy.service.js";
import { JobEventsService } from "../services/job-events.service.js";
import { bulkPreflightEnvelope } from "./tool-error.util.js";
import { queuedOrFalse, withQueuedNote } from "./queued-job.util.js";
import { MAX_BULK_RECORDS } from "@portalai/core/constants";

const logger = createLogger({ module: "transform-entity-records-tool" });

// #1232: field text trimmed for the agent's prompt prefix. Every constraint
// stays; the expensive-tool gate is server-enforced (acknowledgeCost).
const ValueFromSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tool_result") }),
  z.object({
    kind: z.literal("tool_path"),
    path: z
      .string()
      .describe(
        "Lodash path into the tool's per-record output, e.g. " +
          "`diameter.km.avg`; empty string is the whole result."
      ),
  }),
  z.object({
    kind: z.literal("sql_alias"),
    alias: z
      .string()
      .describe("An alias declared in the SQL `expression.value` (`AS …`)."),
  }),
  z.object({
    kind: z.literal("source_column"),
    column: z
      .string()
      .describe(
        "Source wide-column (its `wideColumnName`), copied to the target as is."
      ),
  }),
  z.object({
    kind: z.literal("constant"),
    value: z
      .unknown()
      .describe("Written to every row; must cast to the target column's type."),
  }),
]);

const WriteSchema = z.object({
  targetConnectorEntityId: z
    .string()
    .describe(
      "Entity to write into (id from `station_context`); locked while the " +
        "job runs."
    ),
  column: z
    .string()
    .describe(
      "Target wide-column (`columns[].wideColumnName` in `station_context`)."
    ),
  valueFrom: ValueFromSchema,
});

const ExpressionSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("sql"),
    value: z
      .string()
      .describe(
        "Projection of ONLY the derived columns, each `<expr> AS <alias>` " +
          "(bare columns are rejected). A window (`… OVER (…)`) is computed " +
          "over every record the filter selects, as the job found them; an " +
          "aggregate needs `OVER`. Ties in the window's order break on " +
          "`entity_record_id`, except RANK-type functions and " +
          "SUM/COUNT/AVG/MIN/MAX without `ROWS`: ties share those. " +
          "A write to the source entity fills the record each row came " +
          "from. E.g. " +
          '`("c_min_km" + "c_max_km") / 2.0 AS avg_km`.'
      ),
    writes: z
      .array(WriteSchema)
      .min(1)
      .describe(
        "Where each alias lands: one or more columns, on one or more entities."
      ),
  }),
  z.object({
    kind: z.literal("tool"),
    ref: z
      .string()
      .describe(
        "Exact tool name from `station_context`; it must declare " +
          "bulkDispatch metadata."
      ),
    args: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "Static arguments for every per-record call (e.g. a unit system). " +
          "The source row's columns, `sourceKey` and `sourceRow` are passed " +
          "automatically."
      ),
    writes: z
      .array(WriteSchema)
      .min(1)
      .describe(
        "Where the tool's per-record value (or its `tool_path` parts) lands."
      ),
  }),
]);

const InputSchema = z.object({
  sourceConnectorEntityId: z
    .string()
    .describe(
      "Entity to scan; locked during the job. Id from " +
        "`station_context`; never ask the user."
    ),
  expression: ExpressionSchema,
  keyField: z
    .string()
    .optional()
    .describe(
      "Only for writes to another entity: the source wide-column matched " +
        "against that entity's `source_id` (a key no record holds adds a " +
        "record) or, for a `matchBy` target, against its match column (a " +
        "key no record holds adds nothing), e.g. `c_parcel_id`. A source " +
        "record with no key value writes nothing there and fails as " +
        "`BULK_TRANSFORM_KEY_MISSING`. " +
        "Leave it out when every write " +
        "targets the source entity: those fill the source records themselves."
    ),
  matchBy: z
    .array(
      z.object({
        targetConnectorEntityId: z.string(),
        column: z
          .string()
          .describe(
            "That target's text or number column (its `wideColumnName`), compared with `keyField`."
          ),
      })
    )
    .min(1)
    .optional()
    .describe(
      "Targets to fill by one of their own columns instead of `source_id`: " +
        "every record whose column equals the key is filled, a key matching " +
        "none is reported, and no record is added. One entry per target; " +
        "never the source entity."
    ),
  batchSize: z
    .number()
    .int()
    .positive()
    .max(10_000)
    .optional()
    .describe("Per-batch UPSERT count; defaults to 1000."),
  acknowledgeCost: z
    .boolean()
    .optional()
    .describe(
      "Set only on the retry after the user confirmed an expensive tool " +
        "in a new message."
    ),
  sourceFilter: z
    .object({
      whereSqlFragment: z
        .string()
        .describe(
          "PostgreSQL WHERE fragment on the source rows, validated at " +
            "pre-flight. For retry-failed-only runs, e.g. " +
            "`c_parcel_id IN ('p-99','p-499')`."
        ),
    })
    .optional(),
});

/**
 * Convert any thrown error into the tool-result error envelope shape so
 * the agent can react. Wraps `ApiError` and unknown errors uniformly.
 */
function toEnvelope(err: unknown): Record<string, unknown> {
  return bulkPreflightEnvelope(err, {
    tool: "transform_entity_records",
    fallback: "The bulk transform couldn't start.",
  });
}

/** #1441: how one target of a started job is written, as the result says. */
export interface TargetPlan {
  targetConnectorEntityId: string;
  target: string;
  matchedBy: "record" | "source_id" | "column";
  matchColumn?: string;
  addsRecords: boolean;
  summary: string;
}

export function targetPlans(args: {
  targetConnectorEntityIds: string[];
  sourceConnectorEntityId: string;
  matchBy:
    | Array<{ targetConnectorEntityId: string; column: string }>
    | undefined;
  labels: Map<string, string>;
}): TargetPlan[] {
  return args.targetConnectorEntityIds.map((id) => {
    const target = args.labels.get(id) ?? id;
    const name = JSON.stringify(target);
    if (id === args.sourceConnectorEntityId) {
      return {
        targetConnectorEntityId: id,
        target,
        matchedBy: "record",
        addsRecords: false,
        summary: `${name} fills its own records and adds none.`,
      };
    }
    const entry = args.matchBy?.find((m) => m.targetConnectorEntityId === id);
    if (entry) {
      return {
        targetConnectorEntityId: id,
        target,
        matchedBy: "column",
        matchColumn: entry.column,
        addsRecords: false,
        summary: `${name} fills the records whose ${entry.column} matches a key and adds none.`,
      };
    }
    return {
      targetConnectorEntityId: id,
      target,
      matchedBy: "source_id",
      addsRecords: true,
      summary: `${name} fills the record whose source_id matches a key, and adds a record for each key none holds.`,
    };
  });
}

export class TransformEntityRecordsTool extends Tool<typeof InputSchema> {
  slug = "transform_entity_records";
  name = "Transform Entity Records";
  description =
    "Run a per-record transform across a source entity and upsert the results into one or more target entities. " +
    "A write to the source entity fills its own records (no `keyField`). " +
    "A write to another entity needs `keyField`: it fills the record whose `source_id` equals the key, and adds a record for each key no record holds. " +
    "A file import keyed by row position has `source_id`s like `row-2`, which no value from your data matches, so check a few of the target's `source_id`s before writing to it by key. " +
    "To fill such a target's existing records by one of its own columns instead, pass `matchBy` with that column: it fills every record the key matches, never adds a record, and reports the keys that matched none. " +
    "Use it for writes of 100 or more records, where `entity_record_create` in a loop would exhaust your context. " +
    "When the user says what to match on (the target's `source_id` or one of its columns), match on that. " +
    "It returns a jobId, an ETA and `targets` at once: each target's `summary` says how it's matched and whether it can add records. " +
    "Starting the job ends your turn: its outcome isn't known yet, and the user follows it on the progress widget. The chat is locked until the job ends, when a job report joins the conversation. " +
    "If the result has `queued: true`, the job waits for the organization's running bulk job and starts by itself. " +
    "Express the derivation as a SQL projection in `expression.value` (e.g. `ST_Area(geometry::geography) / 4047 AS acreage`; " +
    "a window such as `SUM(x) OVER (ORDER BY d)` is computed over every source record the filter selects, and an aggregate needs `OVER`) " +
    "and land each alias with a `writes[]` entry: the target wide-column in `column`, the alias in " +
    '`valueFrom: { kind: "sql_alias", alias }`. ' +
    "**Expensive tools:** when `expression.kind === 'tool'` and the tool is `costHint: \"expensive\"`, the first call is " +
    "rejected with `BULK_DISPATCH_COST_NOT_ACKNOWLEDGED` and a cost estimate. Tell the user the cost, ask whether to proceed, " +
    "and end your turn. Retry with `acknowledgeCost: true` only after they reply: a retry in the same turn is refused. " +
    "To retry failed records (the failures table's retry button asks for this), call again with the same inputs and a `sourceFilter` scoped to the failed source keys (values of `keyField`, or of `entity_record_id` when there was none); never re-run the whole job. A `BULK_TRANSFORM_KEY_MISSING` failure can't be retried until its record has a key, nor a `BULK_TRANSFORM_KEY_INVALID` one until its key is a number; once the user has fixed them, scope the retry by the `entity_record_id`s the job report lists for them, since their keys changed. " +
    "Needs write permission on every target entity and read permission on the source.";

  get schema() {
    return InputSchema;
  }

  build(
    portalId: string,
    stationId: string,
    organizationId: string,
    userId: string
  ) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        try {
          const parsed = this.validate(input);

          const writes = parsed.expression.writes;
          const targetConnectorEntityIds = Array.from(
            new Set(writes.map((w) => w.targetConnectorEntityId))
          ).sort();
          // `writes[0]`'s target stands in for the set in the existence
          // re-check and the cost signature; the lock covers every target.
          const primaryTargetId = writes[0].targetConnectorEntityId;

          // Step 1 — source + target exist + org-scoped. #829: the permission
          // gate has already checked every target (in org, readable,
          // writable) and the source (readable) before this runs; this
          // re-check of the source and first target is defence in depth.
          const source = await DbService.repository.connectorEntities.findById(
            parsed.sourceConnectorEntityId
          );
          // #660: an entity in another org is indistinguishable from absent.
          if (!source || source.organizationId !== organizationId) {
            throw new ApiError(
              404,
              ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
              `Source entity not found: ${parsed.sourceConnectorEntityId}`
            );
          }
          const target =
            await DbService.repository.connectorEntities.findById(
              primaryTargetId
            );
          if (!target || target.organizationId !== organizationId) {
            throw new ApiError(
              404,
              ApiCode.CONNECTOR_ENTITY_NOT_FOUND,
              `Target entity not found: ${primaryTargetId}`
            );
          }

          // #660: the agent's SQL fragments are spliced into queries that run
          // outside the view-scoped SQL session, so each must be a scalar
          // expression over the source row — no relation, no sub-select, only
          // allowlisted functions. Checked before EXPLAIN / enqueue.
          // #1417: a window is allowed in the projection, and makes the job
          // compute over the whole filtered source first; an aggregate
          // without OVER is refused.
          let wholeSource = false;
          if (parsed.expression.kind === "sql") {
            const projection = parseTransformProjection(
              parsed.expression.value
            );
            wholeSource = projection.wholeSource;
            // #671: the projection can't shadow runBatch's framing columns
            // (__src_key / __source_row / __cursor), which would steer the cursor.
            assertNoFramingAliases(projection.parsed);
          }
          if (parsed.sourceFilter?.whereSqlFragment) {
            parsePortalSqlExpression(
              parsed.sourceFilter.whereSqlFragment,
              "where"
            );
          }

          // #1276: no writes into a connection of a type the install
          // doesn't offer.
          await ConnectorTypePolicy.assertEntitiesActive(
            targetConnectorEntityIds
          );

          // Step 2 — target lock. Slice 3 (#99): passes the full union
          // of write targets, not just `primaryTargetId`. A locked
          // entity anywhere in the set surfaces in the 409 details so
          // the agent (and UI) see every blocked target at once.
          // #769: a pre-check before the source scan; the enqueue below
          // re-checks atomically, and also locks the source entity.
          await JobLockService.assertNoneRunning(
            [...targetConnectorEntityIds, parsed.sourceConnectorEntityId].map(
              (id) => ({ kind: "connectorEntity" as const, id })
            ),
            { organizationId }
          );

          // Step 2a — the key rule (#1418). A write to the source fills
          // the record each row came from, so it needs no key; a write
          // to another entity matches its records by keyField.
          const otherTargetIds = targetConnectorEntityIds.filter(
            (id) => id !== parsed.sourceConnectorEntityId
          );
          if (otherTargetIds.length === 0 && parsed.keyField !== undefined) {
            throw new ApiError(
              400,
              ApiCode.BULK_JOB_KEY_FIELD_NOT_ALLOWED,
              "keyField applies only to writes to another entity; every write here targets the source entity, which is filled record by record.",
              {
                recommendation:
                  ApiCodeDefaultRecommendation[
                    ApiCode.BULK_JOB_KEY_FIELD_NOT_ALLOWED
                  ],
              }
            );
          }
          if (otherTargetIds.length > 0 && parsed.keyField === undefined) {
            throw new ApiError(
              400,
              ApiCode.BULK_JOB_KEY_FIELD_REQUIRED,
              "keyField is required: a write targets another entity, and keyField picks which of its records each source row fills.",
              {
                recommendation:
                  ApiCodeDefaultRecommendation[
                    ApiCode.BULK_JOB_KEY_FIELD_REQUIRED
                  ],
                details: { targetConnectorEntityIds: otherTargetIds },
              }
            );
          }

          // Then validate keyField exists on the source's wide
          // table. Catches the case where the agent invents a friendly
          // name (e.g. `asteroid_id` instead of `c_id`) — the SQL
          // would only blow up at runtime otherwise, and the job
          // would consume the target lock + sit failed in the queue.
          const sourceStmt = await wideTableStatementCache.get(
            parsed.sourceConnectorEntityId
          );
          const sourceWideColumns = sourceStmt.columns.map((c) => c.columnName);
          if (
            parsed.keyField !== undefined &&
            !sourceWideColumns.includes(parsed.keyField)
          ) {
            throw new ApiError(
              400,
              ApiCode.BULK_JOB_KEY_FIELD_INVALID,
              `keyField '${parsed.keyField}' is not a wide-column on the source entity.`,
              {
                recommendation:
                  ApiCodeDefaultRecommendation[
                    ApiCode.BULK_JOB_KEY_FIELD_INVALID
                  ],
                details: {
                  availableColumns: sourceWideColumns.slice().sort(),
                },
              }
            );
          }

          // Step 2b — slice 2 (#99): per-write validation pipeline.
          // For each unique target id load its wide-column map (one
          // cache.get per target); validate every write's column
          // exists on its target; per-kind sub-checks (constant cast,
          // source_column existence, sql_alias declared); for SQL kind,
          // reject declared aliases that no write references (catches
          // the agent projecting the keyField under an invented name).
          const targetColumnMaps = new Map<string, Map<string, string>>();
          for (const tid of targetConnectorEntityIds) {
            const stmt = await wideTableStatementCache.get(tid);
            const colMap = new Map<string, string>();
            for (const c of stmt.columns) colMap.set(c.columnName, c.pgType);
            targetColumnMaps.set(tid, colMap);
          }

          // Step 2c (#1441) — each matchBy entry fills one target by one
          // of its text or number columns, which no write may change.
          const matchBy = parsed.matchBy?.map((entry) => {
            const refuse = (code: ApiCode, message: string): never => {
              throw new ApiError(400, code, message, {
                recommendation: ApiCodeDefaultRecommendation[code],
                details: { matchBy: entry },
              });
            };
            const tid = entry.targetConnectorEntityId;
            if (tid === parsed.sourceConnectorEntityId) {
              refuse(
                ApiCode.BULK_JOB_MATCH_TARGET_INVALID,
                "matchBy can't name the source entity: the source entity is filled by record id."
              );
            }
            if (!targetColumnMaps.has(tid)) {
              refuse(
                ApiCode.BULK_JOB_MATCH_TARGET_INVALID,
                `matchBy names '${tid}', which no write targets.`
              );
            }
            if (
              parsed.matchBy!.filter((m) => m.targetConnectorEntityId === tid)
                .length > 1
            ) {
              refuse(
                ApiCode.BULK_JOB_MATCH_TARGET_INVALID,
                `matchBy names '${tid}' more than once; give one column per target.`
              );
            }
            const pgType = targetColumnMaps.get(tid)!.get(entry.column);
            if (pgType === undefined) {
              refuse(
                ApiCode.BULK_JOB_MATCH_COLUMN_INVALID,
                `matchBy column '${entry.column}' is not a wide-column on target entity '${tid}'.`
              );
            }
            if (pgType !== "text" && pgType !== "numeric") {
              refuse(
                ApiCode.BULK_JOB_MATCH_COLUMN_TYPE,
                `matchBy column '${entry.column}' is ${pgType}; only text and number columns can be matched.`
              );
            }
            if (
              writes.some(
                (w) =>
                  w.targetConnectorEntityId === tid && w.column === entry.column
              )
            ) {
              refuse(
                ApiCode.BULK_JOB_MATCH_COLUMN_WRITTEN,
                `A write sets '${entry.column}', the column '${tid}' is matched on.`
              );
            }
            return {
              targetConnectorEntityId: tid,
              column: entry.column,
              pgType: pgType as "text" | "numeric",
            };
          });

          for (const [i, write] of writes.entries()) {
            const targetCols = targetColumnMaps.get(
              write.targetConnectorEntityId
            )!;

            // 2b.1 — target column exists.
            if (!targetCols.has(write.column)) {
              throw new ApiError(
                400,
                ApiCode.BULK_JOB_EXPRESSION_INVALID,
                `writes[${i}]: column '${write.column}' is not a wide-column on target entity '${write.targetConnectorEntityId}'.`,
                {
                  recommendation:
                    ApiCodeDefaultRecommendation[
                      ApiCode.BULK_JOB_EXPRESSION_INVALID
                    ],
                  details: {
                    write: {
                      targetConnectorEntityId: write.targetConnectorEntityId,
                      column: write.column,
                    },
                    availableTargetColumns: Array.from(
                      targetCols.keys()
                    ).sort(),
                  },
                }
              );
            }

            // 2b.2 — constant cast check against the target column's
            // PG type. Uses `BulkTransformService.canCastConstant` so
            // tests can mock the round-trip.
            if (write.valueFrom.kind === "constant") {
              const pgType = targetCols.get(write.column)!;
              const ok = await BulkTransformService.canCastConstant(
                write.valueFrom.value,
                pgType
              );
              if (!ok) {
                throw new ApiError(
                  400,
                  ApiCode.BULK_JOB_EXPRESSION_INVALID,
                  `writes[${i}]: constant value cannot be cast to '${pgType}' for column '${write.column}'.`,
                  {
                    recommendation:
                      ApiCodeDefaultRecommendation[
                        ApiCode.BULK_JOB_EXPRESSION_INVALID
                      ],
                    details: {
                      write: {
                        targetConnectorEntityId: write.targetConnectorEntityId,
                        column: write.column,
                      },
                      pgType,
                    },
                  }
                );
              }
            }

            // 2b.3 — source_column existence on the source wide table.
            if (write.valueFrom.kind === "source_column") {
              if (!sourceWideColumns.includes(write.valueFrom.column)) {
                throw new ApiError(
                  400,
                  ApiCode.BULK_JOB_EXPRESSION_INVALID,
                  `writes[${i}]: source_column '${write.valueFrom.column}' is not a wide-column on the source entity.`,
                  {
                    recommendation:
                      ApiCodeDefaultRecommendation[
                        ApiCode.BULK_JOB_EXPRESSION_INVALID
                      ],
                    details: {
                      write: {
                        targetConnectorEntityId: write.targetConnectorEntityId,
                        column: write.column,
                      },
                      availableSourceColumns: sourceWideColumns.slice().sort(),
                    },
                  }
                );
              }
            }
          }

          // 2b.4 — SQL-kind only: parse projection aliases, validate
          // each `sql_alias` write references a declared alias, and
          // flag declared aliases that no write picks up (the agent
          // projected something the writes[] map doesn't use — often
          // the keyField under an invented name).
          if (parsed.expression.kind === "sql") {
            const { parseProjections } =
              await import("../utils/sql-projection.util.js");
            let declaredAliases: string[];
            try {
              declaredAliases = parseProjections(parsed.expression.value).map(
                (p) => p.alias
              );
            } catch (err) {
              throw new ApiError(
                400,
                ApiCode.BULK_JOB_EXPRESSION_INVALID,
                err instanceof Error
                  ? err.message
                  : "Could not parse expression aliases.",
                {
                  recommendation:
                    ApiCodeDefaultRecommendation[
                      ApiCode.BULK_JOB_EXPRESSION_INVALID
                    ],
                }
              );
            }
            const declaredSet = new Set(declaredAliases);
            const referencedAliases = new Set<string>();
            for (const [i, write] of writes.entries()) {
              if (write.valueFrom.kind !== "sql_alias") continue;
              const alias = write.valueFrom.alias;
              if (!declaredSet.has(alias)) {
                throw new ApiError(
                  400,
                  ApiCode.BULK_JOB_EXPRESSION_INVALID,
                  `writes[${i}]: sql_alias '${alias}' is not declared in expression.value's projection.`,
                  {
                    recommendation:
                      ApiCodeDefaultRecommendation[
                        ApiCode.BULK_JOB_EXPRESSION_INVALID
                      ],
                    details: {
                      alias,
                      declaredAliases,
                    },
                  }
                );
              }
              referencedAliases.add(alias);
            }
            const unreferenced = declaredAliases.filter(
              (a) => !referencedAliases.has(a)
            );
            if (unreferenced.length > 0) {
              throw new ApiError(
                400,
                ApiCode.BULK_JOB_EXPRESSION_INVALID,
                `expression.value declares alias(es) ${unreferenced
                  .map((a) => `'${a}'`)
                  .join(
                    ", "
                  )} that no writes[] entry references. Either drop the alias from the projection or add a writes[] entry with valueFrom.kind === 'sql_alias' that references it.`,
                {
                  recommendation:
                    ApiCodeDefaultRecommendation[
                      ApiCode.BULK_JOB_EXPRESSION_INVALID
                    ],
                  details: {
                    unreferencedAliases: unreferenced,
                  },
                }
              );
            }
          }

          // Step 3 — expression kind: sql + tool both supported in
          // Phase 4. Tool kind has its own pre-flight chain (lookup,
          // cost-gate, ETA); sql kind continues to the EXPLAIN path.
          let toolMetadata:
            | import("@portalai/core/registries").BulkDispatchMetadata
            | undefined;
          let estimatedSecondsOverride: number | undefined;
          if (parsed.expression.kind === "tool") {
            // Step 2b above already validated each write's column on
            // its target — including the writes[0] case the prior
            // narrow Step 3a covered.

            const lookup = await ToolService.lookupBulkDispatchable(
              parsed.expression.ref,
              organizationId,
              stationId,
              userId
            );
            if (!lookup) {
              throw new ApiError(
                400,
                ApiCode.BULK_DISPATCH_TOOL_NOT_BULK_DISPATCHABLE,
                `Tool '${parsed.expression.ref}' isn't bulk-dispatchable. Add a 'bulkDispatch' metadata block to its toolpack descriptor.`,
                {
                  recommendation:
                    ApiCodeDefaultRecommendation[
                      ApiCode.BULK_DISPATCH_TOOL_NOT_BULK_DISPATCHABLE
                    ],
                }
              );
            }
            toolMetadata = lookup.metadata;

            // Cost gate — server-enforced. Two-step:
            //   1) No acknowledgeCost + expensive tool → record a
            //      pending entry tagged with `now`, reject with
            //      COST_NOT_ACKNOWLEDGED.
            //   2) acknowledgeCost: true on an expensive tool →
            //      validate against the recorded entry. The retry
            //      passes only if the user has sent a new message
            //      since the rejection (objective server-knowable
            //      signal). Otherwise reject with
            //      COST_ACKNOWLEDGEMENT_INVALID.
            //
            // Tool description's prompt-side flow is now belt-and-
            // suspenders; the agent CAN'T bypass this gate by setting
            // the flag unilaterally.
            if (toolMetadata.costHint === "expensive") {
              const signature = computeJobSignature({
                sourceConnectorEntityId: parsed.sourceConnectorEntityId,
                targetConnectorEntityId: primaryTargetId,
                expression: parsed.expression,
                keyField: parsed.keyField,
                batchSize: parsed.batchSize ?? 1_000,
              });

              if (parsed.acknowledgeCost !== true) {
                await CostAcknowledgementService.recordRejection(
                  portalId,
                  signature,
                  Date.now()
                );
                throw new ApiError(
                  400,
                  ApiCode.BULK_DISPATCH_COST_NOT_ACKNOWLEDGED,
                  `Tool '${parsed.expression.ref}' is declared expensive. Surface the cost to the user, then retry with acknowledgeCost: true AFTER they reply.`,
                  {
                    recommendation:
                      ApiCodeDefaultRecommendation[
                        ApiCode.BULK_DISPATCH_COST_NOT_ACKNOWLEDGED
                      ],
                  }
                );
              }

              const ack = await CostAcknowledgementService.validate(
                portalId,
                signature
              );
              if (!ack.ok) {
                const message =
                  ack.reason === "missing"
                    ? `No prior cost rejection on file for this operation. Call without acknowledgeCost first to surface the cost to the user.`
                    : `User has not replied since the cost rejection. Wait for their next message before retrying with acknowledgeCost: true.`;
                throw new ApiError(
                  400,
                  ApiCode.BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID,
                  message,
                  {
                    recommendation:
                      ApiCodeDefaultRecommendation[
                        ApiCode.BULK_DISPATCH_COST_ACKNOWLEDGEMENT_INVALID
                      ],
                    details: { reason: ack.reason },
                  }
                );
              }
            }
          } else {
            // Step 4 — EXPLAIN the assembled SQL (sql-kind only).
            try {
              await BulkTransformService.explainExpression(
                parsed.sourceConnectorEntityId,
                organizationId,
                parsed.expression.value
              );
            } catch (err) {
              throw new ApiError(
                400,
                ApiCode.BULK_JOB_EXPRESSION_INVALID,
                "The SQL expression failed validation against the source.",
                {
                  recommendation:
                    ApiCodeDefaultRecommendation[
                      ApiCode.BULK_JOB_EXPRESSION_INVALID
                    ],
                  details: {
                    pgError: err instanceof Error ? err.message : String(err),
                  },
                }
              );
            }
          }

          // Step 5 — max-records guard.
          // #671: count what the job will actually process, filter included.
          const expectedRecords = await BulkTransformService.countSourceRows(
            parsed.sourceConnectorEntityId,
            organizationId,
            parsed.sourceFilter?.whereSqlFragment
          );

          // #1428: nothing to transform starts no job: no lock, no progress
          // block, and (the charge is the job's) no charge. Every validation
          // above has run, so an invalid call is still refused for its reason.
          if (expectedRecords === 0) {
            return {
              expectedRecords: 0,
              message: parsed.sourceFilter
                ? "No records in the source match the filter, so there's nothing to transform. No job was started."
                : "The source has no records, so there's nothing to transform. No job was started.",
            };
          }

          // Phase 4 ETA: when toolMetadata.estimatedMsPerCall is set,
          // override the generic 5ms/record estimate with the actual
          // tool-declared cost.
          if (
            toolMetadata?.estimatedMsPerCall &&
            toolMetadata.maxConcurrency > 0
          ) {
            estimatedSecondsOverride = Math.max(
              5,
              Math.ceil(
                (expectedRecords * toolMetadata.estimatedMsPerCall) /
                  (toolMetadata.maxConcurrency * 1000)
              )
            );
          }
          if (expectedRecords > MAX_BULK_RECORDS) {
            throw new ApiError(
              400,
              ApiCode.BULK_JOB_MAX_RECORDS_EXCEEDED,
              `Source has ${expectedRecords} records; max allowed is ${MAX_BULK_RECORDS}.`,
              {
                recommendation:
                  ApiCodeDefaultRecommendation[
                    ApiCode.BULK_JOB_MAX_RECORDS_EXCEEDED
                  ],
              }
            );
          }

          // Step 6 — enqueue. Metadata threads through to the
          // processor (organizationId + portalId so the worker hook
          // in slice 3 can notify the right portal on terminal).
          const batchSize = parsed.batchSize ?? 1_000;
          const job = await JobLockService.enqueueExclusive(userId, {
            organizationId,
            type: "bulk_transform",
            metadata: {
              sourceConnectorEntityId: parsed.sourceConnectorEntityId,
              targetConnectorEntityIds,
              expression: parsed.expression,
              ...(parsed.keyField !== undefined && {
                keyField: parsed.keyField,
              }),
              ...(matchBy !== undefined && { matchBy }),
              batchSize,
              acknowledgeCost: parsed.acknowledgeCost,
              sourceFilter: parsed.sourceFilter,
              organizationId,
              portalId,
              userId,
              // The worker reads this back via `bullJob.data.stationId`
              // and threads it into `lookupBulkDispatchable` so the
              // org-toolpack scan (#85 Phase 4 webhook bulkDispatch
              // wiring) can resolve the same tool the pre-flight just
              // resolved. Without it the worker uses "" and the lookup
              // fails — pre-flight passes but the worker fails the job.
              stationId,
            },
          });

          // Rough ETA — tool-kind paths use the tool's
          // estimatedMsPerCall when set; sql-kind falls back to the
          // generic 5ms/record heuristic. Either way, this is a hint
          // for the user before the job starts.
          const estimatedSeconds =
            estimatedSecondsOverride ??
            Math.max(5, Math.ceil((expectedRecords * 5) / 1000));

          logger.info(
            {
              jobId: job.id,
              portalId,
              expectedRecords,
              batchSize,
            },
            "transform_entity_records enqueued"
          );

          // #1441: say, per target, how its records are found and whether
          // the job can add any, so the model's account of the job comes
          // from this result rather than its reading of the description.
          const labels = await BulkTransformService.targetLabels(
            organizationId,
            targetConnectorEntityIds
          );
          const targets = targetPlans({
            targetConnectorEntityIds,
            sourceConnectorEntityId: parsed.sourceConnectorEntityId,
            matchBy,
            labels,
          });

          // #1459: a job queued behind the organization's running bulk
          // job says so, so the agent doesn't say it started.
          const queued = await queuedOrFalse(
            () =>
              JobEventsService.atOrgCap(
                organizationId,
                "bulk_transform",
                job.id
              ),
            { jobId: job.id, tool: "transform_entity_records" }
          );

          return {
            jobId: job.id,
            expectedRecords,
            estimatedSeconds,
            queued,
            message: withQueuedNote(
              [
                wholeSource
                  ? `Computing over ${expectedRecords} records, then writing them.`
                  : `Importing ${expectedRecords} records. ETA ${estimatedSeconds}s.`,
                ...targets.map((t) => t.summary),
              ].join(" "),
              queued
            ),
            targets,
            blockKind: "bulk-job-progress",
            blockContent: {
              jobId: job.id,
              expectedRecords,
              viewKind: "histogram",
              ...(wholeSource ? { wholeSource: true } : {}),
            },
          };
        } catch (err) {
          // Surface as a structured envelope so the agent reads the
          // recommendation rather than a stringified throw.
          return toEnvelope(err);
        }
      },
    });
  }
}
