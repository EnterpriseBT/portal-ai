import { z } from "zod";

import {
  PART_TYPES,
  PermissionResourceTypeSchema,
  isContainedType,
} from "./permission.model.js";
import { JobTypeEnum, LockTargetKindSchema } from "./job.model.js";

/**
 * Tool capability metadata — the single declared source from which the
 * three projections (pack/UI, station enablement, enforcement) and the
 * runtime cardinality selection are derived. See
 * `docs/TOOLPACK_TAXONOMY.spec.md`.
 *
 * Declared in code for built-in tools (the `ToolpackTool` registry,
 * `builtin-toolpacks.ts`) and in the served `/schema` for custom-webhook
 * packs (`ToolpackToolDefinitionSchema`). Custom tools are additionally
 * constrained to the pure-consumer subset — that stricter rule is enforced
 * at registration (child I), not by this base schema.
 *
 * `pure` here means the discovery sense: the tool touches no backend at
 * all — it computes only over the records/params handed to it (the 8
 * pure-math financial tools, and the streaming/bounded escape-hatch
 * compute tools whose rows the runtime resolves and feeds in). A tool that
 * pushes its reduction to the engine (`engine-pushdown`) is therefore NOT
 * pure — pushdown is a read.
 */

// ── Cardinality contract ────────────────────────────────────────────

export const ConsumptionModeSchema = z.enum([
  "none", // takes no record input (pure-math / external)
  "engine-pushdown", // computation expressed to the engine; exact at any N (a read)
  "streaming", // maintains state over a batch stream; exact/bounded-error at any N
  "bounded", // needs the whole set in memory; honestly capped
]);
export type ConsumptionMode = z.infer<typeof ConsumptionModeSchema>;

export const OnOverflowSchema = z.enum([
  "stream", // escalate to a streaming variant if one exists
  "sample", // reservoir-sample down to maxRows (flagged in the result)
  "decompose", // map-assign + sample-reduce
  "error", // COMPUTE_INPUT_TOO_LARGE
]);
export type OnOverflow = z.infer<typeof OnOverflowSchema>;

/**
 * How a tool can take its dataset — a ceiling, not a mandate
 * (`bounded ⊂ streaming ≈ engine-pushdown`). A `streaming`/`engine-pushdown`
 * tool still runs inline at small N with zero overhead; the heavier
 * machinery engages only when N demands it. `bounded` declares what happens
 * past `maxRows` via `onOverflow`, always surfaced — never silent.
 */
export const ConsumptionSchema = z
  .object({
    mode: ConsumptionModeSchema,
    maxRows: z.number().int().positive().optional(),
    onOverflow: OnOverflowSchema.optional(),
  })
  .refine(
    (c) =>
      (c.mode === "bounded") === (c.maxRows != null && c.onOverflow != null),
    {
      message:
        "consumption mode 'bounded' requires maxRows + onOverflow; other modes must omit them",
    }
  );
export type Consumption = z.infer<typeof ConsumptionSchema>;

// ── Result + shape + cost ───────────────────────────────────────────

/** The render category of the tool's result (discovery D6) — a passive
 *  label, NOT a render trigger. It answers "render as what?" *if* a result
 *  is surfaced for display; it does not mean every call renders. Most
 *  results in a chain are intermediate (e.g. a handle threaded into the
 *  next call) and never reach `resolveDisplayBlock`. When a result IS
 *  surfaced, the web renderer registry (D7) dispatches on this value; the
 *  portal/agent layer stays agnostic to it. */
export const ResultKindSchema = z.enum([
  "data-table",
  "scalar",
  "d3", // sandboxed D3 render program (#268)
  "geo", // GIS map (#84, child H)
  "mutation-result",
  "progress",
  "help", // verbatim help entries, built-in platform_help only (#1049)
  "invitation", // an invitation without its link, built-in member tools only (#847)
]);
export type ResultKind = z.infer<typeof ResultKindSchema>;

export const ComputeShapeSchema = z.enum([
  "scan",
  "reduce",
  "map",
  "mutate",
  "visualize",
  "pure",
]);
export type ComputeShape = z.infer<typeof ComputeShapeSchema>;

/** Reuses the existing cost-acknowledgement vocabulary
 *  (`BulkDispatchMetadata.costHint`): "free" → no gate, "metered" →
 *  surface cost/ETA, "expensive" → route requires `acknowledgeCost`. */
export const CostHintSchema = z.enum(["free", "metered", "expensive"]);
export type CostHint = z.infer<typeof CostHintSchema>;

// ── Production (output cardinality, #161) ───────────────────────────

/** What happens to a `rows` output once it exceeds the inline threshold —
 *  the output mirror of `consumption.onOverflow`. */
export const OnLargeSchema = z.enum([
  "handle", // stage a query handle (the scaling default for data/charts)
  "sample", // reservoir-sample to the threshold, flagged in the result
  "error", // throw COMPUTE_OUTPUT_TOO_LARGE
]);
export type OnLarge = z.infer<typeof OnLargeSchema>;

/**
 * Output cardinality — the declared mirror of `consumption` (#161). The
 * resolver (`result-sink.ts`) honors it by observed N: a `value` is always
 * inline; a `rows` output is inline ≤ `inlineThreshold` (default
 * `INLINE_ROWS_THRESHOLD`) and otherwise follows `onLarge`. Orthogonal to
 * `resultKind` (delivery vs render): a `rows` output renders per its
 * `resultKind`; a `value` renders as prose (no display block).
 */
export const ProductionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("value") }).strict(),
  z
    .object({
      kind: z.literal("rows"),
      onLarge: OnLargeSchema,
      inlineThreshold: z.number().int().positive().optional(),
    })
    .strict(),
]);
export type Production = z.infer<typeof ProductionSchema>;

// ── Capability ──────────────────────────────────────────────────────

/**
 * #1370: the system tools: built by the platform, in no toolpack. Each is
 * either always available or a companion another tool declares.
 */
export const SystemToolSlugSchema = z.enum([
  "current_time",
  "period_lookup",
  "station_context",
  "function_lookup",
]);
export type SystemToolSlug = z.infer<typeof SystemToolSlugSchema>;

export const ToolCapabilitySchema = z
  .object({
    /** Touches no backend — computes only over handed-in records/params. */
    pure: z.boolean(),
    /** Entity kinds the tool reads, e.g. ["entity_records"]. */
    reads: z.array(z.string()),
    /** Entity kinds the tool writes. */
    writes: z.array(z.string()),
    consumption: ConsumptionSchema,
    computeShape: ComputeShapeSchema,
    costHint: CostHintSchema,
    /** Job-metadata keys whose ids this tool locks while in flight,
     *  e.g. ["recordIds","connectorInstanceId"] (drives the 409 lock). */
    locks: z.array(z.string()),
    resultKind: ResultKindSchema,
    /** Output cardinality (#161) — the mirror of `consumption`. Drives the
     *  result-sink resolver's inline-vs-handle decision. */
    production: ProductionSchema,
    /** Always attached regardless of station config (replaces
     *  `SYSTEM_TOOL_PACKS`). */
    alwaysAvailable: z.boolean(),
    /** #1370: system tools this tool needs alongside it, built whenever it
     *  is. A tool that names another tool to the agent (in its description,
     *  schema or refusals) declares it here unless that tool is always
     *  available; `tool-companions.guard.test.ts` holds that. */
    companions: z.array(SystemToolSlugSchema).optional(),
  })
  .superRefine((cap, ctx) => {
    if (
      cap.companions &&
      new Set(cap.companions).size !== cap.companions.length
    ) {
      ctx.addIssue({
        code: "custom",
        message: "companions are listed once each",
      });
    }
    // pure ⇒ no backend interaction of any kind.
    if (cap.pure) {
      if (
        cap.reads.length > 0 ||
        cap.writes.length > 0 ||
        cap.locks.length > 0 ||
        cap.consumption.mode === "engine-pushdown"
      ) {
        ctx.addIssue({
          code: "custom",
          message:
            "pure tools cannot read, write, lock, or push down to the engine",
        });
      }
    }
    // engine-pushdown is a read.
    if (cap.consumption.mode === "engine-pushdown" && cap.reads.length === 0) {
      ctx.addIssue({
        code: "custom",
        message: "engine-pushdown consumption requires a non-empty reads[]",
      });
    }
    // writes ⇒ mutating shape + a declared lock.
    if (cap.writes.length > 0) {
      if (cap.computeShape !== "map" && cap.computeShape !== "mutate") {
        ctx.addIssue({
          code: "custom",
          message: "writing tools must have computeShape 'map' or 'mutate'",
        });
      }
      if (cap.locks.length === 0) {
        ctx.addIssue({
          code: "custom",
          message: "writing tools must declare the entity ids they lock",
        });
      }
    }
    // A progress result is a bulk job that changes state: it writes entity
    // data, or it starts a control-plane job (#1304's bulk_action_start,
    // which its own service authorizes and locks, like the member tools).
    if (
      cap.resultKind === "progress" &&
      cap.writes.length === 0 &&
      cap.computeShape !== "mutate"
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "resultKind 'progress' requires a non-empty writes[] or computeShape 'mutate'",
      });
    }
    // A mutation result ⇒ the tool changes state: it writes entity data, or
    // it mutates the control plane (roles, views, tags, #1156), which keeps
    // writes:[] to stay off the per-object gate and on read-only stations.
    if (
      cap.resultKind === "mutation-result" &&
      cap.writes.length === 0 &&
      cap.computeShape !== "mutate"
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "resultKind 'mutation-result' requires a mutating tool (non-empty writes[] or computeShape 'mutate')",
      });
    }
    // production (delivery) ⟂ resultKind (render), but the two cannot
    // contradict (#161): a `scalar` render is inherently a single value, and
    // a mutation ack is a value — both must be value-delivered. Conversely a
    // `value` output can only render as scalar/mutation-result (there are no
    // rows to draw as a table/chart).
    if (cap.resultKind === "scalar" && cap.production.kind !== "value") {
      ctx.addIssue({
        code: "custom",
        message: "resultKind 'scalar' requires production.kind 'value'",
      });
    }
    if (
      cap.resultKind === "mutation-result" &&
      cap.production.kind !== "value"
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "resultKind 'mutation-result' requires production.kind 'value'",
      });
    }
    if (
      cap.production.kind === "value" &&
      cap.resultKind !== "scalar" &&
      cap.resultKind !== "mutation-result" &&
      cap.resultKind !== "progress" &&
      cap.resultKind !== "help" &&
      cap.resultKind !== "invitation"
    ) {
      ctx.addIssue({
        code: "custom",
        message:
          "production.kind 'value' can only render as resultKind 'scalar'/'mutation-result'/'progress'/'help'/'invitation'",
      });
    }
  });
export type ToolCapability = z.infer<typeof ToolCapabilitySchema>;

/**
 * Producer/transformer/consumer role — a *derived view* over the
 * capability fields (discovery D2), not a declared field. Used for docs
 * and the agent prompt.
 */
export type ToolRole = "producer" | "transformer" | "consumer" | "none";

export function deriveToolRole(cap: ToolCapability): ToolRole {
  if (cap.writes.length > 0) return "transformer"; // reads/consumes then writes
  if (cap.computeShape === "scan") return "producer"; // emits a row set / handle
  if (cap.consumption.mode !== "none") return "consumer"; // reduces/visualizes a consumed set
  return "none"; // pure-math: no record input, no output dataset
}

/**
 * Validate a custom (webhook) tool's declared capability against the
 * **pure-consumer subset** (#121 child I, discovery D7). Custom tools run
 * third-party with no backend access, so they may declare only a constrained
 * slice of the capability model. Returns a human-readable reason when the
 * capability is outside the subset, or `null` when it's allowed.
 *
 * Note that the base `ToolCapabilitySchema` refinements already reject the
 * privileged combinations (pure ⇒ no reads/writes/locks/engine-pushdown;
 * progress and mutation-result ⇒ a mutating tool). `mutation-result`
 * is no longer implied away by `writes:[]` (#1156), so the explicit refusal
 * below is what keeps it off custom tools. This adds the *custom-only* rules:
 * `pure` is mandatory, no `alwaysAvailable`, compute shape limited to
 * map/reduce/pure, no write-result render kinds, and the consumption mode
 * gated to what the runtime can actually feed today (`allowedConsumptionModes`
 * — `["none"]` until #124 ships the records-in-body / pull-on-read transport).
 */
export function customToolCapabilityError(
  cap: ToolCapability,
  opts: { allowedConsumptionModes: readonly ConsumptionMode[] }
): string | null {
  if (!cap.pure) {
    return "custom tools must be pure — they have no backend access (no reads, writes, locks, or engine pushdown)";
  }
  if (cap.alwaysAvailable) {
    return "custom tools cannot be always-available";
  }
  if (cap.companions !== undefined) {
    return "custom tools cannot declare companions";
  }
  if (
    cap.computeShape !== "map" &&
    cap.computeShape !== "reduce" &&
    cap.computeShape !== "pure"
  ) {
    return `custom tools cannot declare computeShape '${cap.computeShape}' (only map, reduce, or pure)`;
  }
  if (cap.resultKind === "mutation-result" || cap.resultKind === "progress") {
    return `custom tools cannot declare resultKind '${cap.resultKind}' (they don't write)`;
  }
  if (cap.resultKind === "help") {
    return "custom tools cannot declare resultKind 'help' (only the built-in help tool quotes help content)";
  }
  if (cap.resultKind === "invitation") {
    return "custom tools cannot declare resultKind 'invitation' (only the built-in member tools show invitations)";
  }
  if (!opts.allowedConsumptionModes.includes(cap.consumption.mode)) {
    return `custom tools cannot declare consumption mode '${cap.consumption.mode}' yet (allowed: ${opts.allowedConsumptionModes.join(", ")})`;
  }
  return null;
}

// ── Tool authorization (per-caller RBAC gate, #629) ────────────────────────

/**
 * A write tool's authorization descriptor — the per-caller RBAC gate (#629)
 * reads this to authorize each write the agent attempts. Declared per tool
 * alongside {@link ToolCapabilitySchema} (in `builtin-toolpacks.ts`). Absent =
 * the tool is not a data-plane write the gate pre-flights (read/pure tools, and
 * the `rbac_management` tools which are authorized by their own service).
 *
 * - `create` — no target yet; the new rows are caller-owned, so the gate checks
 *   `resource.write` on the type **with `createdBy` = the caller** (a member's
 *   `created_by_caller` write permits their own creates).
 * - `single` — the gate resolves the target object's `createdBy` (via
 *   `RbacObjectResolver`) from `targetIdArg` and checks that one object.
 * - `batch` — a bounded `items[]` (each ≤ 100 by tool schema) with a per-item
 *   id at `idField`; the gate checks **every** item per object (all must pass).
 * - `bulk` — an unbounded whole-entity scan; the gate checks **class-level**
 *   write (no `createdBy`), which only an *unconditional* grant (admin)
 *   satisfies — a member's conditional `created_by_caller` write does not, so a
 *   bulk scan is admin-only. One check, zero per-row work (O(1) in permission
 *   queries): a member cannot bulk-mutate an entity they don't wholly own.
 */
/**
 * #769: what a write tool changes, for the job lock. The lock gate refuses
 * the call (a typed `ENTITY_LOCKED_BY_JOB` result) while a running job holds
 * any item's target, and holds the scopes shared for the whole call.
 *
 * - `target` — each item of `itemsArg` names a target by `idField`: an entity
 *   id for `record` / `fieldMapping` (the item's own entity), an object id
 *   otherwise. `resolve: "fieldMappingEntity"` reads the entity from a field
 *   mapping id first.
 * - `enqueues` — the tool starts this scoped job through
 *   `JobLockService.enqueueExclusive`, which refuses it itself.
 */
export const ToolLockSchema = z.union([
  z.object({
    target: LockTargetKindSchema,
    itemsArg: z.string(),
    idField: z.string(),
    resolve: z.literal("fieldMappingEntity").optional(),
  }),
  z.object({
    enqueues: JobTypeEnum,
    /**
     * #811: input paths holding the connector entity ids the job will lock,
     * so the lock gate can refuse before the cost gate admits the call.
     * Dotted keys; a `[]` suffix fans out over an array
     * (`expression.writes[].targetConnectorEntityId`).
     */
    entityIdArgs: z.array(z.string()).min(1),
  }),
]);
export type ToolLock = z.infer<typeof ToolLockSchema>;

export const ToolAuthorizationSchema = z
  .object({
    verb: z.enum(["write", "delete"]),
    resourceType: PermissionResourceTypeSchema,
    /**
     * - `create` — a new object the caller will own (owned create rule); a
     *   contained type also names its containers in `containerPaths`.
     * - `single` / `batch` — existing objects, checked per object; a delete
     *   on a contained type also needs write on each stored container.
     * - `parts` (#829) — records or field mappings, which have no permission
     *   of their own: the tool needs write on each owning entity, named by
     *   `objectPaths` (creates, bulk tools) or resolved from the stored part
     *   rows `partType` ids name (updates, deletes).
     */
    mode: z.enum(["create", "single", "batch", "parts"]),
    /** `single` (or `parts` by part id): the input key holding the target id. */
    targetIdArg: z.string().optional(),
    /** `batch` (or `parts` by part id): the input key holding the items array. */
    itemsArg: z.string().optional(),
    /** `batch` (or `parts` by part id): the id key within each item. */
    idField: z.string().optional(),
    /** #829, `create` on a contained type: input paths naming the container
     *  ids; the caller needs write on each. Dotted keys; `[]` fans out. */
    containerPaths: z.array(z.string()).min(1).optional(),
    /** #829, `parts`: input paths naming the owning entity ids. */
    objectPaths: z.array(z.string()).min(1).optional(),
    /** #829, `parts`: the part type the target ids name; its owner comes
     *  from the stored row, never from input. */
    partType: z.enum(PART_TYPES).optional(),
    /** #829, `parts` on field mappings by id: the delete also clears each
     *  mapping's counterpart on another entity, so that entity needs write
     *  too. */
    counterparts: z.literal(true).optional(),
    /** #829, `parts`: input paths naming entities the tool only reads (each
     *  must be readable). */
    readPaths: z.array(z.string()).min(1).optional(),
    /** #832, `parts`: other objects the tool's input references (a field
     *  mapping's column definition); each must be readable. */
    references: z
      .array(
        z.object({
          resourceType: PermissionResourceTypeSchema,
          paths: z.array(z.string()).min(1),
        })
      )
      .min(1)
      .optional(),
    /** #769: what the job lock checks for this tool. */
    lock: ToolLockSchema,
  })
  .refine(
    (a) => {
      const single = a.targetIdArg != null;
      const batch = a.itemsArg != null && a.idField != null;
      const partial = (a.itemsArg != null) !== (a.idField != null);
      if (partial) return false;
      switch (a.mode) {
        case "single":
          return single && !batch;
        case "batch":
          return batch && !single;
        case "create":
          return !single && !batch;
        case "parts":
          return a.objectPaths != null
            ? !single && !batch && a.partType == null
            : a.partType != null && single !== batch;
      }
    },
    {
      message:
        "single needs targetIdArg; batch needs itemsArg + idField; parts needs objectPaths, or partType with one of those",
    }
  )
  .refine(
    (a) =>
      a.mode !== "parts" || (a.resourceType === "entity" && a.verb === "write"),
    { message: "parts authorizes write on the owning entity" }
  )
  .refine(
    (a) =>
      (a.containerPaths != null) ===
      (a.mode === "create" && isContainedType(a.resourceType)),
    {
      message:
        "containerPaths is required on a contained type's create and allowed nowhere else",
    }
  )
  .refine(
    (a) =>
      a.mode === "parts" ||
      (a.objectPaths == null &&
        a.partType == null &&
        a.readPaths == null &&
        a.references == null),
    {
      message:
        "objectPaths, partType, readPaths and references are allowed only on parts",
    }
  )
  .refine((a) => a.counterparts == null || a.partType === "field_mapping", {
    message: "counterparts applies only to field mappings by id",
  });
export type ToolAuthorization = z.infer<typeof ToolAuthorizationSchema>;
