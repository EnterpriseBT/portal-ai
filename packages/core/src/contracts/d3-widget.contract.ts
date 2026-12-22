import { z } from "zod";
import { AiModelAttributionSchema } from "../registries/ai-model-roles.js";

import {
  QueryHandleEnvelopeFieldsSchema,
  ResultNumberColumnsSchema,
} from "./portal-sql.contract.js";

/**
 * Content contract for the `d3` block type (#268, epic #267): an
 * agent-authored D3 render program plus its data binding.
 *
 * The program is **function-body source** with the documented signature —
 * it is executed only inside the sandboxed iframe runtime
 * (`apps/web/src/modules/D3Widget/`) as `new Function("api", program)`,
 * where `api = { d3, container, data, params, theme, width, height }`.
 * It is never evaluated in the app context.
 */

/** Free-form parameters the program receives as `api.params`. */
export const D3ProgramParamsSchema = z.record(z.string(), z.unknown());
export type D3ProgramParams = z.infer<typeof D3ProgramParamsSchema>;

/**
 * The durable, re-executable data pipeline behind a visualization (#270,
 * widened in #349). Present on every block minted from a SQL-backed result —
 * `d3`, `geo`, and (from #349) `data-table` alike — so a widget can re-run its
 * SQL for live data long after the ephemeral Redis handle expires. Named for
 * the concept, not the block type: it also governs pinned tables
 * (`pinned-result.contract.ts`) and map tiles (`portal-map-tile.service.ts`).
 *
 * Optional wherever it appears so pre-#270/#349 blocks and mid-stream
 * (unpersisted) blocks still parse and render (fail-safe); refresh treats its
 * absence as `VIZ_WIDGET_NOT_REFRESHABLE`.
 */
export const VizPipelineSchema = z.object({
  /** The originating SELECT — the authoritative durable copy (the handle
   *  envelope's own nullable `sql` serves the cursor tier separately). */
  sql: z.string().min(1),
  stationId: z.string().min(1),
  organizationId: z.string().min(1),
  /** Forward-looking (#270 Q4): mirrors the api `TransformDescriptor` for
   *  aggregate-backed widgets. `visualize_d3` never sets it today. Opaque at
   *  the core layer. */
  transform: z.record(z.string(), z.unknown()).optional(),
  /**
   * #1248: the views the SQL names, as the definer's session resolved them
   * when the pin was recorded. Viewer mode serves each reader's own readable
   * view on the same entity under `key`. Absent on pins recorded before
   * #1248, which record them when they switch to viewer mode.
   */
  sources: z
    .array(
      z.object({
        key: z.string().min(1),
        viewId: z.string().min(1),
        connectorEntityId: z.string().min(1),
      })
    )
    .optional(),
});
export type VizPipeline = z.infer<typeof VizPipelineSchema>;

export const D3BaseContentSchema = z.object({
  /** Function-body source (see module doc above). Never empty. */
  program: z.string().min(1),
  title: z.string().optional(),
  /** Agent-written text alternative (#796), written before its query ran.
   *  Still accepted so those blocks and pins parse, and never read: since
   *  #1355 every figure is described from its data. Any value parses, so a
   *  malformed one can't fail the block it sits in. */
  summary: z.unknown().optional(),
  params: D3ProgramParamsSchema.optional(),
  /** Durable re-executable pipeline (#270). Optional — see `VizPipelineSchema`. */
  pipeline: VizPipelineSchema.optional(),
  /** #1179: the model that wrote the program. Optional: charts saved before
   *  attribution have none. */
  model: AiModelAttributionSchema.optional(),
});

/**
 * Inline binding — rows baked into the block content
 * (results ≤ `INLINE_ROWS_THRESHOLD`).
 */
export const D3InlineContentSchema = D3BaseContentSchema.extend({
  rows: z.array(z.record(z.string(), z.unknown())),
  /** #1349: the number columns, with their units. Absent before #1349. */
  numberColumns: ResultNumberColumnsSchema.optional(),
  /** #1355: how many rows `rows` holds, so the agent reads the count from a
   *  field. Optional: inline blocks from before #1355 have none. */
  rowCount: z.number().int().nonnegative().optional(),
});
export type D3InlineContent = z.infer<typeof D3InlineContentSchema>;

/**
 * Handle binding — the full query-handle envelope rides the content,
 * matching the data-table handle-block shape (`content.queryHandle`
 * sniffing); the web runtime pages the snapshot endpoint progressively.
 */
export const D3HandleContentSchema = D3BaseContentSchema.extend(
  QueryHandleEnvelopeFieldsSchema.shape
);
export type D3HandleContent = z.infer<typeof D3HandleContentSchema>;

/**
 * #1038: a persisted chart — its program and recipe, never its rows. The
 * widget re-runs the pipeline as its reader to draw it.
 */
export const D3StoredContentSchema = D3BaseContentSchema.extend({
  pipeline: VizPipelineSchema,
});
export type D3StoredContent = z.infer<typeof D3StoredContentSchema>;

/**
 * Handle branch first: content carrying a `queryHandle` must resolve to
 * the handle branch (the inline schema would otherwise accept it as an
 * extra key when `rows` is also present — #269, the only producer,
 * never emits both).
 */
export const D3BlockContentSchema = z.union([
  D3HandleContentSchema,
  D3InlineContentSchema,
  // #1038: the persisted form, after the in-turn ones. A not-kept result
  // (`NotKeptContentSchema`) isn't a branch: a widget checks for it first.
  D3StoredContentSchema,
]);
export type D3BlockContent = z.infer<typeof D3BlockContentSchema>;
