import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, it, expect } from "@jest/globals";

import type { MapBasemap, MapLayer, MapSpec } from "@portalai/core/contracts";

import type {
  GeoBlockContent,
  WidgetRefreshResponse,
} from "@portalai/core/contracts";

import {
  boundsOf,
  buildLegend,
  emptyBasemapStyle,
  EMPTY_ROWS,
  featuresForLayer,
  ROW_INDEX_PROP,
  isTileBoundGeo,
  layerToMapLibre,
  legendFilter,
  OTHER_LEGEND_KEY,
  pruneHiddenLegend,
  pickMapRows,
  DEFAULT_BASEMAP_ORIGINS,
  resolveBasemapStyle,
  resolveColorBy,
  sourceIdFor,
} from "../utils/map-config.util";
import { DEFAULT_BASEMAP_ORIGINS as CSP_DEFAULT_BASEMAP_ORIGINS } from "../../../../scripts/csp-policy.mjs";
import type { MapColours, MapLegend } from "../utils/map-config.util";
import type { InstallBasemap } from "../../../utils/runtime-config.util";

/** A stand-in theme palette (#1022): eight categorical colours and "other". */
const COLOURS: MapColours = {
  categorical: [
    "#c00000",
    "#c11111",
    "#c22222",
    "#c33333",
    "#c44444",
    "#c55555",
    "#c66666",
    "#c77777",
  ],
  other: "#0e0e0e",
  sequential: ["#5a0000", "#5b1111", "#5c2222"],
};
const [C0, C1, C2] = COLOURS.categorical;
const [S0, S1, S2] = COLOURS.sequential;

/** Swatch labels of a legend (or [] for null/gradient) — the discriminated
 *  MapLegend replaced the flat LegendEntry[] in #336. */
const swatchLabels = (l: MapLegend | null): string[] =>
  l && l.kind === "swatches" ? l.entries.map((e) => e.label) : [];

describe("featuresForLayer", () => {
  // #1358: the list keys an inline map's features by row, across layers.
  it("gives each feature its row's index, skipped rows included", () => {
    const layer = {
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer;
    const rows = [
      { lat: 1, lng: 2, name: "a" },
      { lat: null, lng: 3, name: "b" },
      { lat: 4, lng: 5, name: "c" },
    ];
    const { collection } = featuresForLayer(layer, 0, rows);
    expect(
      collection.features.map((f) => f.properties[ROW_INDEX_PROP])
    ).toEqual([0, 2]);
    expect(rows[0]).not.toHaveProperty(ROW_INDEX_PROP);
  });

  it("reads a geometry column as a GeoJSON geometry object", () => {
    const layer = {
      kind: "polygons",
      source: { geometryColumn: "geom" },
    } as MapLayer;
    const rows = [
      {
        geom: {
          type: "Polygon",
          coordinates: [
            [
              [0, 0],
              [1, 0],
              [1, 1],
              [0, 0],
            ],
          ],
        },
        id: 1,
      },
    ];
    const out = featuresForLayer(layer, 0, rows);
    expect(out.sourceId).toBe(sourceIdFor(0));
    expect(out.collection.features).toHaveLength(1);
    expect(out.collection.features[0].geometry.type).toBe("Polygon");
    expect(out.collection.features[0].properties.id).toBe(1);
    expect(out.truncated).toBe(false);
  });

  it("builds a Point from a lat/lng pair and skips non-finite / missing rows", () => {
    const layer = {
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer;
    const rows = [
      { lat: 40.7, lng: -111.9 },
      { lat: "nope", lng: 1 }, // non-numeric → skipped
      { lat: 5 }, // missing lng → skipped
    ];
    const out = featuresForLayer(layer, 1, rows);
    expect(out.collection.features).toHaveLength(1);
    expect(out.collection.features[0].geometry).toEqual({
      type: "Point",
      coordinates: [-111.9, 40.7],
    });
    expect(out.total).toBe(1);
  });

  it("coerces numeric-string lat/lng (numeric columns arrive as strings) to numeric-coord Points (#314)", () => {
    const layer = {
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer;
    // The Postgres driver returns `numeric` columns as strings — a lat/lng
    // column pair looks like this on the inline path.
    const rows = [
      { lat: "40.794", lng: "-111.909", name: "SLC" },
      { lat: "nope", lng: "1" }, // still skipped — unparseable
    ];
    const out = featuresForLayer(layer, 0, rows);
    expect(out.collection.features).toHaveLength(1);
    expect(out.collection.features[0].geometry).toEqual({
      type: "Point",
      coordinates: [-111.909, 40.794], // numbers, not strings
    });
    // The coords are real numbers so MapLibre/bounds math works.
    const [lng, lat] = (
      out.collection.features[0].geometry as { coordinates: number[] }
    ).coordinates;
    expect(typeof lng).toBe("number");
    expect(typeof lat).toBe("number");
  });

  it("clamps to the cap and flags truncation", () => {
    const layer = {
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer;
    const rows = Array.from({ length: 5 }, (_, i) => ({ lat: i, lng: i }));
    const out = featuresForLayer(layer, 0, rows, 3);
    expect(out.collection.features).toHaveLength(3);
    expect(out.total).toBe(5);
    expect(out.truncated).toBe(true);
  });
});

describe("resolveColorBy", () => {
  it("zips distinct column values with the palette when no stops given", () => {
    const rows = [
      { klass: "vacant" },
      { klass: "improved" },
      { klass: "vacant" },
    ];
    const { expression, legend } = resolveColorBy(
      { column: "klass" },
      rows,
      COLOURS
    );
    const expr = expression as unknown[];
    expect(expr[0]).toBe("match");
    expect(expr[1]).toEqual(["get", "klass"]);
    // vacant, <color>, improved, <color>, <fallback>
    expect(expr).toContain("vacant");
    expect(expr).toContain("improved");
    expect(swatchLabels(legend)).toEqual(["vacant", "improved"]);
  });

  it("returns a solid colour (not a zero-pair match) when no categories resolve", () => {
    // Tiled layer: no rows to derive categories from, no explicit stops.
    const { expression, legend } = resolveColorBy(
      { column: "klass" },
      [],
      COLOURS
    );
    expect(typeof expression).toBe("string");
    expect(legend).toBeNull();
  });

  it("compiles numeric (graduated) stops to a step scale, not an exact match (#330)", () => {
    const { expression, legend } = resolveColorBy(
      {
        column: "mkt_value",
        stops: [
          [0, "#f7fbff"],
          [100000, "#c6dbef"],
          [300000, "#6baed6"],
        ],
      },
      [],
      COLOURS
    );
    // `step` (ranges), NOT `match` (exact) — a continuous value like 152,397
    // must land in a band, not fall to the grey fallback. Wrapped in a `case`
    // on `has` so a null/absent value doesn't make `step` throw → black.
    const expr = expression as unknown[];
    expect(expr[0]).toBe("case");
    expect(expr[1]).toEqual(["has", "mkt_value"]);
    expect(expr[2]).toEqual([
      "step",
      ["to-number", ["get", "mkt_value"], 0], // coerced so null can't throw → black
      // #1022: the bands take the theme's colours in ascending order; the
      // stored colours are ignored.
      C0,
      100000,
      C1,
      300000,
      C2,
    ]);
    expect(typeof expr[3]).toBe("string"); // no-data fallback colour
    expect(swatchLabels(legend)).toEqual(["0", "100000", "300000"]);
  });

  it("routes null/absent numeric values to a no-data colour (no step throw → black) (#330)", () => {
    const { expression } = resolveColorBy(
      {
        column: "mkt_value",
        stops: [
          [0, "#a"],
          [100000, "#b"],
        ],
      },
      [],
      COLOURS
    );
    const expr = expression as unknown[];
    // case( has(col), step, <no-data> ) — features lacking the key never reach step.
    expect(expr[0]).toBe("case");
    expect(expr[1]).toEqual(["has", "mkt_value"]);
    expect((expr[2] as unknown[])[0]).toBe("step");
  });

  it("sorts numeric stops ascending before building the step scale", () => {
    const { expression } = resolveColorBy(
      {
        column: "v",
        stops: [
          [300000, "#3"],
          [0, "#0"],
          [100000, "#1"],
        ],
      },
      [],
      COLOURS
    );
    // The step (inside the null-guard `case`) is sorted ascending.
    expect((expression as unknown[])[2]).toEqual([
      "step",
      ["to-number", ["get", "v"], 0],
      C0,
      100000,
      C1,
      300000,
      C2,
    ]);
  });

  it("keeps stored stops' order but recolours them from the theme (#1022)", () => {
    const { expression, legend } = resolveColorBy(
      { column: "klass", stops: [["vacant", "#ff8a00"]] },
      [],
      COLOURS
    );
    expect(expression).toEqual([
      "match",
      ["get", "klass"],
      "vacant",
      C0,
      COLOURS.other,
    ]);
    expect(legend).toMatchObject({
      kind: "swatches",
      column: "klass",
      entries: [{ label: "vacant", color: C0 }],
      more: 0,
    });
  });

  it("treats numeric-STRING stops as graduated → step with number breakpoints (#346)", () => {
    // The server back-fill stores numeric column values as strings; they must
    // still compile to a `step` (not a `match` that never hits a number feature).
    const { expression, legend } = resolveColorBy(
      {
        column: "acres",
        stops: [
          ["640", "#a"],
          ["480", "#b"],
        ],
      },
      [],
      COLOURS
    );
    const expr = expression as unknown[];
    expect(expr[0]).toBe("case");
    const step = expr[2] as unknown[];
    expect(step[0]).toBe("step");
    expect(step[1]).toEqual(["to-number", ["get", "acres"], 0]);
    // sorted ascending, breakpoints are NUMBERS (480 base, then 640) — not "640".
    expect(step[2]).toBe(C0); // base color (lowest)
    expect(step[3]).toBe(640); // number breakpoint, not the string "640"
    expect(step[4]).toBe(C1);
    expect(swatchLabels(legend)).toEqual(["480", "640"]);
  });

  it("stays categorical (match) when stops are not all numeric (#346)", () => {
    const { expression } = resolveColorBy(
      {
        column: "mixed",
        stops: [
          ["640", "#a"],
          ["vacant", "#b"],
        ],
      },
      [],
      COLOURS
    );
    expect((expression as unknown[])[0]).toBe("match");
  });

  it("scale:'interpolate' + ≥2 numeric stops → a continuous interpolate expr + gradient legend (#336)", () => {
    const { expression, legend } = resolveColorBy(
      {
        column: "mkt",
        scale: "interpolate",
        stops: [
          [0, "#000000"],
          [100, "#ffffff"],
        ],
      },
      [],
      COLOURS
    );
    const expr = expression as unknown[];
    // Same null-guard shape as step: case(has, interpolate(to-number …), no-data).
    expect(expr[0]).toBe("case");
    expect(expr[1]).toEqual(["has", "mkt"]);
    const interp = expr[2] as unknown[];
    expect(interp[0]).toBe("interpolate");
    expect(interp[1]).toEqual(["linear"]);
    expect(interp[2]).toEqual(["to-number", ["get", "mkt"], 0]);
    // #1022 adversarial F1: the theme's ramp, spread evenly from min to max;
    // the stored colours aren't used.
    expect(interp.slice(3)).toEqual([0, S0, 50, S1, 100, S2]);
    expect(typeof expr[3]).toBe("string"); // no-data colour, never black
    expect(legend).toEqual({
      kind: "gradient",
      layerIndex: 0,
      column: "mkt",
      min: 0,
      max: 100,
      stops: [
        { value: 0, color: S0 },
        { value: 50, color: S1 },
        { value: 100, color: S2 },
      ],
    });
  });

  it("interpolate spans the stored stops' range, whatever their order (#336, #1022)", () => {
    const { legend } = resolveColorBy(
      {
        column: "v",
        scale: "interpolate",
        stops: [
          [300, "#3"],
          [0, "#0"],
          [300, "#dup"],
          [100, "#1"],
        ],
      },
      [],
      COLOURS
    );
    expect(legend).toEqual({
      kind: "gradient",
      layerIndex: 0,
      column: "v",
      min: 0,
      max: 300,
      stops: [
        { value: 0, color: S0 },
        { value: 150, color: S1 },
        { value: 300, color: S2 },
      ],
    });
  });

  it("scale:'interpolate' with <2 distinct numeric stops → falls back to step, never a broken expr (#336)", () => {
    const { expression, legend } = resolveColorBy(
      { column: "mkt", scale: "interpolate", stops: [[42, "#abc"]] },
      [],
      COLOURS
    );
    const expr = expression as unknown[];
    expect(expr[0]).toBe("case");
    expect((expr[2] as unknown[])[0]).toBe("step"); // not interpolate
    expect(legend?.kind).toBe("swatches");
  });

  it("scale:'interpolate' with no stops derives min→max from rows, in the theme's ramp (#336, #1022)", () => {
    const rows = [{ v: 10 }, { v: 30 }, { v: 20 }];
    const { expression, legend } = resolveColorBy(
      { column: "v", scale: "interpolate" },
      rows,
      COLOURS
    );
    const interp = (expression as unknown[])[2] as unknown[];
    expect(interp[0]).toBe("interpolate");
    const colors = interp.slice(3).filter((_, i) => i % 2 === 1);
    expect(colors).toEqual(COLOURS.sequential);
    expect(legend).toMatchObject({ kind: "gradient", min: 10, max: 30 });
  });

  it("scale:'categorical' forces a match even for numeric stops (#336)", () => {
    const { expression } = resolveColorBy(
      {
        column: "code",
        scale: "categorical",
        stops: [
          [1, "#a"],
          [2, "#b"],
        ],
      },
      [],
      COLOURS
    );
    expect((expression as unknown[])[0]).toBe("match");
  });

  it("scale:'step' keeps numeric stops as discrete bands (#336)", () => {
    const { expression } = resolveColorBy(
      {
        column: "v",
        scale: "step",
        stops: [
          [0, "#a"],
          [100, "#b"],
        ],
      },
      [],
      COLOURS
    );
    const expr = expression as unknown[];
    expect(expr[0]).toBe("case");
    expect((expr[2] as unknown[])[0]).toBe("step");
  });
});

describe("layerToMapLibre", () => {
  it("points → a circle layer, ignoring a stored literal colour (#1022)", () => {
    const layer = {
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
      style: { color: "#123456", radius: 8 },
    } as MapLayer;
    const { layers, legend } = layerToMapLibre(layer, 0, [], {
      colours: COLOURS,
    });
    expect(layers).toHaveLength(1);
    expect(layers[0].type).toBe("circle");
    // #1022: a stored `color` isn't contrast-checked, so the layer takes its
    // palette colour instead.
    expect(layers[0].paint["circle-color"]).toBe(C0);
    // #796: the radius grows while its feature is selected (#1320: or hovered).
    expect(layers[0].paint["circle-radius"]).toEqual([
      "case",
      [
        "any",
        ["boolean", ["feature-state", "selected"], false],
        ["boolean", ["feature-state", "hover"], false],
      ],
      11,
      8,
    ]);
    expect(legend).toBeNull();
  });

  it("polygons → a fill layer + an outline line layer", () => {
    const layer = {
      kind: "polygons",
      source: { geometryColumn: "geom" },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 2, [], { colours: COLOURS });
    expect(layers.map((l) => l.type)).toEqual(["fill", "line"]);
    expect(layers[0].source).toBe(sourceIdFor(2));
  });

  it("raw polygon fill is translucent by default; style.opacity may only make it MORE translucent, never more opaque (#330)", () => {
    const fill = (l: MapLayer) =>
      layerToMapLibre(l, 0, [], { colours: COLOURS }).layers.find(
        (x) => x.id === `${sourceIdFor(0)}-fill`
      )!;
    const def = fill({
      kind: "polygons",
      source: { geometryColumn: "geom" },
    } as MapLayer);
    const base = def.paint["fill-opacity"] as number;
    expect(base).toBeLessThan(0.5); // translucent default

    // Agents author ~0.8 → capped to the translucent ceiling (basemap stays visible).
    const opaque = fill({
      kind: "polygons",
      source: { geometryColumn: "geom" },
      style: { opacity: 0.8 },
    } as MapLayer);
    expect(opaque.paint["fill-opacity"]).toBe(base);

    // A lower value is honored (more translucent).
    const lighter = fill({
      kind: "polygons",
      source: { geometryColumn: "geom" },
      style: { opacity: 0.15 },
    } as MapLayer);
    expect(lighter.paint["fill-opacity"]).toBe(0.15);
  });

  it("ignores a stored colour expression, drawing the palette colour (#1022)", () => {
    const expr = ["case", ["==", ["get", "k"], "v"], "#f00", "#eee"];
    const layer = {
      kind: "polygons",
      source: { geometryColumn: "geom" },
      style: { color: expr },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], { colours: COLOURS });
    expect(layers[0].paint["fill-color"]).toBe(C0);
  });

  it("compiles colorBy into a match expression + legend on the primary colour", () => {
    const layer = {
      kind: "polygons",
      source: { geometryColumn: "geom" },
      style: { colorBy: { column: "klass" } },
    } as MapLayer;
    const rows = [{ klass: "a" }, { klass: "b" }];
    const { layers, legend } = layerToMapLibre(layer, 0, rows, {
      colours: COLOURS,
    });
    expect((layers[0].paint["fill-color"] as unknown[])[0]).toBe("match");
    expect(swatchLabels(legend)).toEqual(["a", "b"]);
  });

  it("heatmap → a heatmap layer", () => {
    const layer = {
      kind: "heatmap",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], { colours: COLOURS });
    expect(layers[0].type).toBe("heatmap");
  });
});

describe("layerToMapLibre aggregation (#330)", () => {
  // A points+colorBy layer exercises the bins mechanism: #472 routes
  // polygons+colorBy to "dissolve", so bins now covers points+colorBy (and any
  // layer with an explicit treatment:"bins").
  const catLayer = {
    kind: "points",
    source: { latColumn: "lat", lngColumn: "lng" },
    style: { colorBy: { column: "c_city", stops: [["SLC", "#111"]] } },
  } as MapLayer;

  it("tiled category layer → raw layers + an -agg fill, separated by the _agg filter (#532)", () => {
    const { layers } = layerToMapLibre(catLayer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    const agg = layers.find((l) => l.id === `${sourceIdFor(0)}-agg`)!;
    const raw = layers.filter((l) => l.id !== `${sourceIdFor(0)}-agg`);
    expect(agg.type).toBe("fill");
    // #532: no zoom handoff — raw and aggregate coexist at every zoom, separated
    // by the `_agg` feature flag, not by min/max-zoom.
    expect(agg.minzoom).toBeUndefined();
    expect(agg.maxzoom).toBeUndefined();
    expect(agg.filter).toEqual(["==", ["get", "_agg"], 1]);
    expect(raw.every((l) => l.minzoom === undefined)).toBe(true);
    expect(
      raw.every(
        (l) =>
          JSON.stringify(l.filter) === JSON.stringify(["!", ["has", "_agg"]])
      )
    ).toBe(true);
    // Bins colour by the same colorBy match as the raw fill.
    expect((agg.paint["fill-color"] as unknown[])[0]).toBe("match");
  });

  it("no-colorBy tiled POINT layer → agg fill uses a _count density interpolate", () => {
    // #532: polygons now dissolve; points remain the density-bin path.
    const layer = {
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    const agg = layers.find((l) => l.id === `${sourceIdFor(0)}-agg`)!;
    const op = agg.paint["fill-opacity"] as unknown[];
    expect(op[0]).toBe("interpolate");
    expect(JSON.stringify(op)).toContain("_count");
  });

  it("a zoomThreshold override no longer gates (#532 — retained but ignored)", () => {
    const layer = {
      ...catLayer,
      aggregation: { zoomThreshold: 9 },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    const agg = layers.find((l) => l.id === `${sourceIdFor(0)}-agg`)!;
    expect(agg.maxzoom).toBeUndefined();
    expect(agg.filter).toEqual(["==", ["get", "_agg"], 1]);
    expect(
      layers
        .filter((l) => l.id !== `${sourceIdFor(0)}-agg`)
        .every((l) => l.minzoom === undefined)
    ).toBe(true);
  });

  it("aggregation.enabled === false → no agg layer, raw layers unfiltered/ungated", () => {
    const layer = { ...catLayer, aggregation: { enabled: false } } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    expect(layers.some((l) => l.id === `${sourceIdFor(0)}-agg`)).toBe(false);
    expect(layers.every((l) => l.minzoom === undefined)).toBe(true);
    expect(layers.every((l) => l.filter === undefined)).toBe(true);
  });

  it("inline (not tiled) → no agg layer even with a colorBy", () => {
    const { layers } = layerToMapLibre(catLayer, 0, [], {
      colours: COLOURS,
      tiled: false,
    });
    expect(layers.some((l) => l.id === `${sourceIdFor(0)}-agg`)).toBe(false);
  });

  it("bins are translucent so the basemap shows through, and honour style.opacity (#330)", () => {
    const agg = (l: MapLayer) =>
      layerToMapLibre(l, 0, [], { colours: COLOURS, tiled: true }).layers.find(
        (x) => x.id === `${sourceIdFor(0)}-agg`
      )!;
    // Default category bin: translucent (basemap reads through), not near-opaque.
    const base = agg(catLayer).paint["fill-opacity"] as number;
    expect(base).toBeLessThanOrEqual(0.6);
    // An agent-authored opaque style.opacity is capped to the translucent ceiling.
    const overridden = agg({
      ...catLayer,
      style: { ...catLayer.style, opacity: 0.9 },
    } as MapLayer);
    expect(overridden.paint["fill-opacity"]).toBe(base);
    // Density ramp also tops out translucent (points — #532 polygons dissolve).
    const density = agg({
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer);
    const ramp = density.paint["fill-opacity"] as number[];
    expect(ramp[ramp.length - 1]).toBeLessThanOrEqual(0.6);
  });
});

describe("layerToMapLibre per-kind treatment (#337)", () => {
  const lineLayer = {
    kind: "lines",
    source: { geometryColumn: "geom" },
  } as MapLayer;
  const polyLayer = {
    kind: "polygons",
    source: { geometryColumn: "geom" },
    style: { colorBy: { column: "c_city", stops: [["SLC", "#111"]] } },
  } as MapLayer;
  const aggId = `${sourceIdFor(0)}-agg`;

  it("tiled line layer → hybrid: raw line (·_agg-filtered) + a density -agg fill (#532 slice 4)", () => {
    const { layers } = layerToMapLibre(lineLayer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    // Over-cap line tiles carry the hybrid's density bins, so a tiled line layer
    // gets an -agg fill and its raw line is filtered to non-bin features.
    const agg = layers.find((l) => l.id === aggId)!;
    expect(agg).toBeTruthy();
    expect(agg.filter).toEqual(["==", ["get", "_agg"], 1]);
    // The bins are density (`_count`), never a colorBy match.
    const op = agg.paint["fill-opacity"] as unknown[];
    expect(op[0]).toBe("interpolate");
    expect(JSON.stringify(op)).toContain("_count");
    const rawLine = layers.find((l) => l.id === `${sourceIdFor(0)}-line`)!;
    expect(rawLine.filter).toEqual(["!", ["has", "_agg"]]);
    expect(layers.every((l) => l.minzoom === undefined)).toBe(true);
  });

  it("a colorBy line layer's hybrid bins still use the density ramp, not the colorBy match", () => {
    const layer = {
      ...lineLayer,
      style: { colorBy: { column: "c_road", stops: [["I-15", "#111"]] } },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    const agg = layers.find((l) => l.id === aggId)!;
    const op = agg.paint["fill-opacity"] as unknown[];
    expect(op[0]).toBe("interpolate"); // density, not a match on the (absent) value
  });

  it("treatment:'none' opts a polygon out of bins (raw at all zoom)", () => {
    const layer = {
      ...polyLayer,
      aggregation: { treatment: "none" },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    expect(layers.some((l) => l.id === aggId)).toBe(false);
    expect(layers.every((l) => l.minzoom === undefined)).toBe(true);
  });

  // #472: a tiled polygon choropleth (colorBy present, no explicit treatment)
  // resolves to "dissolve" — the server serves real dissolved geometry at low
  // zoom, so the client renders the base fill/outline ungated (all zooms),
  // colored by the same colorBy expression, with NO centroid-bin fill.
  it("tiled polygon+colorBy → 'dissolve': real fill ungated, no -agg bin fill", () => {
    const { layers } = layerToMapLibre(polyLayer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    expect(layers.some((l) => l.id === aggId)).toBe(false);
    expect(layers.every((l) => l.minzoom === undefined)).toBe(true);
    const fill = layers.find((l) => l.id === `${sourceIdFor(0)}-fill`)!;
    expect(fill.type).toBe("fill");
    // Colored by the colorBy match expression (not a density ramp).
    expect((fill.paint["fill-color"] as unknown[])[0]).toBe("match");
  });

  it("tiled polygon WITHOUT colorBy → 'dissolve' too (#532): real fill ungated, NO -agg bin fill", () => {
    // #532 smoke amendment: every polygon dissolves (served as real geometry),
    // never centroid bins — so no `-agg` fill, and the base fill/outline render
    // ungated at all zooms, exactly like the colorBy dissolve path.
    const layer = {
      kind: "polygons",
      source: { geometryColumn: "geom" },
    } as MapLayer;
    const { layers } = layerToMapLibre(layer, 0, [], {
      colours: COLOURS,
      tiled: true,
    });
    expect(layers.some((l) => l.id === aggId)).toBe(false);
    expect(layers.every((l) => l.minzoom === undefined)).toBe(true);
  });
});

describe("buildLegend", () => {
  it("concatenates each layer's colorBy legend", () => {
    const spec = {
      layers: [
        {
          kind: "polygons",
          source: { geometryColumn: "geom" },
          style: { colorBy: { column: "klass", stops: [["x", "#111"]] } },
        },
      ],
    } as unknown as MapSpec;
    expect(buildLegend(spec, [], COLOURS)).toMatchObject([
      {
        kind: "swatches",
        column: "klass",
        entries: [{ label: "x", color: C0 }],
        more: 0,
      },
    ]);
  });

  it("returns a gradient legend for an interpolate layer alongside a swatch layer (#336)", () => {
    const spec = {
      layers: [
        {
          kind: "polygons",
          source: { geometryColumn: "geom" },
          style: { colorBy: { column: "klass", stops: [["x", "#111"]] } },
        },
        {
          kind: "polygons",
          source: { geometryColumn: "geom" },
          style: {
            colorBy: {
              column: "v",
              scale: "interpolate",
              stops: [
                [0, "#000"],
                [9, "#fff"],
              ],
            },
          },
        },
      ],
    } as unknown as MapSpec;
    expect(buildLegend(spec, [], COLOURS).map((l) => l.kind)).toEqual([
      "swatches",
      "gradient",
    ]);
  });
});

describe("boundsOf", () => {
  it("computes a bbox over points and polygons", () => {
    const fc = {
      type: "FeatureCollection" as const,
      features: [
        {
          type: "Feature" as const,
          geometry: { type: "Point", coordinates: [-5, 2] },
          properties: {},
        },
        {
          type: "Feature" as const,
          geometry: {
            type: "Polygon",
            coordinates: [
              [
                [0, 0],
                [10, 0],
                [10, 8],
                [0, 0],
              ],
            ],
          },
          properties: {},
        },
      ],
    };
    expect(boundsOf([fc])).toEqual([
      [-5, 0],
      [10, 8],
    ]);
  });

  it("returns null when there are no features", () => {
    expect(boundsOf([{ type: "FeatureCollection", features: [] }])).toBeNull();
  });
});

describe("resolveBasemapStyle", () => {
  const DEFAULT: InstallBasemap = { mode: "default" };
  it("keys the CARTO family to the theme mode", () => {
    expect(resolveBasemapStyle("carto-light", "light", DEFAULT)).toContain(
      "positron"
    );
    expect(resolveBasemapStyle("carto-light", "dark", DEFAULT)).toContain(
      "dark-matter"
    );
  });
  it("honours osm verbatim", () => {
    expect(resolveBasemapStyle("osm", "light", DEFAULT)).toMatchObject({
      version: 8,
    });
  });

  // #1285: the Content-Security-Policy allows only the default basemap's
  // origins, so a spec's {url} elsewhere would fail in the browser; it falls
  // back to CARTO for the theme instead.
  it("honours a {url} on a default basemap origin", () => {
    const voyager =
      "https://basemaps.cartocdn.com/gl/voyager-gl-style/style.json";
    expect(resolveBasemapStyle({ url: voyager }, "dark", DEFAULT)).toBe(
      voyager
    );
    const osmTiles = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
    expect(resolveBasemapStyle({ url: osmTiles }, "light", DEFAULT)).toBe(
      osmTiles
    );
  });

  it.each([
    ["another host", "https://x.example/y.json"],
    ["a CARTO look-alike", "https://basemaps.cartocdn.com.evil.example/s.json"],
    ["plain http on a CARTO host", "http://basemaps.cartocdn.com/s.json"],
    ["a non-default port", "https://basemaps.cartocdn.com:8443/s.json"],
    ["not a URL", "not a url"],
  ])("falls back to CARTO for the theme on %s", (_label, url) => {
    expect(resolveBasemapStyle({ url }, "light", DEFAULT)).toContain(
      "positron"
    );
    expect(resolveBasemapStyle({ url }, "dark", DEFAULT)).toContain(
      "dark-matter"
    );
  });

  it("allows the same origins as the Content-Security-Policy builder", () => {
    expect([...DEFAULT_BASEMAP_ORIGINS].sort()).toEqual(
      [...CSP_DEFAULT_BASEMAP_ORIGINS].sort()
    );
  });
});

describe("resolveBasemapStyle — install override (#910)", () => {
  const NONE: InstallBasemap = { mode: "none" };
  const LIGHT = "https://tiles.internal/light.json";
  const DARK = "https://tiles.internal/dark.json";
  const custom = (
    over: Partial<Extract<InstallBasemap, { mode: "custom" }>> = {}
  ): InstallBasemap => ({
    mode: "custom",
    styleUrl: LIGHT,
    styleUrlDark: DARK,
    attribution: "",
    ...over,
  });

  it("`default` keeps today's mapping exactly", () => {
    const def: InstallBasemap = { mode: "default" };
    // The CARTO family follows the theme, whatever the spec names.
    expect(resolveBasemapStyle("carto-dark", "light", def)).toContain(
      "positron"
    );
    expect(
      resolveBasemapStyle(
        { url: "https://basemaps.cartocdn.com/s.json" },
        "dark",
        def
      )
    ).toBe("https://basemaps.cartocdn.com/s.json");
  });

  const overridden: [string, MapBasemap][] = [
    ["carto-light", "carto-light"],
    ["osm", "osm"],
    ["a spec {url}", { url: "https://elsewhere.example/style.json" }],
  ];
  it.each(overridden)("`none` overrides %s with the empty style", (_l, b) => {
    expect(resolveBasemapStyle(b, "light", NONE)).toEqual(
      emptyBasemapStyle("light")
    );
  });

  it("`custom` uses the light URL in light mode and the dark URL in dark mode", () => {
    expect(resolveBasemapStyle("carto-light", "light", custom())).toBe(LIGHT);
    expect(resolveBasemapStyle("carto-light", "dark", custom())).toBe(DARK);
  });

  it("`custom` without a dark URL uses the light URL in dark mode", () => {
    expect(
      resolveBasemapStyle("carto-dark", "dark", custom({ styleUrlDark: null }))
    ).toBe(LIGHT);
  });

  it("`custom` ignores a spec {url} and osm", () => {
    expect(
      resolveBasemapStyle(
        { url: "https://elsewhere.example/s.json" },
        "light",
        custom()
      )
    ).toBe(LIGHT);
    expect(resolveBasemapStyle("osm", "light", custom())).toBe(LIGHT);
  });

  it("wraps an XYZ template in a raster style carrying the attribution", () => {
    const xyz = "https://tiles.internal/{z}/{x}/{y}.png";
    expect(
      resolveBasemapStyle(
        "carto-light",
        "light",
        custom({ styleUrl: xyz, styleUrlDark: null, attribution: "© Internal" })
      )
    ).toEqual({
      version: 8,
      sources: {
        basemap: {
          type: "raster",
          tiles: [xyz],
          tileSize: 256,
          attribution: "© Internal",
        },
      },
      layers: [{ id: "basemap", type: "raster", source: "basemap" }],
    });
  });

  it("omits an empty attribution from the wrapped raster source", () => {
    const style = resolveBasemapStyle(
      "carto-light",
      "light",
      custom({ styleUrl: "https://t.internal/{z}/{x}/{y}.png" })
    ) as { sources: { basemap: Record<string, unknown> } };
    expect(style.sources.basemap).not.toHaveProperty("attribution");
  });
});

describe("emptyBasemapStyle (#910)", () => {
  it("has no sources, so the attribution control credits nobody", () => {
    const style = emptyBasemapStyle("light") as {
      version: number;
      sources: Record<string, unknown>;
      layers: { type: string }[];
    };
    expect(style.version).toBe(8);
    expect(style.sources).toEqual({});
    expect(style.layers).toHaveLength(1);
    expect(style.layers[0].type).toBe("background");
  });

  it("matches the brand themes' background, so the map blends into its card", () => {
    const themes = join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../../../packages/core/src/assets/themes"
    );
    const bg = (file: string) =>
      (
        JSON.parse(readFileSync(join(themes, file), "utf8")) as {
          palette: { background: { default: string } };
        }
      ).palette.background.default;
    const colour = (mode: "light" | "dark") =>
      (
        emptyBasemapStyle(mode) as {
          layers: { paint: Record<string, string> }[];
        }
      ).layers[0].paint["background-color"];
    expect(colour("light")).toBe(bg("brand-theme.json"));
    expect(colour("dark")).toBe(bg("brand-theme-dark.json"));
  });

  it("colours the background from the theme mode", () => {
    const colour = (mode: "light" | "dark") =>
      (
        emptyBasemapStyle(mode) as {
          layers: { paint: Record<string, string> }[];
        }
      ).layers[0].paint["background-color"];
    expect(colour("light")).toBe("#ffffff");
    expect(colour("dark")).toBe("#0f0f1f");
  });
});

describe("pickMapRows (#341 — stable rows identity)", () => {
  const handleContent = {
    spec: { layers: [] },
    queryHandle: "qh_abc",
    rowCount: 5,
  } as unknown as GeoBlockContent;
  const inlineContent = {
    spec: { layers: [] },
    rows: [{ a: 1 }],
  } as unknown as GeoBlockContent;

  it("returns the shared EMPTY_ROWS reference for a handle/no-rows content", () => {
    expect(pickMapRows(null, handleContent)).toBe(EMPTY_ROWS);
  });

  it("returns the SAME reference across calls (stable across re-renders)", () => {
    expect(pickMapRows(null, handleContent)).toBe(
      pickMapRows(null, handleContent)
    );
  });

  it("returns a fresh inline delivery's rows when present", () => {
    const fresh = {
      kind: "inline",
      rows: [{ b: 2 }],
    } as unknown as WidgetRefreshResponse;
    expect(pickMapRows(fresh, handleContent)).toEqual([{ b: 2 }]);
  });

  it("returns the content's inline rows when there is no fresh delivery", () => {
    expect(pickMapRows(null, inlineContent)).toEqual([{ a: 1 }]);
  });

  it("falls back to EMPTY_ROWS for a handle-kind fresh delivery with no inline rows", () => {
    const fresh = { kind: "handle" } as unknown as WidgetRefreshResponse;
    expect(pickMapRows(fresh, handleContent)).toBe(EMPTY_ROWS);
  });

  it("EMPTY_ROWS is empty", () => {
    expect(EMPTY_ROWS).toHaveLength(0);
  });
});

describe("isTileBoundGeo (#371 — tile-on-mount decision)", () => {
  const inline = {
    spec: { layers: [] },
    rows: [{ a: 1 }],
  } as unknown as GeoBlockContent;
  const handle = {
    spec: { layers: [] },
    queryHandle: "qh_abc",
  } as unknown as GeoBlockContent;
  const tiledPin = {
    spec: { layers: [] },
    rows: [{ a: 1 }],
    tiled: true,
  } as unknown as GeoBlockContent;

  it("renders inline on mount for a plain inline pin (has ref)", () => {
    expect(isTileBoundGeo(null, inline, true)).toBe(false);
  });

  it("tiles on mount for a live handle block, even without a ref", () => {
    expect(isTileBoundGeo(null, handle, false)).toBe(true);
  });

  it("tiles on mount for a materialized tiled pin when a ref exists", () => {
    expect(isTileBoundGeo(null, tiledPin, true)).toBe(true);
  });

  it("falls back to inline for a tiled pin with no ref (no tile URL)", () => {
    expect(isTileBoundGeo(null, tiledPin, false)).toBe(false);
  });

  it("a fresh handle delivery tiles regardless of persisted content", () => {
    const fresh = { kind: "handle" } as unknown as WidgetRefreshResponse;
    expect(isTileBoundGeo(fresh, inline, true)).toBe(true);
  });

  it("#640: a tiled pin's tiles answer tiles", () => {
    const fresh: WidgetRefreshResponse = { kind: "tiles" };
    expect(isTileBoundGeo(fresh, tiledPin, true)).toBe(true);
  });

  it("a fresh inline delivery renders inline even over a tiled pin", () => {
    const fresh = {
      kind: "inline",
      rows: [{ b: 2 }],
    } as unknown as WidgetRefreshResponse;
    expect(isTileBoundGeo(fresh, tiledPin, true)).toBe(false);
  });
});

// #796: the feature picked from "Features in view" is highlighted on the map.
describe("selected feature paint (#796)", () => {
  // #1320: a hovered feature highlights the same way.
  const SELECTED = [
    "any",
    ["boolean", ["feature-state", "selected"], false],
    ["boolean", ["feature-state", "hover"], false],
  ];
  const paintFor = (
    layer: MapLayer,
    type: string,
    opts: { highlightColor?: string } = {}
  ) =>
    layerToMapLibre(layer, 0, [], { ...opts, colours: COLOURS }).layers.find(
      (l) => l.type === type
    )!.paint;
  const point = (style?: object) =>
    ({
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
      style,
    }) as MapLayer;

  it("grows a selected point and rings it in the highlight colour", () => {
    const paint = paintFor(point({ radius: 8 }), "circle", {
      highlightColor: "#000000",
    });
    expect(paint["circle-radius"]).toEqual(["case", SELECTED, 11, 8]);
    // #1022: every point carries a 1px "other" stroke, its contrast against
    // the basemap.
    expect(paint["circle-stroke-width"]).toEqual(["case", SELECTED, 3, 1]);
    expect(paint["circle-stroke-color"]).toEqual([
      "case",
      SELECTED,
      "#000000",
      COLOURS.other,
    ]);
  });

  // #796 smoke: a white 2px outline only went to 3px white on selection,
  // invisible on a light basemap. The ring now takes the highlight colour.
  it("rings in the highlight colour; a stored outline colour is ignored (#1022)", () => {
    const paint = paintFor(
      point({ outlineColor: "#ffffff", outlineWidth: 2 }),
      "circle",
      { highlightColor: "#000000" }
    );
    expect(paint["circle-stroke-color"]).toEqual([
      "case",
      SELECTED,
      "#000000",
      COLOURS.other,
    ]);
    expect(paint["circle-stroke-width"]).toEqual(["case", SELECTED, 3, 2]);
  });

  it("outlines a selected polygon in the highlight colour", () => {
    const paint = paintFor(
      { kind: "polygons", source: { geometryColumn: "geom" } } as MapLayer,
      "line",
      { highlightColor: "#ffffff" }
    );
    expect(paint["line-width"]).toEqual(["case", SELECTED, 3, 1.5]);
    expect(paint["line-color"]).toEqual([
      "case",
      SELECTED,
      "#ffffff",
      expect.anything(),
    ]);
  });

  it("widens a selected line and keeps its data colour", () => {
    const paint = paintFor(
      {
        kind: "lines",
        source: { geometryColumn: "geom" },
        style: { width: 2, color: "#123456" },
      } as MapLayer,
      "line"
    );
    expect(paint["line-width"]).toEqual(["case", SELECTED, 4, 2]);
    expect(paint["line-color"]).toBe(C0);
  });

  it("grows a data-driven radius by expression", () => {
    const radius = ["get", "size"];
    expect(paintFor(point({ radius }), "circle")["circle-radius"]).toEqual([
      "case",
      SELECTED,
      ["+", radius, 3],
      radius,
    ]);
  });

  it("defaults the highlight to black", () => {
    expect(paintFor(point(), "circle")["circle-stroke-color"]).toEqual([
      "case",
      SELECTED,
      "#000000",
      COLOURS.other,
    ]);
  });
});

// #796 review: MapLibre only accepts a zoom expression as the input of a
// top-level step/interpolate, so an author's expression width is never
// wrapped in the selection `case` (it would fail addLayer and blank the map).
describe("selected paint leaves an expression width alone (#796)", () => {
  const zoomWidth = ["interpolate", ["linear"], ["zoom"], 5, 1, 15, 6];

  it.each([
    [
      "line width",
      {
        kind: "lines",
        source: { geometryColumn: "geom" },
        style: { width: zoomWidth },
      },
      "line",
      "line-width",
    ],
    [
      "polygon outline width",
      {
        kind: "polygons",
        source: { geometryColumn: "geom" },
        style: { outlineWidth: zoomWidth },
      },
      "line",
      "line-width",
    ],
    [
      "point stroke width",
      {
        kind: "points",
        source: { latColumn: "lat", lngColumn: "lng" },
        style: { outlineWidth: zoomWidth },
      },
      "circle",
      "circle-stroke-width",
    ],
    [
      "point radius",
      {
        kind: "points",
        source: { latColumn: "lat", lngColumn: "lng" },
        style: { radius: zoomWidth },
      },
      "circle",
      "circle-radius",
    ],
  ])("keeps a %s expression as authored", (_name, layer, type, prop) => {
    const paint = layerToMapLibre(layer as MapLayer, 0, [], {
      colours: COLOURS,
    }).layers.find((l) => l.type === type)!.paint;
    expect(paint[prop]).toEqual(zoomWidth);
  });
});

// #1022: the web colours categorical and step maps from the theme, so every
// colour is held at 3:1 against the basemap and a saved map follows the
// viewer's theme.
describe("theme colours (#1022)", () => {
  const polygons = (style: object) =>
    ({
      kind: "polygons",
      source: { geometryColumn: "geom" },
      style,
    }) as MapLayer;

  it("colours colorBy.categories in order, with other as the fallback", () => {
    const { expression, legend } = resolveColorBy(
      { column: "klass", categories: ["vacant", "improved", "exempt"] },
      [{ klass: "exempt" }, { klass: "vacant" }],
      COLOURS
    );
    expect(expression).toEqual([
      "match",
      ["get", "klass"],
      "vacant",
      C0,
      "improved",
      C1,
      "exempt",
      C2,
      COLOURS.other,
    ]);
    expect(legend).toMatchObject({
      kind: "swatches",
      column: "klass",
      entries: [
        { label: "vacant", color: C0 },
        { label: "improved", color: C1 },
        { label: "exempt", color: C2 },
      ],
      more: 0,
    });
  });

  it("categories win over stored stops", () => {
    const { expression } = resolveColorBy(
      {
        column: "k",
        categories: ["b", "a"],
        stops: [
          ["a", "#111111"],
          ["b", "#222222"],
        ],
      },
      [],
      COLOURS
    );
    expect((expression as unknown[]).slice(2, 6)).toEqual(["b", C0, "a", C1]);
  });

  it("recolours a pre-#1022 block's hex stops, keeping their order", () => {
    const { expression } = resolveColorBy(
      {
        column: "k",
        stops: [
          ["x", "#4e79a7"],
          ["y", "#f28e2b"],
        ],
      },
      [],
      COLOURS
    );
    expect(expression).toEqual([
      "match",
      ["get", "k"],
      "x",
      C0,
      "y",
      C1,
      COLOURS.other,
    ]);
  });

  it("puts categories past the eighth in other and counts them", () => {
    const categories = Array.from({ length: 11 }, (_, i) => `c${i}`);
    const { expression, legend } = resolveColorBy(
      { column: "k", categories },
      [],
      COLOURS
    );
    const match = expression as unknown[];
    // Only the first eight are matched; the rest fall to `other`.
    expect(match).toHaveLength(2 + 8 * 2 + 1);
    expect(match.at(-1)).toBe(COLOURS.other);
    expect(legend).toMatchObject({ kind: "swatches", more: 3 });
    // #1320: eight coloured entries, then the Other entry.
    expect(legend?.kind === "swatches" && legend.entries).toHaveLength(9);
  });

  it("infers step for numeric categories and colours bands in ascending order", () => {
    const { expression } = resolveColorBy(
      { column: "v", categories: ["300", "10", "20"] },
      [],
      COLOURS
    );
    expect((expression as unknown[])[2]).toEqual([
      "step",
      ["to-number", ["get", "v"], 0],
      C0,
      20,
      C1,
      300,
      C2,
    ]);
  });

  it("bins more than eight numeric values into eight coloured bands (code review)", () => {
    const categories = Array.from({ length: 20 }, (_, i) => String(i * 10));
    const { expression, legend } = resolveColorBy(
      { column: "v", categories },
      [],
      COLOURS
    );
    const step = (expression as unknown[])[2] as unknown[];
    // step(input, base, 7 × [break, colour]): eight bands, no grey band.
    expect(step).toHaveLength(3 + 7 * 2);
    const colours = [step[2], ...step.slice(4).filter((_, i) => i % 2 === 0)];
    expect(colours).toEqual(COLOURS.categorical);
    const breaks = step.slice(3).filter((_, i) => i % 2 === 0) as number[];
    for (let i = 1; i < breaks.length; i++)
      expect(breaks[i]).toBeGreaterThan(breaks[i - 1]);
    expect(legend).toMatchObject({ kind: "swatches", more: 0 });
    expect(legend?.kind === "swatches" && legend.entries[0].label).toBe("0");
  });

  it("makes one breakpoint of values that coerce to the same number (code review)", () => {
    const { expression } = resolveColorBy(
      { column: "v" },
      [{ v: 1 }, { v: "1" }, { v: "1.0" }, { v: 2 }],
      COLOURS
    );
    expect((expression as unknown[])[2]).toEqual([
      "step",
      ["to-number", ["get", "v"], 0],
      C0,
      2,
      C1,
    ]);
  });

  it("ignores an interpolate's own palette and stop colours (adversarial F1)", () => {
    const { legend } = resolveColorBy(
      {
        column: "v",
        scale: "interpolate",
        stops: [
          [0, "#440154"],
          [9, "#fde725"],
        ],
      },
      [],
      COLOURS
    );
    expect(legend).toMatchObject({
      kind: "gradient",
      stops: [
        { value: 0, color: S0 },
        { value: 4.5, color: S1 },
        { value: 9, color: S2 },
      ],
    });
    const viaPalette = resolveColorBy(
      { column: "v", scale: "interpolate", palette: ["#fffff0", "#ffffff"] },
      [{ v: 1 }, { v: 9 }],
      COLOURS
    );
    expect(
      viaPalette.legend?.kind === "gradient" &&
        viaPalette.legend.stops.map((s) => s.color)
    ).toEqual(COLOURS.sequential);
  });

  it("gives each layer without colorBy its own palette colour, by index", () => {
    const point = {
      kind: "points",
      source: { latColumn: "lat", lngColumn: "lng" },
    } as MapLayer;
    const colourOf = (i: number) =>
      layerToMapLibre(point, i, [], { colours: COLOURS }).layers[0].paint[
        "circle-color"
      ];
    expect([colourOf(0), colourOf(1), colourOf(2)]).toEqual([C0, C1, C2]);
    expect(colourOf(8)).toBe(C0);
  });

  it("outlines a polygon in its fill colour, whatever outlineColor says", () => {
    const { layers } = layerToMapLibre(
      polygons({ outlineColor: "#ffffff", color: "#ffff00" }),
      1,
      [],
      { colours: COLOURS }
    );
    const outline = layers.find((l) => l.type === "line")!.paint;
    expect(layers[0].paint["fill-color"]).toBe(C1);
    expect((outline["line-color"] as unknown[])[3]).toBe(C1);
  });

  it("colours a layer with no colorBy and no colour in the first theme colour", () => {
    const { layers } = layerToMapLibre(
      {
        kind: "points",
        source: { latColumn: "lat", lngColumn: "lng" },
      } as MapLayer,
      0,
      [],
      { colours: COLOURS }
    );
    expect(layers[0].paint["circle-color"]).toBe(C0);
  });

  it("outlines polygons at full opacity in the category colour, at least 1.5px", () => {
    const { layers } = layerToMapLibre(
      polygons({ colorBy: { column: "k", categories: ["a"] }, opacity: 0.2 }),
      0,
      [],
      { colours: COLOURS }
    );
    const outline = layers.find((l) => l.type === "line")!.paint;
    const fill = layers.find((l) => l.type === "fill")!.paint;
    expect(outline["line-opacity"]).toBeUndefined();
    expect((outline["line-color"] as unknown[])[3]).toEqual(fill["fill-color"]);
    expect((outline["line-width"] as unknown[])[3]).toBe(1.5);
  });

  it("draws lines at full opacity, whatever the style's opacity", () => {
    const { layers } = layerToMapLibre(
      {
        kind: "lines",
        source: { geometryColumn: "geom" },
        style: { opacity: 0.3, colorBy: { column: "k", categories: ["a"] } },
      } as MapLayer,
      0,
      [],
      { colours: COLOURS }
    );
    expect(layers[0].paint["line-opacity"]).toBeUndefined();
    expect((layers[0].paint["line-color"] as unknown[])[0]).toBe("match");
  });

  it("names the column on every legend", () => {
    const spec = {
      layers: [
        polygons({ colorBy: { column: "zoning", categories: ["r1"] } }),
        polygons({
          colorBy: {
            column: "value",
            scale: "interpolate",
            stops: [
              [0, "#000000"],
              [1, "#ffffff"],
            ],
          },
        }),
      ],
    } as unknown as MapSpec;
    expect(buildLegend(spec, [], COLOURS).map((l) => l.column)).toEqual([
      "zoning",
      "value",
    ]);
  });
});

// #1320: legend entries carry the filter that selects their features, so the
// widget can hide a category or band.
describe("legend filtering (#1320)", () => {
  const swatches = (legend: MapLegend | null) => {
    if (legend?.kind !== "swatches") throw new Error("not swatches");
    return legend;
  };

  it("gives each category entry a key and an equality match", () => {
    const { legend } = resolveColorBy(
      { column: "k", categories: ["a", "b"] },
      [],
      COLOURS
    );
    expect(swatches(legend).entries).toEqual([
      { label: "a", color: C0, key: "=a", match: ["==", ["get", "k"], "a"] },
      { label: "b", color: C1, key: "=b", match: ["==", ["get", "k"], "b"] },
    ]);
  });

  it("ends a long category list with an Other entry for the rest", () => {
    const categories = Array.from({ length: 11 }, (_, i) => `c${i}`);
    const { legend } = resolveColorBy({ column: "k", categories }, [], COLOURS);
    const other = swatches(legend).entries.at(-1)!;
    expect(other).toEqual({
      label: "Other (3 more, listed under Features in view)",
      color: COLOURS.other,
      key: OTHER_LEGEND_KEY,
      match: ["!", ["in", ["get", "k"], ["literal", categories.slice(0, 8)]]],
    });
  });

  // Adversarial walk: a category named like Other's key shared its toggle.
  it("keeps a category named __other or other apart from the Other entry", () => {
    const categories = [
      "__other",
      "other",
      ...Array.from({ length: 9 }, (_, i) => `c${i}`),
    ];
    const { legend } = resolveColorBy({ column: "k", categories }, [], COLOURS);
    const keys = swatches(legend).entries.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys.filter((k) => k === OTHER_LEGEND_KEY)).toHaveLength(1);
  });

  // Adversarial walk: an empty-string category made a nameless button.
  // #1320 code review: two "(empty)" toggles couldn't be told apart.
  it("labels an empty category (empty) and a blank one (blank)", () => {
    const { legend } = resolveColorBy(
      { column: "k", categories: ["", "  ", "a"] },
      [],
      COLOURS
    );
    expect(swatches(legend).entries.map((e) => e.label)).toEqual([
      "(empty)",
      "(blank)",
      "a",
    ]);
    expect(new Set(swatches(legend).entries.map((e) => e.key)).size).toBe(3);
  });

  it("has no Other entry when every category has a colour", () => {
    const { legend } = resolveColorBy(
      { column: "k", categories: ["a"] },
      [],
      COLOURS
    );
    expect(swatches(legend).entries.map((e) => e.key)).toEqual(["=a"]);
  });

  it("bounds each step band by its neighbours", () => {
    const { legend } = resolveColorBy(
      { column: "v", categories: ["10", "20", "300"] },
      [],
      COLOURS
    );
    const num = ["to-number", ["get", "v"], 0];
    expect(swatches(legend).entries.map((e) => e.match)).toEqual([
      ["all", ["has", "v"], ["<", num, 20]],
      ["all", ["has", "v"], [">=", num, 20], ["<", num, 300]],
      ["all", ["has", "v"], [">=", num, 300]],
    ]);
    expect(swatches(legend).entries.map((e) => e.key)).toEqual([
      "=10",
      "=20",
      "=300",
    ]);
  });

  it("legendFilter returns the base filter itself when nothing is hidden", () => {
    const base = ["!", ["has", "_agg"]];
    expect(legendFilter(base, [])).toBe(base);
    expect(legendFilter(undefined, [])).toBeUndefined();
  });

  it("legendFilter excludes hidden entries on a layer with no base filter", () => {
    const a = ["==", ["get", "k"], "a"];
    expect(legendFilter(undefined, [a])).toEqual(["all", ["!", ["any", a]]]);
  });

  it("legendFilter keeps the _agg split alongside the hidden entries", () => {
    const base = ["==", ["get", "_agg"], 1];
    const a = ["==", ["get", "k"], "a"];
    const b = ["==", ["get", "k"], "b"];
    expect(legendFilter(base, [a, b])).toEqual([
      "all",
      base,
      ["!", ["any", a, b]],
    ]);
  });

  it("marks which layers a legend filters, and never a density fill", () => {
    const point = (style?: object) =>
      ({
        kind: "points",
        source: { latColumn: "lat", lngColumn: "lng" },
        style,
      }) as MapLayer;
    const coloured = layerToMapLibre(
      point({ colorBy: { column: "k", categories: ["a"] } }),
      2,
      [],
      { colours: COLOURS, tiled: true }
    ).layers;
    expect(coloured.map((l) => l.metadata)).toEqual([
      { layerIndex: 2, legendFiltered: true },
      { layerIndex: 2, legendFiltered: true },
    ]);
    const density = layerToMapLibre(point(), 1, [], {
      colours: COLOURS,
      tiled: true,
    }).layers;
    expect(density.map((l) => l.metadata)).toEqual([
      { layerIndex: 1, legendFiltered: false },
      { layerIndex: 1, legendFiltered: false },
    ]);
  });

  it("records each legend's layer", () => {
    const spec = {
      layers: [
        { kind: "points", source: { latColumn: "a", lngColumn: "b" } },
        {
          kind: "points",
          source: { latColumn: "a", lngColumn: "b" },
          style: { colorBy: { column: "k", categories: ["x"] } },
        },
      ],
    } as unknown as MapSpec;
    expect(buildLegend(spec, [], COLOURS)).toMatchObject([
      { kind: "swatches", layerIndex: 1 },
    ]);
  });

  it("highlights on hover or selection, leaving zoom widths alone", () => {
    const paint = layerToMapLibre(
      {
        kind: "lines",
        source: { geometryColumn: "g" },
        style: { width: ["interpolate", ["linear"], ["zoom"], 5, 1, 15, 6] },
      } as MapLayer,
      0,
      [],
      { colours: COLOURS }
    ).layers[0].paint;
    expect(paint["line-width"]).toEqual([
      "interpolate",
      ["linear"],
      ["zoom"],
      5,
      1,
      15,
      6,
    ]);
    const point = layerToMapLibre(
      {
        kind: "points",
        source: { latColumn: "lat", lngColumn: "lng" },
      } as MapLayer,
      0,
      [],
      { colours: COLOURS }
    ).layers[0].paint;
    expect(point["circle-radius"]).toEqual([
      "case",
      [
        "any",
        ["boolean", ["feature-state", "selected"], false],
        ["boolean", ["feature-state", "hover"], false],
      ],
      8,
      5,
    ]);
  });
});

// #1320 code review: a refresh can change the legend's entries without a new
// spec, so a hidden choice applies only to entries the legend still has.
describe("pruneHiddenLegend (#1320)", () => {
  const legendOf = (keys: string[], layerIndex = 0): MapLegend => ({
    kind: "swatches",
    layerIndex,
    column: "v",
    entries: keys.map((k) => ({ label: k, color: C0, key: k, match: [] })),
    more: 0,
  });

  it("returns the same object when every hidden key is still an entry", () => {
    const hidden = { 0: ["a"] };
    expect(pruneHiddenLegend([legendOf(["a", "b"])], hidden)).toBe(hidden);
  });

  it("drops keys the legend no longer has", () => {
    expect(
      pruneHiddenLegend([legendOf(["a", "c"])], { 0: ["a", "b"] })
    ).toEqual({ 0: ["a"] });
  });

  it("shows everything again rather than hiding every entry", () => {
    expect(
      pruneHiddenLegend([legendOf(["a", "b"])], { 0: ["a", "b"] })
    ).toEqual({});
  });

  it("drops a layer that no longer has a swatch legend", () => {
    expect(pruneHiddenLegend([legendOf(["a"], 1)], { 0: ["a"] })).toEqual({});
  });
});
