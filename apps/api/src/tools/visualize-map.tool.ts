import { z } from "zod";
import { tool } from "ai";

import {
  MapSpecSchema,
  NAME_MAX_LENGTH,
  descriptionField,
  tooLongMessage,
} from "@portalai/core/contracts";
import { SEQUENTIAL_PALETTE } from "@portalai/core/constants";

import { Tool } from "../types/tools.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { CAPPED_RESULT_RULE } from "./capped-result-rule.util.js";
import { resolveSqlDelivery as defaultResolveSqlDelivery } from "./result-sink.js";
import {
  geometryColumnsFromSpec,
  latLngColumnsFromSpec,
  geoInlineRows,
} from "./geo-delivery.util.js";
import { AnalyticsService } from "../services/analytics.service.js";
import { fenceSql } from "../services/portal-sql-validation.util.js";

// -- Tool input --------------------------------------------------------------
//
// Unlike `visualize_d3`, the agent authors the render spec directly: a MapSpec
// is a small closed vocabulary (the same reason the agent writes SQL), so there
// is no codegen sub-call and no model-written JS. `spec` is typed by
// `MapSpecSchema` so the agent gets the exact structure (kinds, the
// geometryColumn XOR lat/lng `source`, colorBy, popup) — a loosely-typed spec
// left the model guessing the `source` shape and every guess failed. `execute`
// still `safeParse`s defensively so a malformed spec is a typed
// `MAP_SPEC_INVALID` result the agent repairs, not a hard throw.

const InputSchema = z.object({
  sql: z
    .string()
    .describe(
      "SQL selecting the rows to map. Alias the raw geometry column `geom` when the result may be large, so it renders as vector tiles."
    ),
  // #1232: the colour rules are in the tool description; this keeps the
  // spec's structure and its non-obvious defaults.
  spec: MapSpecSchema.describe(
    'An optional basemap, 1–8 layers (each a `kind` plus a `source` ({geometryColumn} or {latColumn,lngColumn}) and an optional `style`), and a `popup.template` (`{{column}}` placeholders) for a clicked feature. `colorBy.scale` is `"categorical"`, `"step"` or `"interpolate"` (a smooth gradient); absent, it is inferred. A lines layer ignores `opacity`. Zoomed out, polygons and points draw as grid bins and lines as a raw, importance-ranked network; a layer\'s `aggregation.treatment` (`"bins"` or `"none"`) overrides that per-kind default.'
  ),
  title: z
    .string()
    .max(NAME_MAX_LENGTH, tooLongMessage("Title", NAME_MAX_LENGTH))
    .optional(),
  summary: descriptionField("Summary")
    .trim()
    .min(1, "Summary is required")
    .describe(
      "One to three sentences for someone who can't see the map: what it shows and its main takeaway, with the notable values, not the colours."
    ),
});

/** Injectable dependencies (test seam; mirrors the DI style used elsewhere). */
export interface VisualizeMapDeps {
  resolveSqlDelivery?: typeof defaultResolveSqlDelivery;
  /** Runs the display query that re-projects geometry columns to GeoJSON for
   *  the inline path (see below). */
  sqlQuery?: typeof AnalyticsService.sqlQuery;
}

const quoteIdent = (s: string) => `"${s.replace(/"/g, '""')}"`;

/** Inline rows out of a delivery result (inline path only). */
function inlineRows(
  delivery: Awaited<ReturnType<typeof defaultResolveSqlDelivery>>
): Array<Record<string, unknown>> {
  if (delivery.kind === "handle") return [];
  const result = delivery.result as {
    rows?: Array<Record<string, unknown>>;
    sample?: Array<Record<string, unknown>>;
  };
  return result.rows ?? result.sample ?? [];
}

/** The result columns a validated spec references — layer sources, colorBy,
 *  and popup-template fields. Used to reject a spec that names a column the
 *  query doesn't return (Visibility of limits, row 8) rather than render a
 *  blank layer. */
function referencedColumns(
  spec: ReturnType<typeof MapSpecSchema.parse>
): string[] {
  const cols = new Set<string>();
  for (const layer of spec.layers) {
    if ("geometryColumn" in layer.source) cols.add(layer.source.geometryColumn);
    else {
      cols.add(layer.source.latColumn);
      cols.add(layer.source.lngColumn);
    }
    if (layer.style?.colorBy) cols.add(layer.style.colorBy.column);
  }
  if (spec.popup?.template) {
    for (const m of spec.popup.template.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
      cols.add(m[1]);
    }
  }
  return [...cols];
}

/** Column names a delivery exposes — the handle envelope's schema, or the
 *  first inline row's keys. Empty ⇒ unknown (skip the check). */
function schemaColumnsOf(
  delivery: Awaited<ReturnType<typeof defaultResolveSqlDelivery>>
): Set<string> {
  if (delivery.kind === "handle") {
    return new Set(delivery.envelope.schema.map((c) => c.name));
  }
  const rows = inlineRows(delivery);
  return new Set(rows.length ? Object.keys(rows[0]) : []);
}

export class VisualizeMapTool extends Tool<typeof InputSchema> {
  slug = "visualize_map";
  name = "Visualize (Map)";
  description =
    "Render an interactive map from a SQL query and a declarative MapSpec. Layers bind to a `geometry` column or a lat/lng pair. Colour features with `colorBy`, which draws a legend: the style fields `color` and `outlineColor` are refused, and `palette` and `stops` colours are ignored. Colours come from the theme: the first eight categories get distinct colours and the rest share one. Other style values take literals or MapLibre expressions. Give the spec a `popup.template` naming the feature's name or id column and its colour column, e.g. `{{name}} · {{zoning}}`, unless the user describes the popup; it serves every layer, so name only columns every layer has. Result size is handled automatically: do not add a LIMIT. " +
    CAPPED_RESULT_RULE;

  get schema() {
    return InputSchema;
  }

  build(
    stationId: string,
    organizationId: string,
    userId: string,
    deps: VisualizeMapDeps = {}
  ) {
    const resolveSqlDelivery =
      deps.resolveSqlDelivery ?? defaultResolveSqlDelivery;
    const sqlQuery =
      deps.sqlQuery ?? AnalyticsService.sqlQuery.bind(AnalyticsService);

    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        // `spec` is MapSpecSchema-typed in the input schema (so the agent gets
        // the structure), but safeParse defensively here: a malformed spec is a
        // typed MAP_SPEC_INVALID result the agent repairs, never a hard throw or
        // partial render (Visibility of limits, row 8).
        const {
          sql,
          spec: rawSpec,
          title,
          summary,
        } = input as {
          sql: string;
          spec: unknown;
          title?: string;
          summary: string;
        };

        const specResult = MapSpecSchema.safeParse(rawSpec);
        if (!specResult.success) {
          return {
            error: {
              code: ApiCode.MAP_SPEC_INVALID,
              message: specResult.error.issues
                .map((i) => `${i.path.join(".") || "spec"}: ${i.message}`)
                .join("; "),
            },
          };
        }

        // #1022: map colours come from the theme's palette, held at 3:1
        // against the basemap. A literal `color` or `outlineColor` (or a
        // colour expression) has no such check, so it's refused here, and
        // the web ignores it on blocks stored before this rule.
        const colourFields = specResult.data.layers.flatMap((layer, i) =>
          (["color", "outlineColor"] as const)
            .filter((field) => layer.style?.[field] !== undefined)
            .map((field) => `layers.${i}.style.${field}`)
        );
        if (colourFields.length > 0) {
          return {
            error: {
              code: ApiCode.MAP_SPEC_INVALID,
              message: `${colourFields.join(", ")}: map colours come from the theme. Colour features with \`colorBy\` (a column), and leave \`color\` and \`outlineColor\` unset.`,
            },
          };
        }
        const spec = specResult.data;
        const geomCols = geometryColumnsFromSpec(spec);

        // Run the agent's SQL as-authored: the shared sink decides
        // inline-vs-handle (small results inline; larger stage a handle the
        // widget renders as vector tiles — the LLM SQL layer caps at
        // rowCap=500, so a higher inline threshold can never be reached and
        // would only starve the tile path). It also gives the real result
        // schema for the column check and is the durable pipeline. Geometry
        // reads back as a raw geometry type here (WKB on the wire) — required
        // for the agent's ST_* and the tile path; the inline display
        // re-projects it to GeoJSON below.
        const delivery = await resolveSqlDelivery(
          { sql },
          { stationId, organizationId, userId }
        );

        // Reject a spec that references a column the query didn't return — a
        // typed error the agent repairs, never a blank layer (row 8).
        const columns = schemaColumnsOf(delivery);
        if (columns.size > 0) {
          const missing = referencedColumns(spec).filter(
            (c) => !columns.has(c)
          );
          if (missing.length > 0) {
            return {
              error: {
                code: ApiCode.MAP_SPEC_INVALID,
                message: `MapSpec references columns not in the query result: ${missing.join(", ")}. Available: ${[...columns].join(", ")}.`,
              },
            };
          }
        }

        // List a colorBy's categories server-side so a layer coloured by
        // category renders in BOTH modes: the tile path has no inline rows for
        // the widget to derive categories from, so without them its `match`
        // expression is empty and every feature paints the fallback colour.
        for (const layer of spec.layers) {
          const cb = layer.style?.colorBy;
          if (!cb || cb.stops?.length || cb.categories?.length) continue;

          // #336: a smooth gradient needs a continuous ramp, not one anchor per
          // distinct value. Compute MIN/MAX and lay the sequential palette
          // evenly across the range (since #1022 the web reads only the
          // stops' range and draws the theme's ramp) — one cheap aggregate, cheaper than the
          // categorical GROUP BY. A non-numeric / empty / flat column yields no
          // stops (the widget falls back to a solid colour).
          if (cb.scale === "interpolate") {
            const rampSql =
              `SELECT MIN(_q.${quoteIdent(cb.column)}) AS lo, ` +
              `MAX(_q.${quoteIdent(cb.column)}) AS hi FROM (${fenceSql(sql)}) _q ` +
              `WHERE _q.${quoteIdent(cb.column)} IS NOT NULL`;
            const rres = (await sqlQuery({
              sql: rampSql,
              stationId,
              organizationId,
              userId,
            })) as { rows?: Array<{ lo?: unknown; hi?: unknown }> };
            const lo = Number(rres.rows?.[0]?.lo);
            const hi = Number(rres.rows?.[0]?.hi);
            if (Number.isFinite(lo) && Number.isFinite(hi) && hi > lo) {
              const ramp = cb.palette?.length ? cb.palette : SEQUENTIAL_PALETTE;
              const k = ramp.length;
              cb.stops = ramp.map((color, i) => [
                lo + ((hi - lo) * i) / (k - 1),
                color,
              ]);
            }
            continue;
          }

          // Every distinct category is listed (no cap), most common first: the
          // web colours the first eight from the viewer's theme and counts the
          // rest in its legend (#1022). No colour is stored, so a saved map
          // follows the theme. Frequency order also means that if the
          // platform's row cap trims the list, the most common values are kept.
          const distinctSql =
            `SELECT _q.${quoteIdent(cb.column)} AS v FROM (${fenceSql(sql)}) _q ` +
            `WHERE _q.${quoteIdent(cb.column)} IS NOT NULL ` +
            `GROUP BY _q.${quoteIdent(cb.column)} ORDER BY count(*) DESC, 1`;
          const dres = (await sqlQuery({
            sql: distinctSql,
            stationId,
            organizationId,
            userId,
          })) as { rows?: Array<{ v?: unknown }> };
          const values = (dres.rows ?? [])
            .map((r) => r.v)
            .filter(
              (v): v is string | number =>
                typeof v === "string" || typeof v === "number"
            );
          if (values.length > 0) {
            cb.categories = values;
          }
        }

        const titleField = title ? { title } : {};
        // #796: the agent-written text alternative rides every map block.
        const summaryField = { summary };
        // The tile path (#316) re-runs the pipeline SQL and needs a raw geometry
        // column named `geom`. A geometry-column layer exposes it directly; a
        // lat/lng layer (#520) has none, so synthesize a point from the pair —
        // otherwise any lat/lng map over INLINE_ROWS_THRESHOLD rows tiles and
        // every `.mvt` 500s on the missing `src.geom`.
        const primaryGeom = geomCols[0];
        const latLng = primaryGeom ? null : latLngColumnsFromSpec(spec);
        const geomExpr = primaryGeom
          ? `_q.${quoteIdent(primaryGeom)}`
          : latLng
            ? `ST_SetSRID(ST_MakePoint(_q.${quoteIdent(latLng.lng)}, _q.${quoteIdent(latLng.lat)}), 4326)`
            : null;
        const pipelineSql =
          primaryGeom === "geom"
            ? sql
            : geomExpr
              ? `SELECT _q.*, ${geomExpr} AS geom FROM (${fenceSql(sql)}) _q`
              : sql;
        const pipeline = { sql: pipelineSql, stationId, organizationId };

        // Handle branch first — a large result rides its query-handle envelope
        // and the widget renders it through vector tiles keyed to this block.
        if (delivery.kind === "handle") {
          // A tiled map has no inline rows to fit-to client-side, so it would
          // open at [0,0]. Seed the initial view from the geometry extent when
          // the spec leaves it "fit".
          if (spec.initialView === "fit" && geomExpr) {
            try {
              const extSql =
                `SELECT ST_XMin(e) AS xmin, ST_YMin(e) AS ymin, ST_XMax(e) AS xmax, ST_YMax(e) AS ymax ` +
                `FROM (SELECT ST_Extent((${geomExpr})::geometry) AS e FROM (${fenceSql(sql)}) _q) x`;
              const eres = (await sqlQuery({
                sql: extSql,
                stationId,
                organizationId,
                userId,
              })) as {
                rows?: Array<{
                  xmin?: number;
                  ymin?: number;
                  xmax?: number;
                  ymax?: number;
                }>;
              };
              const b = eres.rows?.[0];
              const nums = [b?.xmin, b?.ymin, b?.xmax, b?.ymax];
              if (
                b &&
                nums.every((n) => typeof n === "number" && Number.isFinite(n))
              ) {
                const span =
                  Math.max(b.xmax! - b.xmin!, b.ymax! - b.ymin!) || 0.01;
                spec.initialView = {
                  center: [(b.xmin! + b.xmax!) / 2, (b.ymin! + b.ymax!) / 2],
                  zoom: Math.max(
                    1,
                    Math.min(15, Math.floor(Math.log2(360 / span)) - 1)
                  ),
                };
              }
            } catch {
              // Leave "fit" — the widget falls back to its default view.
            }
          }
          return {
            type: "geo",
            spec,
            ...titleField,
            ...summaryField,
            pipeline,
            ...delivery.envelope,
          };
        }

        // Inline: re-project the geometry column(s) to GeoJSON so the widget can
        // read them (a raw geometry serializes as WKB hex, which it can't). The
        // shared helper is the same one widget-refresh uses, so a refreshed map
        // renders identically.
        const rows = await geoInlineRows(
          sql,
          geomCols,
          inlineRows(delivery),
          { stationId, organizationId, userId },
          { sqlQuery }
        );
        return {
          type: "geo",
          spec,
          ...titleField,
          ...summaryField,
          pipeline,
          rows,
          // #1355: the agent reads the count from a field.
          rowCount: rows.length,
        };
      },
    });
  }
}
