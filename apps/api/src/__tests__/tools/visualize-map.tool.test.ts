import { describe, it, expect, jest } from "@jest/globals";

import { SEQUENTIAL_PALETTE } from "@portalai/core/constants";

import { VisualizeMapTool } from "../../tools/visualize-map.tool.js";
import type { VisualizeMapDeps } from "../../tools/visualize-map.tool.js";
import { validatePortalSql } from "../../services/portal-sql-validation.util.js";

// visualize_map composes only resolveSqlDelivery (#164) — no codegen. It is
// injected via build()'s deps seam so the test drives the inline/handle
// branches without a live SQL run.

const validSpec = {
  layers: [{ kind: "points", source: { latColumn: "lat", lngColumn: "lng" } }],
};

const inlineDelivery = {
  kind: "inline" as const,
  result: {
    rows: [
      { lat: 40.7, lng: -111.9, prop_class: "vacant" },
      { lat: 40.8, lng: -111.8, prop_class: "improved" },
    ],
  },
};

const handleEnvelope = {
  queryHandle: "qh-abc",
  rowCount: 5000,
  schema: [{ name: "geom", type: "geometry" }],
  truncated: false,
  samplePeek: [{ geom: { type: "Point", coordinates: [0, 0] } }],
  sql: "SELECT geom FROM parcels",
};
const handleDelivery = { kind: "handle" as const, envelope: handleEnvelope };

type ExecArgs = {
  sql: string;
  spec: Record<string, unknown>;
  title?: string;
  summary?: string;
};

function buildTool(
  deps: VisualizeMapDeps
): (args: ExecArgs) => Promise<Record<string, unknown>> {
  const built = new VisualizeMapTool().build(
    "station-1",
    "org-1",
    "user-1",
    deps
  );
  return (args) =>
    (
      built as unknown as {
        execute: (a: ExecArgs) => Promise<Record<string, unknown>>;
      }
    ).execute(args);
}

describe("VisualizeMapTool.execute (#314)", () => {
  it("inline delivery + valid spec → geo block with inline rows + durable pipeline", async () => {
    const resolveSqlDelivery = jest.fn(async () => inlineDelivery);
    const exec = buildTool({ resolveSqlDelivery: resolveSqlDelivery as never });

    const out = await exec({
      sql: "SELECT lat, lng, prop_class FROM parcels",
      spec: validSpec,
      title: "Parcels",
    });

    expect(out).toMatchObject({ type: "geo", title: "Parcels" });
    // Delivered through the shared sink (default threshold — a higher inline
    // threshold can't be reached under the LLM SQL rowCap and would starve the
    // tile path).
    expect(resolveSqlDelivery).toHaveBeenCalledWith(
      { sql: "SELECT lat, lng, prop_class FROM parcels" },
      expect.anything()
    );
    expect(out.rows).toHaveLength(2);
    // #1355: the agent reads the count from a field, not from a caption.
    expect(out.rowCount).toBe(2);
    expect(out.queryHandle).toBeUndefined();
    // spec is the parsed MapSpec (defaults applied).
    expect((out.spec as { layers: unknown[] }).layers).toHaveLength(1);
    expect((out.spec as { basemap: string }).basemap).toBe("carto-light");
    // The durable pipeline is tile-ready even for an inline lat/lng map: geom
    // is synthesized from the pair so a later refresh/tile (a pin that grows
    // past the inline threshold) has `src.geom` (#520). Inline display rows
    // above come from the original query, so they're unaffected.
    expect(out.pipeline).toEqual({
      // #667: the agent SQL sits on its own lines inside the wrapper.
      sql: 'SELECT _q.*, ST_SetSRID(ST_MakePoint(_q."lng", _q."lat"), 4326) AS geom FROM (\nSELECT lat, lng, prop_class FROM parcels\n) _q',
      stationId: "station-1",
      organizationId: "org-1",
    });
  });

  it("inline + geometryColumn source → geometry re-projected to GeoJSON; pipeline exposes `geom`", async () => {
    // The raw delivery returns geometry as WKB hex (session view exposes a raw
    // geometry type); the display query re-projects it to GeoJSON.
    const rawInline = {
      kind: "inline" as const,
      result: {
        rows: [{ c_geometry: "0101000020E6100000", c_state_name: "alpha" }],
      },
    };
    const resolveSqlDelivery = jest.fn(async () => rawInline);
    // Two query kinds: the DISTINCT-values query (colorBy stops) and the
    // display query (geometry → GeoJSON). Branch on the SQL.
    const sqlQuery = jest.fn(async ({ sql }: { sql: string }) =>
      sql.includes("GROUP BY")
        ? { rows: [{ v: "alpha" }, { v: "beta" }] }
        : {
            rows: [
              {
                _row: {
                  c_geometry: { type: "Point", coordinates: [-111.9, 40.7] },
                  c_state_name: "alpha",
                },
              },
            ],
          }
    );
    const exec = buildTool({
      resolveSqlDelivery: resolveSqlDelivery as never,
      sqlQuery: sqlQuery as never,
    });

    const out = await exec({
      sql: 'SELECT "c_geometry", "c_state_name" FROM "smoke"',
      spec: {
        layers: [
          {
            kind: "points",
            source: { geometryColumn: "c_geometry" },
            style: { colorBy: { column: "c_state_name" } },
          },
        ],
      },
    });

    // Inline rows carry GeoJSON, not WKB hex.
    const rows = out.rows as Array<Record<string, unknown>>;
    expect(rows[0].c_geometry).toEqual({
      type: "Point",
      coordinates: [-111.9, 40.7],
    });
    // The categories were listed server-side (so tile mode colours too),
    // in the GROUP BY's frequency order, with no colours (#1022): the web
    // colours them from the viewer's theme.
    const colorBy = (
      out.spec as {
        layers: Array<{ style: { colorBy: Record<string, unknown> } }>;
      }
    ).layers[0].style.colorBy;
    expect(colorBy.categories).toEqual(["alpha", "beta"]);
    expect(colorBy.stops).toBeUndefined();
    // A display query re-projected the geometry column to GeoJSON.
    const calls = sqlQuery.mock.calls as unknown as Array<[{ sql: string }]>;
    const displaySql = calls
      .map((c) => c[0].sql)
      .find((s) => s.includes("ST_AsGeoJSON"));
    expect(displaySql).toContain('"c_geometry"');
    // The pipeline (tiles + refresh) exposes a raw `geom` column.
    expect((out.pipeline as { sql: string }).sql).toContain("AS geom");
  });

  it("lat/lng layer delivered as a handle synthesizes geom for the tile path (#520)", async () => {
    // A lat/lng map with > INLINE_ROWS_THRESHOLD rows is staged as a handle and
    // rendered via vector tiles. The tile SQL references `src.geom`, so the
    // pipeline must synthesize it from the lat/lng pair — without this every
    // `.mvt` 500s on a missing `geom` column.
    const latLngHandle = {
      kind: "handle" as const,
      envelope: {
        ...handleEnvelope,
        schema: [
          { name: "lat", type: "numeric" },
          { name: "lng", type: "numeric" },
          { name: "prop_class", type: "text" },
        ],
        samplePeek: [{ lat: 40.7, lng: -111.9, prop_class: "vacant" }],
      },
    };
    const resolveSqlDelivery = jest.fn(async () => latLngHandle);
    const exec = buildTool({ resolveSqlDelivery: resolveSqlDelivery as never });

    const out = await exec({
      sql: "SELECT lat, lng, prop_class FROM customers",
      spec: validSpec, // points layer bound to { latColumn: "lat", lngColumn: "lng" }
    });

    const pipelineSql = (out.pipeline as { sql: string }).sql;
    expect(pipelineSql).toContain("ST_MakePoint");
    expect(pipelineSql).toContain("AS geom");
    expect(pipelineSql).toContain('"lng"');
    expect(pipelineSql).toContain('"lat"');
  });

  const rampHandle = (col: string) => ({
    kind: "handle" as const,
    envelope: {
      ...handleEnvelope,
      schema: [
        { name: "geom", type: "geometry" },
        { name: col, type: "numeric" },
      ],
    },
  });

  it("colorBy.scale 'interpolate' → MIN/MAX back-fill into a sequential ramp, no GROUP BY (#336)", async () => {
    const resolveSqlDelivery = jest.fn(async () => rampHandle("mkt"));
    const sqlQuery = jest.fn(async ({ sql }: { sql: string }) => {
      if (/\bMIN\(/i.test(sql)) return { rows: [{ lo: 0, hi: 500 }] };
      throw new Error(`unexpected query: ${sql}`); // no GROUP BY for interpolate
    });
    const exec = buildTool({
      resolveSqlDelivery: resolveSqlDelivery as never,
      sqlQuery: sqlQuery as never,
    });

    const out = await exec({
      sql: 'SELECT "geom", "mkt" FROM "parcels"',
      spec: {
        layers: [
          {
            kind: "polygons",
            source: { geometryColumn: "geom" },
            style: { colorBy: { column: "mkt", scale: "interpolate" } },
          },
        ],
      },
    });

    const stops = (
      out.spec as {
        layers: Array<{
          style: { colorBy: { stops: Array<[number, string]> } };
        }>;
      }
    ).layers[0].style.colorBy.stops;
    // One anchor per sequential-palette stop, ascending across [lo, hi].
    expect(stops.length).toBe(SEQUENTIAL_PALETTE.length);
    expect(stops[0][0]).toBe(0);
    expect(stops[stops.length - 1][0]).toBe(500);
    for (let i = 1; i < stops.length; i++)
      expect(stops[i][0]).toBeGreaterThan(stops[i - 1][0]);
    expect(stops.map((s) => s[1])).toEqual([...SEQUENTIAL_PALETTE]);
    // The categorical distinct-value query was never run.
    const ran = (sqlQuery.mock.calls as Array<[{ sql: string }]>).map(
      (c) => c[0].sql
    );
    expect(ran.some((s) => /GROUP BY/i.test(s))).toBe(false);
  });

  it("colorBy.scale 'interpolate' on a non-numeric / empty column → no stops (falls back to solid)", async () => {
    const resolveSqlDelivery = jest.fn(async () => rampHandle("name"));
    const sqlQuery = jest.fn(async () => ({ rows: [{ lo: null, hi: null }] }));
    const exec = buildTool({
      resolveSqlDelivery: resolveSqlDelivery as never,
      sqlQuery: sqlQuery as never,
    });

    const out = await exec({
      sql: 'SELECT "geom", "name" FROM "parcels"',
      spec: {
        layers: [
          {
            kind: "polygons",
            source: { geometryColumn: "geom" },
            style: { colorBy: { column: "name", scale: "interpolate" } },
          },
        ],
      },
    });

    const cb = (
      out.spec as {
        layers: Array<{ style: { colorBy: { stops?: unknown[] } } }>;
      }
    ).layers[0].style.colorBy;
    expect(cb.stops ?? []).toEqual([]);
  });

  it.each([
    ["stops", { stops: [["vacant", "#4e79a7"]] }],
    ["categories", { categories: ["vacant"] }],
  ])(
    "a colorBy that already has %s isn't back-filled (#1022)",
    async (_k, given) => {
      const sqlQuery = jest.fn(async () => ({ rows: [] }));
      const out = await buildTool({
        resolveSqlDelivery: (async () => inlineDelivery) as never,
        sqlQuery: sqlQuery as never,
      })({
        sql: "SELECT lat, lng, prop_class FROM t",
        spec: {
          layers: [
            {
              kind: "points",
              source: { latColumn: "lat", lngColumn: "lng" },
              style: { colorBy: { column: "prop_class", ...given } },
            },
          ],
        },
      });
      const sent = (
        sqlQuery.mock.calls as unknown as Array<[{ sql: string }]>
      ).map((c) => c[0].sql);
      expect(sent.some((q) => q.includes("GROUP BY"))).toBe(false);
      expect(
        (out.spec as { layers: Array<{ style: { colorBy: object } }> })
          .layers[0].style.colorBy
      ).toEqual({ column: "prop_class", ...given });
    }
  );

  it("handle delivery (large result) → geo block carrying the envelope, no inline rows", async () => {
    const resolveSqlDelivery = jest.fn(async () => handleDelivery);
    const exec = buildTool({ resolveSqlDelivery: resolveSqlDelivery as never });

    const out = await exec({
      sql: "SELECT geom FROM parcels",
      spec: {
        layers: [{ kind: "polygons", source: { geometryColumn: "geom" } }],
      },
    });

    expect(out.type).toBe("geo");
    expect(out.queryHandle).toBe("qh-abc");
    expect(out.rowCount).toBe(5000);
    expect(out.rows).toBeUndefined();
    expect(out.pipeline).toMatchObject({ sql: "SELECT geom FROM parcels" });
    expect(out.title).toBeUndefined();
  });

  it("invalid spec → typed MAP_SPEC_INVALID result, and SQL is never run", async () => {
    const resolveSqlDelivery = jest.fn(async () => inlineDelivery);
    const exec = buildTool({ resolveSqlDelivery: resolveSqlDelivery as never });

    const out = await exec({
      sql: "SELECT 1",
      spec: { layers: [] }, // 0 layers — MapSpecSchema requires ≥1
    });

    expect(out.error).toMatchObject({ code: "MAP_SPEC_INVALID" });
    expect((out.error as { message: string }).message).toBeTruthy();
    // Fail fast before touching the sink.
    expect(resolveSqlDelivery).not.toHaveBeenCalled();
  });

  it.each([
    ["color", "#ffff00"],
    ["color", ["match", ["get", "prop_class"], "vacant", "#ff8a00", "#eeeeee"]],
    ["outlineColor", "#ffffff"],
  ])(
    "a layer style setting %s is refused before any SQL runs (#1022)",
    async (field, value) => {
      const resolveSqlDelivery = jest.fn(async () => inlineDelivery);
      const out = await buildTool({
        resolveSqlDelivery: resolveSqlDelivery as never,
      })({
        sql: "SELECT lat, lng, prop_class FROM t",
        spec: {
          layers: [
            {
              kind: "points",
              source: { latColumn: "lat", lngColumn: "lng" },
            },
            {
              kind: "points",
              source: { latColumn: "lat", lngColumn: "lng" },
              style: { [field]: value },
            },
          ],
        },
      });
      expect(out.error).toMatchObject({ code: "MAP_SPEC_INVALID" });
      const message = (out.error as { message: string }).message;
      expect(message).toContain(`layers.1.style.${field}`);
      expect(message).toContain("colorBy");
      expect(resolveSqlDelivery).not.toHaveBeenCalled();
    }
  );

  it("a spec referencing a column absent from the result → MAP_SPEC_INVALID (row 8)", async () => {
    const resolveSqlDelivery = jest.fn(async () => inlineDelivery);
    const exec = buildTool({ resolveSqlDelivery: resolveSqlDelivery as never });

    const out = await exec({
      sql: "SELECT lat, lng, prop_class FROM parcels",
      spec: {
        layers: [
          {
            kind: "points",
            source: { latColumn: "lat", lngColumn: "lng" },
            style: { colorBy: { column: "zoning" } }, // not in the result
          },
        ],
      },
    });

    expect(out.error).toMatchObject({ code: "MAP_SPEC_INVALID" });
    expect((out.error as { message: string }).message).toContain("zoning");
    // The sink WAS consulted (delivery is needed to know the columns).
    expect(resolveSqlDelivery).toHaveBeenCalled();
  });

  it("invalid spec — a polygons layer bound to a lat/lng source → MAP_SPEC_INVALID", async () => {
    const resolveSqlDelivery = jest.fn(async () => inlineDelivery);
    const exec = buildTool({ resolveSqlDelivery: resolveSqlDelivery as never });

    const out = await exec({
      sql: "SELECT 1",
      spec: {
        layers: [
          { kind: "polygons", source: { latColumn: "lat", lngColumn: "lng" } },
        ],
      },
    });

    expect(out.error).toMatchObject({ code: "MAP_SPEC_INVALID" });
    expect(resolveSqlDelivery).not.toHaveBeenCalled();
  });
});

describe("visualize_map (#667 — commented agent SQL in every wrapper)", () => {
  const expectAllValid = (sqls: string[]) => {
    expect(sqls.length).toBeGreaterThan(0);
    for (const q of sqls) expect(() => validatePortalSql(q)).not.toThrow();
  };

  it("handle path: the MIN/MAX ramp, the fit extent and the stored pipeline all validate", async () => {
    const resolveSqlDelivery = jest.fn(async () => ({
      kind: "handle" as const,
      envelope: {
        ...handleEnvelope,
        schema: [
          { name: "c_geom", type: "geometry" },
          { name: "mkt", type: "numeric" },
        ],
      },
    }));
    const sqlQuery = jest.fn(async ({ sql }: { sql: string }) => {
      if (/\bMIN\(/i.test(sql)) return { rows: [{ lo: 0, hi: 500 }] };
      if (/ST_Extent/i.test(sql))
        return { rows: [{ xmin: 0, ymin: 0, xmax: 1, ymax: 1 }] };
      return { rows: [] };
    });
    const exec = buildTool({
      resolveSqlDelivery: resolveSqlDelivery as never,
      sqlQuery: sqlQuery as never,
    });
    const out = await exec({
      sql: 'SELECT "c_geom", "mkt" FROM "parcels" -- note',
      spec: {
        initialView: "fit",
        layers: [
          {
            kind: "polygons",
            source: { geometryColumn: "c_geom" },
            style: { colorBy: { column: "mkt", scale: "interpolate" } },
          },
        ],
      },
    });
    const sent = (sqlQuery.mock.calls as Array<[{ sql: string }]>).map(
      (c) => c[0].sql
    );
    expect(sent.some((q) => /\bMIN\(/i.test(q))).toBe(true);
    expect(sent.some((q) => /ST_Extent/i.test(q))).toBe(true);
    expectAllValid(sent);
    // The pipeline a pin stores (and tiles later validate) survives too.
    const pipelineSql = (out.pipeline as { sql: string }).sql;
    expect(pipelineSql).toContain("AS geom");
    expect(() => validatePortalSql(pipelineSql)).not.toThrow();
  });

  it("inline path: the categorical stops and the GeoJSON reproject validate", async () => {
    const resolveSqlDelivery = jest.fn(async () => ({
      kind: "inline" as const,
      result: {
        rows: [{ c_geometry: "0101000020E6100000", c_state_name: "alpha" }],
      },
    }));
    const sqlQuery = jest.fn(async ({ sql }: { sql: string }) =>
      sql.includes("GROUP BY")
        ? { rows: [{ v: "alpha" }] }
        : {
            rows: [
              {
                _row: {
                  c_geometry: { type: "Point", coordinates: [0, 0] },
                  c_state_name: "alpha",
                },
              },
            ],
          }
    );
    const exec = buildTool({
      resolveSqlDelivery: resolveSqlDelivery as never,
      sqlQuery: sqlQuery as never,
    });
    await exec({
      sql: 'SELECT "c_geometry", "c_state_name" FROM "smoke" -- note',
      spec: {
        layers: [
          {
            kind: "points",
            source: { geometryColumn: "c_geometry" },
            style: { colorBy: { column: "c_state_name" } },
          },
        ],
      },
    });
    const sent = (sqlQuery.mock.calls as Array<[{ sql: string }]>).map(
      (c) => c[0].sql
    );
    expect(sent.some((q) => q.includes("GROUP BY"))).toBe(true);
    expect(sent.some((q) => q.includes("ST_AsGeoJSON"))).toBe(true);
    expectAllValid(sent);
  });
});

// #801: a visualization's title lands in message and pin content.
describe("VisualizeMapTool input limits", () => {
  const titleIssues = (title: string) =>
    (
      new VisualizeMapTool().schema.safeParse({ sql: "SELECT 1", title }).error
        ?.issues ?? []
    )
      .filter((i) => i.path[0] === "title")
      .map((i) => i.message);

  it("accepts a 120-character title and rejects 121", () => {
    expect(titleIssues("t".repeat(120))).toEqual([]);
    expect(titleIssues("t".repeat(121))).toEqual([
      "Title must be 120 characters or fewer",
    ]);
  });
});

// #796: every map carries an agent-written text alternative.
// #1355: the agent writes no caption; the web describes the map from its data.
describe("VisualizeMapTool has no agent-written summary (#1355)", () => {
  const schema = () => new VisualizeMapTool().schema;

  it("accepts an input without a summary", () => {
    expect(
      schema().safeParse({ sql: "SELECT 1", spec: validSpec }).success
    ).toBe(true);
  });

  it("drops a stray summary instead of refusing the map", async () => {
    const parsed = schema().safeParse({
      sql: "SELECT 1",
      spec: validSpec,
      summary: "1,320 cities.",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("summary");
    const exec = buildTool({
      resolveSqlDelivery: jest.fn(async () => inlineDelivery) as never,
    });
    const inline = await exec({
      sql: "SELECT lat, lng FROM t",
      spec: validSpec,
      summary: "1,320 cities.",
    } as never);
    expect(inline.type).toBe("geo");
    expect(inline).not.toHaveProperty("summary");
  });

  it("puts no summary on the handle block", async () => {
    const exec = buildTool({
      resolveSqlDelivery: jest.fn(async () => handleDelivery) as never,
      sqlQuery: jest.fn(async () => ({ rows: [] })) as never,
    });
    const out = await exec({
      sql: "SELECT geom FROM parcels",
      spec: {
        layers: [{ kind: "polygons", source: { geometryColumn: "geom" } }],
      },
    });
    expect(out.type).toBe("geo");
    expect(out).not.toHaveProperty("summary");
  });

  it("names no summary in its description or input schema", () => {
    const tool = new VisualizeMapTool();
    expect(tool.description).not.toMatch(/summary/i);
    expect(Object.keys(tool.schema.shape)).not.toContain("summary");
  });
});

// #1320: a map's details name its features. The rule lives on the tool, once
// (the agent ignored it in the system prompt while the schema called the
// template optional), and `popup` is described where it sits: on the spec.
describe("VisualizeMapTool popup template (#1320)", () => {
  const tool = new VisualizeMapTool();
  const specDescription = () =>
    (tool.schema.shape.spec as { description?: string }).description ?? "";

  it("asks for a popup.template naming the feature and its colour column", () => {
    expect(tool.description).toContain("`popup.template`");
    expect(tool.description).toMatch(/name or id column/);
    expect(tool.description).toMatch(/colour column/);
    expect(tool.description).toMatch(/unless the user describes/i);
  });

  // #1320 review: one template serves every layer, and a column a layer's
  // rows lack renders as a ⟨placeholder⟩.
  it("keeps a multi-layer map's template to the columns every layer has", () => {
    expect(tool.description).toMatch(/every layer/);
  });

  it("describes popup as a spec field, not a layer field", () => {
    expect(specDescription()).not.toMatch(
      /optional `style` and `popup\.template`/
    );
    expect(specDescription()).toMatch(/a `popup\.template`/);
  });
});
