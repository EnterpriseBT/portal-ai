import { z } from "zod";

/**
 * Query-handle response envelope for the reads track (issue #85).
 *
 * Returned by `sql_query` / `visualize` / `visualize_tree` when the
 * result row count exceeds `INLINE_ROWS_THRESHOLD`. The agent sees row
 * count + schema + a small peek; the actual rows flow from the API to
 * the web client via the handle's SSE / snapshot endpoints, never
 * through the agent's context window.
 *
 * `samplePeek` is intentionally capped at 10 rows — enough for the
 * agent to summarize the shape, not enough for it to think it has
 * the data.
 */
/**
 * The bare envelope field object, exported separately so other contracts
 * can compose it via `.extend()` (#268 — `D3HandleContentSchema` rides
 * these fields on a `d3` block's content). `.superRefine()` below makes
 * `QueryHandleEnvelopeSchema` a `ZodEffects`, which cannot be extended —
 * hence the split. Behavior of the refined schema is unchanged.
 */
/**
 * #1349: a number column of an inline SQL result — its unit label and scale
 * when projected straight from an entity's number column, null for a
 * computed one. Keyed by result column; only number columns appear.
 */
export const ResultNumberColumnSchema = z.object({
  unit: z.string().nullable(),
  scale: z.number().int().nullable(),
  /** Set only when the unit is or includes a currency. */
  currency: z.string().optional(),
});
export type ResultNumberColumn = z.infer<typeof ResultNumberColumnSchema>;
export const ResultNumberColumnsSchema = z.record(
  z.string(),
  ResultNumberColumnSchema
);
export type ResultNumberColumns = z.infer<typeof ResultNumberColumnsSchema>;

export const QueryHandleEnvelopeFieldsSchema = z.object({
  queryHandle: z.string(),
  /** Number of rows the handle represents. **Exact when `truncated` is
   *  false; a LOWER BOUND when `truncated` is true** — staging stops at
   *  `HANDLE_ROW_CAP` and the producer counts via a `cap+1` probe rather
   *  than a full `COUNT(*)`, so the true total is `≥ rowCount`. Consumers
   *  must read `rowCount` together with `truncated` and present it as
   *  "N+" / "≥N" when truncated (#147). The #129 cursor still folds the
   *  true full set regardless. */
  rowCount: z.number().int().nonnegative(),
  /** The true number of rows the query matched — the value to DISPLAY (#340).
   *  EXACT when `matchedCountExact`; otherwise a lower bound equal to
   *  `rowCount` (the `COUNT(*)` was skipped or timed out). **Absent** on
   *  pre-#340 handles → consumers fall back to `rowCount`. Distinct from
   *  `rowCount`, which stays the `cap+1` staging probe. */
  matchedCount: z.number().int().nonnegative().optional(),
  /** Whether `matchedCount` is an exact `COUNT(*)` (true) or the `rowCount`
   *  lower bound (false). Absent ⇒ unknown (treat as not-exact). */
  matchedCountExact: z.boolean().optional(),
  schema: z.array(
    z.object({
      name: z.string(),
      type: z.string(),
      /** #1349: the unit label ("USD", "sq ft", "USD / sq ft") of a column
       *  projected straight from an entity's number column; null for a
       *  computed column (an aggregate or expression has no unit). */
      unit: z.string().nullable().optional(),
      /** #1349: that source column's decimal places; null when none. */
      scale: z.number().int().nullable().optional(),
      /** #1349: the unit's currency, set only when it has one. */
      currency: z.string().optional(),
    })
  ),
  /** True when the staged result hit `HANDLE_ROW_CAP` — `rowCount` is then
   *  a lower bound, not the exact total (see `rowCount`). */
  truncated: z.boolean(),
  samplePeek: z.array(z.record(z.string(), z.unknown())).max(10),
  /** The query that produced this handle, retained so the cursor tier can
   *  re-execute it past the ≤HANDLE_ROW_CAP snapshot (#129 mechanism A).
   *  Whether a handle streams is decided at read time — `streamHandle`
   *  branches on `rowCount > HANDLE_ROW_CAP` and the streaming tool declares
   *  its order column (decision B) — so the envelope carries no precomputed
   *  sort key / cursor flag. **Null** when the rows were supplied externally
   *  rather than by a query (`produceFromRows`, #124): there is no query to
   *  re-execute, so such a handle is always fully staged (≤ cap, snapshot
   *  only — never the cursor tier). */
  sql: z.string().nullable(),
});

/** A staged result is never sampled (#1267): over `HANDLE_ROW_CAP` it is
 *  `truncated`, with its true total in `matchedCount`. */
export const QueryHandleEnvelopeSchema = QueryHandleEnvelopeFieldsSchema;

export type QueryHandleEnvelope = z.infer<typeof QueryHandleEnvelopeSchema>;

/** The most rows one page of a handle may ask for. */
export const QUERY_HANDLE_PAGE_MAX_LIMIT = 5_000;

/** The longest search a handle read accepts (#1305). */
export const QUERY_HANDLE_SEARCH_MAX_LENGTH = 200;

/**
 * `GET /api/portal-sql/handle/:handleId` query (#1267). A page is addressed
 * by `offset` within the saved copy, or by the `cursor` a previous page
 * returned for rows past it; never both.
 *
 * #1305: `search` and `sortBy`/`sortDir` search and sort the whole result
 * on the server; pages then address that searched or sorted result.
 */
export const QueryHandleSnapshotQuerySchema = z
  .object({
    offset: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(QUERY_HANDLE_PAGE_MAX_LIMIT)
      .default(1_000),
    cursor: z.string().min(1).max(4_096).optional(),
    /** Case-insensitive text every row must contain in some column. Trimmed;
     *  empty means no search. */
    search: z
      .string()
      .trim()
      .max(QUERY_HANDLE_SEARCH_MAX_LENGTH)
      .optional()
      .transform((s) => (s ? s : undefined)),
    /** A column of the result to sort the whole result by. */
    sortBy: z.string().min(1).max(128).optional(),
    /** The sort's direction; ascending when only `sortBy` is given. */
    sortDir: z.enum(["asc", "desc"]).optional(),
  })
  .refine((q) => !(q.offset !== undefined && q.cursor !== undefined), {
    message: "Pass offset or cursor, not both",
    path: ["cursor"],
  })
  .refine((q) => q.sortDir === undefined || q.sortBy !== undefined, {
    message: "sortDir needs sortBy",
    path: ["sortDir"],
  });
export type QueryHandleSnapshotQuery = z.infer<
  typeof QueryHandleSnapshotQuerySchema
>;

/** One page of a handle (#1267). */
export const QueryHandleSnapshotResponseSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())),
  /** Rows in the saved copy. */
  total: z.number().int().nonnegative(),
  /** The 0-based position of the page's first row in the whole result. */
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  /** The page's rows as 1-based positions; null when the page is empty. */
  range: z
    .object({
      from: z.number().int().positive(),
      to: z.number().int().positive(),
    })
    .nullable(),
  /** The result has more rows than the saved copy. */
  truncated: z.boolean(),
  matchedCount: z.number().int().nonnegative().optional(),
  matchedCountExact: z.boolean().optional(),
  /** Rows past the saved copy can be paged, by `nextCursor`. */
  continuable: z.boolean(),
  /** Opaque: pass it as `cursor` for the page after this one, when that page
   *  lies past the saved copy. Null when there's no such page. */
  nextCursor: z.string().nullable(),
  /** #1305: `"saved"` when the search or sort covered only the saved copy
   *  (a result with no query to re-run). Absent: the whole result. */
  scope: z.enum(["result", "saved"]).optional(),
});
export type QueryHandleSnapshotResponse = z.infer<
  typeof QueryHandleSnapshotResponseSchema
>;

/**
 * Response shape of the widget-refresh endpoint (#270). Mirrors the server's
 * `SqlDelivery`: inline rows when the re-executed result is small, or a fresh
 * query-handle envelope when it's large (same thresholds as the original mint).
 * The web widget swaps this into its existing inline-vs-handle render branch.
 */
/**
 * `POST /api/portal-sql/widget-refresh` body: a reference to a persisted
 * widget, nothing else. Strict (#1038): a smuggled `sql` or `pipeline` is a
 * 400 naming it, never a key silently dropped; the server only ever re-runs
 * the block's own stored pipeline.
 */
export const WidgetRefreshRequestSchema = z
  .object({
    messageId: z.string().min(1),
    blockIndex: z.number().int().nonnegative(),
  })
  .strict();
export type WidgetRefreshRequest = z.infer<typeof WidgetRefreshRequestSchema>;

export const WidgetRefreshResponseSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("inline"),
    rows: z.array(z.record(z.string(), z.unknown())),
    /** #1349: the result's number columns, with their units. */
    numberColumns: ResultNumberColumnsSchema.optional(),
  }),
  QueryHandleEnvelopeFieldsSchema.extend({ kind: z.literal("handle") }),
  // #640: a tiled map pin draws only from its tile endpoint, so its data read
  // checks access and answers this without running the query.
  z.object({ kind: z.literal("tiles") }),
]);
export type WidgetRefreshResponse = z.infer<typeof WidgetRefreshResponseSchema>;
