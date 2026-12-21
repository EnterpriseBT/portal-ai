import { z } from "zod";

import { nameField, portalMessageField } from "./text-limits.contract.js";
import {
  canonicalTimeZone,
  isValidIanaTimeZone,
} from "../utils/time-zone.util.js";

import { withCapabilities } from "./capabilities.contract.js";

import { withPublishableCapabilities } from "./capabilities.contract.js";

import { PortalSchema } from "../models/portal.model.js";
import { AiModelAttributionSchema } from "../registries/ai-model-roles.js";
import {
  PinDefinerPrincipalTypeSchema,
  PortalResultSchema,
  PortalResultTypeSchema,
  type PortalResultType,
} from "../models/portal-result.model.js";
import {
  PaginatedResponsePayloadSchema,
  PaginationRequestQuerySchema,
} from "./pagination.contract.js";
import { TagListQueryFields, TaggedRowFields } from "./tag-list.contract.js";
import {
  FavoriteListQueryFields,
  FavoriteRowFields,
} from "./favorite.contract.js";

// ── List ──────────────────────────────────────────────────────────────

export const PortalListRequestQuerySchema = PaginationRequestQuerySchema.extend(
  {
    sortBy: z.enum(["created", "lastOpened"]).optional().default("created"),
    stationId: z.string().optional(),
    include: z.string().optional(),
    /**
     * #1075: only the caller's own portals, even for a caller whose grants
     * let them see others' (the launcher's "last used" station).
     */
    mine: z.literal("true").optional(),
  }
);

export type PortalListRequestQuery = z.infer<
  typeof PortalListRequestQuerySchema
>;

const PortalWithIncludesSchema = PortalSchema.extend({
  stationName: z.string().optional(),
});

export type PortalWithIncludes = z.infer<typeof PortalWithIncludesSchema>;

export const PortalListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    /** #688: each row with the caller's capabilities. */
    portals: z.array(withCapabilities(PortalWithIncludesSchema)),
  });

export type PortalListResponsePayload = z.infer<
  typeof PortalListResponsePayloadSchema
>;

// ── Get ───────────────────────────────────────────────────────────────

export const PortalMessageBlockSchema = z.object({
  type: z.string(),
  content: z.unknown(),
});

export type PortalMessageBlock = z.infer<typeof PortalMessageBlockSchema>;

export const PortalMessageResponseSchema = z.object({
  id: z.string(),
  portalId: z.string(),
  organizationId: z.string(),
  role: z.enum(["user", "assistant"]),
  blocks: z.array(PortalMessageBlockSchema),
  created: z.number(),
  /** #1180: the model that wrote an assistant turn and the account it ran
   *  on, as stored (#1179). Absent or null before attribution. */
  model: AiModelAttributionSchema.nullable().optional(),
});

export type PortalMessageResponse = z.infer<typeof PortalMessageResponseSchema>;

// ── Get ───────────────────────────────────────────────────────────────

export const PortalGetRequestQuerySchema = z.object({
  include: z.string().optional(),
});

export type PortalGetRequestQuery = z.infer<typeof PortalGetRequestQuerySchema>;

/**
 * Lightweight pin-status entry returned when `include=pinnedResults`.
 * Maps a specific message block to its portal-result ID so the UI can
 * show filled pin icons and trigger unpins without a separate query.
 */
export const PinnedBlockEntrySchema = z.object({
  messageId: z.string(),
  blockIndex: z.number().int().min(0),
  portalResultId: z.string(),
});

export type PinnedBlockEntry = z.infer<typeof PinnedBlockEntrySchema>;

export const PortalGetResponsePayloadSchema = z.object({
  portal: withCapabilities(PortalSchema),
  messages: z.array(PortalMessageResponseSchema),
  pinnedBlocks: z.array(PinnedBlockEntrySchema).optional(),
});

export type PortalGetResponsePayload = z.infer<
  typeof PortalGetResponsePayloadSchema
>;

// ── Create ────────────────────────────────────────────────────────────

/**
 * #1407: the sender's browser zone, stored on the message it sends. The
 * agent answers "what time is it" and writes times the sender gives in it;
 * periods and "today" stay the organization's. Absent, the turn uses the
 * organization's zone.
 */
const turnTimeZoneField = () =>
  z
    .string()
    .refine(isValidIanaTimeZone, { message: "Unknown time zone" })
    .overwrite((tz) => canonicalTimeZone(tz) ?? tz)
    .describe(
      "The sender's IANA time zone (their browser's), such as Asia/Tokyo. The agent states their times in it; periods stay the organization's."
    )
    .optional();

// #745: an unknown key is a 400 naming it, not silently dropped.
// #1079: `initialMessage` starts the portal with its first message; without
// it, a create is exactly what it was.
export const CreatePortalBodySchema = z
  .object({
    stationId: z.string().min(1),
    initialMessage: portalMessageField("Initial message").optional(),
    timeZone: turnTimeZoneField(),
  })
  .strict();

export type CreatePortalBody = z.infer<typeof CreatePortalBodySchema>;

/** The dashboard start box's form (#1079): a create with both fields
 *  required, in the box's own words. */
export const StartPortalBodySchema = z
  .object({
    stationId: z.string().min(1, "Pick a station"),
    initialMessage: portalMessageField("Question"),
    timeZone: turnTimeZoneField(),
  })
  .strict();

export type StartPortalBody = z.infer<typeof StartPortalBodySchema>;

/** What became of a create's first message (#1079). `refused` means the
 *  agent-turn ceiling declined it: the portal exists without the message, so
 *  the caller can offer it again once the window passes. */
export const InitialMessageOutcomeSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({
    status: z.literal("refused"),
    code: z.literal("AGENT_TURN_LIMITED"),
    message: z.string(),
    retryAfterSeconds: z.number().int().nonnegative(),
  }),
]);

export type InitialMessageOutcome = z.infer<typeof InitialMessageOutcomeSchema>;

export const PortalCreateResponsePayloadSchema = z.object({
  portal: PortalSchema,
  /** Present only when the body carried `initialMessage`. */
  initialMessage: InitialMessageOutcomeSchema.optional(),
});

export type PortalCreateResponsePayload = z.infer<
  typeof PortalCreateResponsePayloadSchema
>;

// ── Send Message ──────────────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const SendMessageBodySchema = z
  .object({
    // #1079: the same limit as a create's first message.
    message: portalMessageField("Message"),
    timeZone: turnTimeZoneField(),
  })
  .strict();

export type SendMessageBody = z.infer<typeof SendMessageBodySchema>;

// ── Update Portal ─────────────────────────────────────────────────────

/** #745: PATCH /api/portals/:id renames a portal or records an open. A
 *  wrongly typed or unknown key is a 400 naming it, not a silent no-op. */
export const UpdatePortalBodySchema = z
  .object({
    name: nameField().optional(),
    lastOpened: z.number().int().nonnegative().optional(),
  })
  .strict()
  .refine((d) => d.name !== undefined || d.lastOpened !== undefined, {
    message: "At least one field must be provided",
  });

export type UpdatePortalBody = z.infer<typeof UpdatePortalBodySchema>;

// ── Rename Pin ────────────────────────────────────────────────────────

/** #745: PATCH /api/portal-results/:id renames a pin. */
export const UpdatePortalResultBodySchema = z
  .object({ name: nameField() })
  .strict();

export type UpdatePortalResultBody = z.infer<
  typeof UpdatePortalResultBodySchema
>;

// ── Portal Result List ────────────────────────────────────────────────

/**
 * #640: who a pin's data executes as, named for its readers. `viewerIsDefiner`
 * lets the UI skip "Data as <name> sees it" on the definer's own pins.
 * #1248: `mode` says whose access it is: a person (`user`), a group, or each
 * reader's own (`viewer`, which names no `definer`).
 */
export const PinDefinerFieldsSchema = z.object({
  mode: PinDefinerPrincipalTypeSchema,
  /** `deleted`: the group was deleted, so it has no name to show. */
  definer: z
    .object({
      id: z.string(),
      displayName: z.string(),
      deleted: z.boolean().optional(),
    })
    .optional(),
  viewerIsDefiner: z.boolean(),
});
export type PinDefinerFields = z.infer<typeof PinDefinerFieldsSchema>;

/**
 * #1248: `PUT /api/portal-results/:id/definer` and its preview. Whose access
 * the pin runs with: the caller (a person), a group the caller belongs to,
 * or each viewer's own.
 */
export const PinDefinerChangeBodySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("user") }).strict(),
  z.object({ type: z.literal("group"), groupId: z.string().min(1) }).strict(),
  z.object({ type: z.literal("viewer") }).strict(),
]);
export type PinDefinerChangeBody = z.infer<typeof PinDefinerChangeBodySchema>;

/**
 * #1248: one side of a definer preview. A sample of the rows the pin shows
 * with that access, `map` for a map (its tiles are planned, not drawn), or
 * `unavailable` with the refusal's code when that access can't reach it.
 */
export const PinDefinerPreviewSideSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("rows"),
    rows: z.array(z.record(z.string(), z.unknown())),
    /** More rows exist than the sample holds. */
    truncated: z.boolean(),
  }),
  z.object({ kind: z.literal("map") }),
  z.object({ kind: z.literal("unavailable"), code: z.string() }),
]);
export type PinDefinerPreviewSide = z.infer<typeof PinDefinerPreviewSideSchema>;

export const PinDefinerPreviewResponsePayloadSchema = z.object({
  before: PinDefinerPreviewSideSchema,
  after: PinDefinerPreviewSideSchema,
});
export type PinDefinerPreviewResponsePayload = z.infer<
  typeof PinDefinerPreviewResponsePayloadSchema
>;

/**
 * #1248: `GET /api/portal-results/:id/exposure`: what sharing the pin shows,
 * per view its access reads. `rowCount` is null when counting ran out of
 * time. A pin that runs as each viewer shows each reader only their own
 * access, so it lists no sources.
 */
export const PinExposureSourceSchema = z.object({
  key: z.string(),
  label: z.string(),
  rowCount: z.number().int().nonnegative().nullable(),
  columnCount: z.number().int().nonnegative(),
});
export type PinExposureSource = z.infer<typeof PinExposureSourceSchema>;

export const PinExposureResponsePayloadSchema = z.object({
  mode: PinDefinerPrincipalTypeSchema,
  sources: z.array(PinExposureSourceSchema),
});
export type PinExposureResponsePayload = z.infer<
  typeof PinExposureResponsePayloadSchema
>;

/**
 * #1248: a pin that runs as each viewer, as one reader sees its sources:
 * each view key its query names, the reader's readable views of that
 * source's entity that have every column the query uses (by label), their
 * choice, and the view standing in (their choice, else the first).
 */
export const PinViewerSourceStateSchema = z.object({
  key: z.string(),
  connectorEntityId: z.string(),
  /** The source's entity, by name. */
  entityLabel: z.string(),
  /**
   * #1389: a pin of a view or an entity only. Whether the reader can read
   * the whole entity, which is then their base by default: with this true,
   * an `effectiveViewId` of null means the entity itself.
   */
  entityReadable: z.boolean().optional(),
  views: z.array(z.object({ id: z.string(), label: z.string() })),
  chosenViewId: z.string().nullable(),
  effectiveViewId: z.string().nullable(),
});
export type PinViewerSourceState = z.infer<typeof PinViewerSourceStateSchema>;

export const PinViewerSourcesResponsePayloadSchema = z.object({
  sources: z.array(PinViewerSourceStateSchema),
});
export type PinViewerSourcesResponsePayload = z.infer<
  typeof PinViewerSourcesResponsePayloadSchema
>;

/** #1248: `PUT /api/portal-results/:id/viewer-sources/:key`. */
export const PinViewerSourceChoiceBodySchema = z
  .object({
    /** #1389: null chooses the whole entity, on a pin of a view or entity. */
    curatedViewId: z.string().min(1).nullable(),
  })
  .strict();
export type PinViewerSourceChoiceBody = z.infer<
  typeof PinViewerSourceChoiceBodySchema
>;

/**
 * #1389: where a pin's data comes from, as the list and detail routes give it
 * with `include=source`. A view's or entity's name is shown to every reader of
 * the pin: a name carries no record data.
 */
export const PinSourceKindSchema = z.enum([
  "station",
  "curated_view",
  "connector_entity",
]);
export type PinSourceKind = z.infer<typeof PinSourceKindSchema>;

/** A pin as the list returns it: `portalName` is present with include=portal;
 *  `sourceKind`/`sourceName`/`sourceDeleted` with include=source (#1389). */
export const PortalResultListItemSchema = PortalResultSchema.extend({
  portalName: z.string().nullable().optional(),
  sourceKind: PinSourceKindSchema.optional(),
  sourceName: z.string().nullable().optional(),
  sourceDeleted: z.boolean().optional(),
  ...TaggedRowFields,
  ...FavoriteRowFields,
}).extend(PinDefinerFieldsSchema.shape);
export type PortalResultListItem = z.infer<typeof PortalResultListItemSchema>;

/** #688: the pin list, each row with the caller's capabilities on it. */
export const PortalResultListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    portalResults: z.array(
      withPublishableCapabilities(PortalResultListItemSchema)
    ),
  });
export type PortalResultListResponsePayload = z.infer<
  typeof PortalResultListResponsePayloadSchema
>;

/** #688: one pin with the caller's capabilities on it (replaces the #621
 *  canShare/canWrite/canDelete flags). */
export const PortalResultGetResponsePayloadSchema = z.object({
  portalResult: withPublishableCapabilities(
    PortalResultSchema.extend(PinDefinerFieldsSchema.shape)
      .extend(FavoriteRowFields)
      .extend({
        /**
         * #1127: whether the caller can open the pin's source portal. A pin
         * can be shared with someone who can't read that portal (its
         * creator's, by default), so the page offers "Open Source Portal"
         * only when this is true.
         */
        portalReadable: z.boolean().optional(),
        /** #1389: what the pin was made from, named to every reader. */
        sourceKind: PinSourceKindSchema.optional(),
        sourceName: z.string().nullable().optional(),
        sourceDeleted: z.boolean().optional(),
        /** #1389: the caller can open the source (read on the view or
         *  entity), so its name links to it. */
        sourceReadable: z.boolean().optional(),
      })
  ),
});
export type PortalResultGetResponsePayload = z.infer<
  typeof PortalResultGetResponsePayloadSchema
>;

/** #1248: `PUT /:id/definer` answers the pin as `GET /:id` does. */
export const PinDefinerChangeResponsePayloadSchema =
  PortalResultGetResponsePayloadSchema;
export type PinDefinerChangeResponsePayload = PortalResultGetResponsePayload;

export const PortalResultListRequestQuerySchema =
  PortalListRequestQuerySchema.extend({
    sortBy: z.enum(["created"]).optional().default("created"),
    portalId: z.string().optional(),
    ...TagListQueryFields,
    ...FavoriteListQueryFields,
  });

export type PortalResultListRequestQuery = z.infer<
  typeof PortalResultListRequestQuerySchema
>;

// Defined inline rather than as a named const because the schema is only
// referenced via z.infer; ESLint flags a named const-as-type as unused
// since no value-position consumer reads it.
export type PortalResultWithIncludes = z.infer<
  ReturnType<
    typeof PortalResultSchema.extend<{
      portalName: z.ZodOptional<z.ZodNullable<z.ZodString>>;
    }>
  >
>;

// ── Pin Result ────────────────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const PinResultBodySchema = z
  .object({
    portalId: z.string().min(1),
    messageId: z.string().min(1).optional(),
    blockIndex: z.number().int().min(0),
    name: nameField(),
  })
  .strict();

export type PinResultBody = z.infer<typeof PinResultBodySchema>;

/**
 * #1389: `POST /api/portal-results/sources` — pin a saved view or an entity
 * directly, without a portal. Exactly one id; the name defaults to the
 * source's own.
 */
export const PinSourceBodySchema = z.union([
  z
    .object({ curatedViewId: z.string().min(1), name: nameField().optional() })
    .strict(),
  z
    .object({
      connectorEntityId: z.string().min(1),
      name: nameField().optional(),
    })
    .strict(),
]);
export type PinSourceBody = z.infer<typeof PinSourceBodySchema>;

// ── Content Block Types ───────────────────────────────────────────────

/**
 * Typed content block discriminants that can appear in `blocks`.
 *
 * - `text`       — markdown narrative
 * - `data-table` — row-set result from sql_query, detect_outliers, cluster
 * - `tool-call`  — CoreMessage tool-call part (persisted for multi-turn)
 * - `tool-result`— CoreMessage tool-result part (persisted for multi-turn)
 * - `d3`         — sandboxed D3 render program (#268; content contract in
 *                  `d3-widget.contract.ts`)
 */
export const PortalBlockTypeSchema = z.enum([
  "text",
  "data-table",
  "mutation-result",
  "tool-call",
  "tool-result",
  "d3",
  "help", // platform_help's verbatim entries (#1049); not pinnable
  "invitation", // member_invite / invitation_show (#847); not pinnable, no link
]);

export type PortalBlockType = z.infer<typeof PortalBlockTypeSchema>;

/**
 * Block types that can be pinned as portal results.
 * Derived from `PortalResultTypeSchema` so that the model enum is the
 * single source of truth for both frontend and backend.
 */
export const PINNABLE_BLOCK_TYPES: ReadonlySet<PortalResultType> = new Set(
  PortalResultTypeSchema.options
);

export const DataTableContentBlockSchema = z.object({
  type: z.literal("data-table"),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), z.unknown())),
});

export type DataTableContentBlock = z.infer<typeof DataTableContentBlockSchema>;

/**
 * #1156: the most items, no-change items or refused items one block stores.
 * `count` stays the true total, so the card can say "and N more".
 */
export const MUTATION_ITEM_CAP = 50;

/**
 * What an item or target refers to. `type` is open: the web links the types
 * it has a page for (curated view, station, entity, connector) and renders
 * the rest as plain text, so a new page needs no change to stored blocks.
 */
export const MutationRefSchema = z.object({
  type: z.string().min(1),
  id: z.string().min(1),
});

export type MutationRef = z.infer<typeof MutationRefSchema>;

/**
 * A single mutated entity. Used for both variants below. `label` is its
 * display name (falls back to `entityId`); `ref` makes it a link (#1156).
 */
export const MutationItemSchema = z.object({
  entityId: z.string(),
  label: z.string().optional(),
  ref: MutationRefSchema.optional(),
  summary: z.record(z.string(), z.unknown()).optional(),
});

export type MutationItem = z.infer<typeof MutationItemSchema>;

export const MutationOperationSchema = z.enum([
  "created",
  "updated",
  "deleted",
  // #1156: relationships. The items are the many side; `target` is the
  // shared side ("attached 2 views to station Sales").
  "attached",
  "detached",
  "shared",
  "revoked",
  "assigned",
  "unassigned",
  // A set replaced wholesale (a group's members, a member's roles/groups):
  // the items are the resulting set.
  "set",
]);

export type MutationOperation = z.infer<typeof MutationOperationSchema>;

/** #1156: the shared other side of a relationship verb. */
export const MutationTargetSchema = z.object({
  entity: z.string(),
  label: z.string().optional(),
  ref: MutationRefSchema.optional(),
});

export type MutationTarget = z.infer<typeof MutationTargetSchema>;

/** #1156: an item the call left as it was ("already attached"). */
export const MutationUnchangedItemSchema = z.object({
  label: z.string(),
  ref: MutationRefSchema.optional(),
  reason: z.string(),
});

export type MutationUnchangedItem = z.infer<typeof MutationUnchangedItemSchema>;

/** #1156: an item the call refused, with the typed reason. */
export const MutationRefusedItemSchema = z.object({
  label: z.string(),
  ref: MutationRefSchema.optional(),
  code: z.string(),
  reason: z.string(),
});

export type MutationRefusedItem = z.infer<typeof MutationRefusedItemSchema>;

const mutationExtras = {
  target: MutationTargetSchema.optional(),
  unchanged: z
    .array(MutationUnchangedItemSchema)
    .max(MUTATION_ITEM_CAP)
    .optional(),
  refused: z.array(MutationRefusedItemSchema).max(MUTATION_ITEM_CAP).optional(),
};

/**
 * Mutation-result content block.
 *
 * A discriminated union over cardinality:
 *
 * - `item` present   → a single entity was mutated. Use `item.entityId` and
 *                      optionally `item.summary` to describe what changed.
 * - `items` present  → multiple entities were mutated. `count` matches
 *                      `items.length` (≥ 2).
 *
 * Exactly one of `item` / `items` is present, so display logic can
 * branch unambiguously. There is no free-floating top-level summary —
 * per-entity detail always lives under the item it describes.
 */
export const SingleMutationResultContentBlockSchema = z.object({
  type: z.literal("mutation-result"),
  operation: MutationOperationSchema,
  entity: z.string(),
  item: MutationItemSchema,
  ...mutationExtras,
});

export type SingleMutationResultContentBlock = z.infer<
  typeof SingleMutationResultContentBlockSchema
>;

export const BulkMutationResultContentBlockSchema = z
  .object({
    type: z.literal("mutation-result"),
    operation: MutationOperationSchema,
    entity: z.string(),
    // The true total; `items` may be capped at MUTATION_ITEM_CAP (#1156).
    count: z.number().int().min(2),
    items: z.array(MutationItemSchema).min(2).max(MUTATION_ITEM_CAP),
    ...mutationExtras,
  })
  .refine((b) => b.count >= b.items.length, {
    message: "count is the total and can't be less than the items listed",
    path: ["count"],
  });

export type BulkMutationResultContentBlock = z.infer<
  typeof BulkMutationResultContentBlockSchema
>;

export const MutationResultContentBlockSchema = z.union([
  SingleMutationResultContentBlockSchema,
  BulkMutationResultContentBlockSchema,
]);

export type MutationResultContentBlock = z.infer<
  typeof MutationResultContentBlockSchema
>;

export function isBulkMutationResult(
  block: MutationResultContentBlock
): block is BulkMutationResultContentBlock {
  return "items" in block;
}

/**
 * A stored `mutation-result` card trimmed to {@link MUTATION_ITEM_CAP} (#1156).
 * Cards saved before the cap (an `entity_record_*` call takes 100 items) hold
 * more items than the schema allows; trimming them, with `count` keeping the
 * true total, lets them render "and N more" instead of failing the parse and
 * vanishing from the transcript. Anything else is returned as is.
 */
export function capMutationResultContent(content: unknown): unknown {
  if (!content || typeof content !== "object") return content;
  const c = content as Record<string, unknown>;
  const over = (v: unknown): v is unknown[] =>
    Array.isArray(v) && v.length > MUTATION_ITEM_CAP;
  if (!over(c.items) && !over(c.unchanged) && !over(c.refused)) return content;
  const out: Record<string, unknown> = { ...c };
  if (Array.isArray(c.items)) {
    const total = typeof c.count === "number" ? c.count : c.items.length;
    out.count = Math.max(total, c.items.length);
    out.items = c.items.slice(0, MUTATION_ITEM_CAP);
  }
  for (const key of ["unchanged", "refused"] as const) {
    const list = c[key];
    if (over(list)) out[key] = list.slice(0, MUTATION_ITEM_CAP);
  }
  return out;
}

// ── SSE Event Payloads ────────────────────────────────────────────────

export const DeltaEventSchema = z.object({
  type: z.literal("delta"),
  content: z.string(),
});

export type DeltaEvent = z.infer<typeof DeltaEventSchema>;

/**
 * A tool started (#279). Emitted from the stream loop the moment the model
 * requests a tool, so the client can show which phase the turn is in during
 * the long gap before a result exists.
 *
 * Paired with `ToolCallEndEvent` by `toolCallId`. These two carry the step
 * *lifecycle*; `ToolResultEvent` remains "here is a block to render" and is
 * emitted only for results that have a display shape — which is why the
 * lifecycle needs its own pair rather than riding on the result event.
 */
export const ToolCallEventSchema = z.object({
  type: z.literal("tool_call"),
  toolCallId: z.string(),
  toolName: z.string(),
});

export type ToolCallEvent = z.infer<typeof ToolCallEventSchema>;

/**
 * A tool finished (#279) — emitted for *every* tool result, including those
 * that resolve to no display block (a stats-only turn), which is exactly the
 * case that would otherwise leave a step open forever.
 */
export const ToolCallEndEventSchema = z.object({
  type: z.literal("tool_call_end"),
  toolCallId: z.string(),
  toolName: z.string(),
});

export type ToolCallEndEvent = z.infer<typeof ToolCallEndEventSchema>;

export const ToolResultEventSchema = z.object({
  type: z.literal("tool_result"),
  toolName: z.string(),
  result: z.unknown(),
});

export type ToolResultEvent = z.infer<typeof ToolResultEventSchema>;

export const DoneEventSchema = z.object({
  type: z.literal("done"),
  portalId: z.string(),
  messageId: z.string(),
  /** #1180: the model stored with the message, so a live turn shows its
   *  label without a reload; null when the turn made no model call. */
  model: AiModelAttributionSchema.nullable(),
});

export type DoneEvent = z.infer<typeof DoneEventSchema>;

export const StreamErrorEventSchema = z.object({
  type: z.literal("stream_error"),
  message: z.string(),
});

export type StreamErrorEvent = z.infer<typeof StreamErrorEventSchema>;

/**
 * #1244: the turn was cancelled on the server and its partial answer saved
 * (`messageId`). Sent instead of `done`.
 */
export const TurnCancelledEventSchema = z.object({
  type: z.literal("turn_cancelled"),
  portalId: z.string(),
  messageId: z.string(),
  /** #1180: as on `done`: the model the turn ran on, null when it was
   *  cancelled before one ran, so the live message is labelled as the
   *  saved one is. */
  model: AiModelAttributionSchema.nullable(),
});

export type TurnCancelledEvent = z.infer<typeof TurnCancelledEventSchema>;

export const PortalSSEEventSchema = z.discriminatedUnion("type", [
  DeltaEventSchema,
  ToolCallEventSchema,
  ToolCallEndEventSchema,
  ToolResultEventSchema,
  DoneEventSchema,
  StreamErrorEventSchema,
  TurnCancelledEventSchema,
]);

export type PortalSSEEvent = z.infer<typeof PortalSSEEventSchema>;

/**
 * #1156: what a built-in write tool returns for a `mutation-result` block.
 * `resolveDisplayBlock` parses it, caps the lists and builds the block; a
 * result that doesn't parse (or changed nothing: `items` empty) builds no
 * block, and the agent's prose still reports it.
 */
export const MutationToolResultSchema = z
  .object({
    success: z.literal(true),
    operation: MutationOperationSchema,
    entity: z.string().min(1),
    items: z.array(MutationItemSchema).min(1),
    count: z.number().int().min(1).optional(),
    target: MutationTargetSchema.optional(),
    unchanged: z.array(MutationUnchangedItemSchema).optional(),
    refused: z.array(MutationRefusedItemSchema).optional(),
  })
  .passthrough();

export type MutationToolResult = z.infer<typeof MutationToolResultSchema>;

// ── Turn cancel (#1244) ───────────────────────────────────────────────

/**
 * #1244: the block a cancelled turn's saved answer ends with. It follows the
 * blocks that completed before the cancel; it isn't pinnable.
 */
export const TURN_CANCELLED_BLOCK_TYPE = "turn-cancelled" as const;

export const TurnCancelledBlockContentSchema = z.object({
  /** Epoch ms the turn stopped. */
  cancelledAt: z.number(),
  /** The user id that sent the cancel. */
  cancelledBy: z.string(),
});

export type TurnCancelledBlockContent = z.infer<
  typeof TurnCancelledBlockContentSchema
>;

/** `POST /api/portals/:id/turn/cancel` takes no fields. */
export const PortalTurnCancelBodySchema = z.object({}).strict();

export type PortalTurnCancelBody = z.infer<typeof PortalTurnCancelBodySchema>;

export const PortalTurnCancelResponsePayloadSchema = z.object({
  /** The user message whose turn is being cancelled. */
  messageId: z.string(),
});

export type PortalTurnCancelResponsePayload = z.infer<
  typeof PortalTurnCancelResponsePayloadSchema
>;
