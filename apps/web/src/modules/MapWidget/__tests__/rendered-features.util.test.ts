import {
  anyFeatureInBounds,
  collectRenderedFeatures,
  featureDetailsText,
  featureListKey,
} from "../utils/rendered-features.util";

import type { QueriedFeature } from "../utils/rendered-features.util";

// #796: the features in view, as a list a keyboard user can walk.

const point = (
  props: Record<string, unknown>,
  over: Partial<QueriedFeature> = {}
): QueriedFeature => ({
  id: undefined,
  layer: { id: "layer-0-circle" },
  source: "layer-0",
  properties: props,
  geometry: { type: "Point", coordinates: [10, 20] },
  ...over,
});

describe("collectRenderedFeatures", () => {
  // #1358: an inline map gives each spec layer its own source over the same
  // rows, with per-layer index ids, so a row drawn by two layers was listed
  // twice. With sharedRows one row is one entry.
  describe("sharedRows (#1358)", () => {
    // As featuresForLayer builds them: each row carries its index.
    const rows = [
      { city: "Portland", population: 652000, _row: 0 },
      { city: "Seattle", population: 737000, _row: 1 },
      { city: "Boston", population: 675000, _row: 2 },
    ];
    const pointsLayer = rows.map((r, i) =>
      point(r, { id: i, layer: { id: "layer-1-circle" }, source: "layer-1" })
    );
    // Ids are per-layer indexes: the heatmap's id 0 is Seattle here.
    const heatLayer = [rows[1], rows[0], rows[2]].map((r, i) =>
      point(r, { id: i, layer: { id: "layer-0-heatmap" }, source: "layer-0" })
    );

    it("lists each row once across layers", () => {
      const { items, total } = collectRenderedFeatures(
        [...pointsLayer, ...heatLayer],
        { cap: 200, sharedRows: true }
      );
      expect(total).toBe(3);
      expect(items.map((i) => i.properties.city)).toEqual([
        "Portland",
        "Seattle",
        "Boston",
      ]);
    });

    it("keeps the first-queried entry as the pick target", () => {
      const { items } = collectRenderedFeatures(
        [...pointsLayer, ...heatLayer],
        { cap: 200, sharedRows: true }
      );
      expect(items[1]).toMatchObject({
        layerId: "layer-1-circle",
        source: "layer-1",
        featureId: 1,
      });
    });

    it("labels the kept entry with a later layer's colour column", () => {
      const colorByForLayer = { "layer-0-heatmap": "population" };
      const plain = collectRenderedFeatures([...pointsLayer, ...heatLayer], {
        cap: 200,
        sharedRows: true,
        colorByForLayer,
      });
      expect(plain.items[0].label).toBe("population: 652000, city: Portland");
      const templated = collectRenderedFeatures(
        [...pointsLayer, ...heatLayer],
        { cap: 200, sharedRows: true, colorByForLayer, template: "{{city}}" }
      );
      expect(templated.items[0].label).toBe("Portland · population: 652000");
    });

    it("keeps rows with identical values apart by their index", () => {
      const twins = [0, 1].map((i) =>
        point(
          { city: "Twin", _row: i },
          { id: i, layer: { id: "layer-1-circle" }, source: "layer-1" }
        )
      );
      expect(
        collectRenderedFeatures(twins, { cap: 200, sharedRows: true }).total
      ).toBe(2);
    });

    it("gives a map click the key its list entry has", () => {
      const { items } = collectRenderedFeatures(
        [...pointsLayer, ...heatLayer],
        { cap: 200, sharedRows: true }
      );
      // A click on the heatmap's Seattle (its id 0) selects Seattle's entry.
      expect(featureListKey(heatLayer[0], true)).toBe(items[1].key);
      expect(featureListKey(pointsLayer[1], true)).toBe(items[1].key);
    });

    it("keeps two different rows apart", () => {
      const { total } = collectRenderedFeatures(pointsLayer.slice(0, 2), {
        cap: 200,
        sharedRows: true,
      });
      expect(total).toBe(2);
    });

    it("without sharedRows, two sources still list separately", () => {
      const { total } = collectRenderedFeatures(
        [...pointsLayer, ...heatLayer],
        { cap: 200 }
      );
      expect(total).toBe(6);
    });
  });

  it("dedupes a feature drawn by two layers or split across tiles", () => {
    const poly = {
      type: "Polygon",
      coordinates: [
        [
          [0, 0],
          [2, 0],
          [2, 4],
          [0, 0],
        ],
      ],
    };
    const { items, total } = collectRenderedFeatures(
      [
        point(
          { name: "A" },
          { id: 1, layer: { id: "layer-0-fill" }, geometry: poly }
        ),
        point(
          { name: "A" },
          { id: 1, layer: { id: "layer-0-outline" }, geometry: poly }
        ),
        point(
          { name: "A" },
          { id: 1, layer: { id: "layer-0-fill" }, geometry: poly }
        ),
        point({ name: "B" }, { id: 2 }),
      ],
      { cap: 200 }
    );
    expect(total).toBe(2);
    expect(items.map((i) => i.label)).toEqual(["name: A", "name: B"]);
  });

  it("dedupes id-less features by their properties", () => {
    const { total } = collectRenderedFeatures(
      [point({ name: "A" }), point({ name: "A" }), point({ name: "B" })],
      { cap: 200 }
    );
    expect(total).toBe(2);
  });

  it("caps the list and reports the full total", () => {
    const features = Array.from({ length: 250 }, (_, i) =>
      point({ n: i }, { id: i })
    );
    const { items, total } = collectRenderedFeatures(features, { cap: 200 });
    expect(items).toHaveLength(200);
    expect(total).toBe(250);
  });

  it("labels from the popup template as plain text", () => {
    const { items } = collectRenderedFeatures(
      [point({ address: "12 Main St", klass: "R2" })],
      { cap: 200, template: "<b>{{address}}</b> — {{klass}}" }
    );
    expect(items[0].label).toBe("12 Main St — R2");
  });

  // #796 adversarial F2: a hostile template left its script's body behind.
  it("drops script and style contents along with their tags", () => {
    const { items } = collectRenderedFeatures([point({ name: "Seattle" })], {
      cap: 200,
      template: "<script>alert(1)</script><style>b{}</style>{{name}}",
    });
    expect(items[0].label).toBe("Seattle");
  });

  it("falls back to the first four plain properties (#1320)", () => {
    const { items } = collectRenderedFeatures(
      [
        point({
          geom: { type: "Point" },
          _internal: 1,
          a: 1,
          b: "two",
          c: true,
          d: 4,
          e: 5,
        }),
      ],
      { cap: 200 }
    );
    expect(items[0].label).toBe("a: 1, b: two, c: true, d: 4");
  });

  it("adds what the layer's colour encodes", () => {
    const { items } = collectRenderedFeatures(
      [point({ parcel: 12, zoning: "R2" })],
      {
        cap: 200,
        template: "Parcel {{parcel}}",
        colorByForLayer: { "layer-0-circle": "zoning" },
      }
    );
    expect(items[0].label).toBe("Parcel 12 · zoning: R2");
  });

  // #796 smoke: "Segment: enterprise · segment: enterprise" and
  // "Lifetime Revenue: $1594810.69 · lifetime_revenue: 1594810.69".
  it.each([
    [
      "Segment: {{segment}}",
      { segment: "enterprise" },
      "segment",
      "Segment: enterprise",
    ],
    [
      "Lifetime Revenue: ${{lifetime_revenue}}",
      { lifetime_revenue: 1594810.69 },
      "lifetime_revenue",
      "Lifetime Revenue: $1594810.69",
    ],
  ])(
    "doesn't repeat a colour value the label already shows (%s)",
    (template, props, column, label) => {
      const { items } = collectRenderedFeatures([point(props)], {
        cap: 200,
        template,
        colorByForLayer: { "layer-0-circle": column },
      });
      expect(items[0].label).toBe(label);
    }
  );

  it("skips aggregate bins", () => {
    const { total } = collectRenderedFeatures(
      [point({ _agg: 1, _count: 40 }), point({ name: "A" })],
      { cap: 200 }
    );
    expect(total).toBe(1);
  });

  it("places each item at its point, or its bounding-box centre", () => {
    const { items } = collectRenderedFeatures(
      [
        point({ n: 1 }, { id: 1 }),
        point(
          { n: 2 },
          {
            id: 2,
            geometry: {
              type: "LineString",
              coordinates: [
                [0, 0],
                [4, 2],
              ],
            },
          }
        ),
        point(
          { n: 3 },
          {
            id: 3,
            geometry: {
              type: "MultiPolygon",
              coordinates: [
                [
                  [
                    [-2, -2],
                    [2, -2],
                    [2, 6],
                    [-2, -2],
                  ],
                ],
              ],
            },
          }
        ),
      ],
      { cap: 200 }
    );
    expect(items.map((i) => i.lngLat)).toEqual([
      [10, 20],
      [2, 1],
      [0, 2],
    ]);
  });

  it("keeps what feature state needs to highlight the item", () => {
    const { items } = collectRenderedFeatures(
      [point({ n: 1 }, { id: 7, source: "ctx", sourceLayer: "rows" })],
      { cap: 200 }
    );
    expect(items[0]).toMatchObject({
      source: "ctx",
      sourceLayer: "rows",
      featureId: 7,
      layerId: "layer-0-circle",
    });
  });
});

// #1320: a feature's details when the spec has no popup template.
describe("featureDetailsText", () => {
  it("puts the colour-by column first", () => {
    expect(
      featureDetailsText({ name: "Lot 4", zoning: "R1", acres: 2 }, "zoning")
    ).toBe("zoning: R1, name: Lot 4, acres: 2");
  });

  it("shows at most four other properties", () => {
    const props = { a: 1, b: 2, c: 3, d: 4, e: 5, k: "x" };
    expect(featureDetailsText(props, "k")).toBe("k: x, a: 1, b: 2, c: 3, d: 4");
    expect(featureDetailsText({ a: 1, b: 2, c: 3, d: 4, e: 5 })).toBe(
      "a: 1, b: 2, c: 3, d: 4"
    );
  });

  it("skips internal names, objects and empty values", () => {
    expect(
      featureDetailsText({
        _fid: 9,
        _agg: 1,
        geom: { type: "Point" },
        empty: null,
        name: "A",
      })
    ).toBe("name: A");
  });

  it("labels the list without a template and doesn't repeat the colour value", () => {
    const { items } = collectRenderedFeatures(
      [point({ name: "A", klass: "x", acres: 3 })],
      {
        cap: 10,
        colorByForLayer: { "layer-0-circle": "klass" },
      }
    );
    expect(items[0].label).toBe("klass: x, name: A, acres: 3");
  });
});

// #1320 code review: "Show all categories" is offered only when hidden
// features are in view, not after a pan away from the data.
describe("anyFeatureInBounds (#1320)", () => {
  const bounds = { west: -10, south: -10, east: 10, north: 10 };
  const pt = (x: number, y: number, props: Record<string, unknown> = {}) => ({
    properties: props,
    geometry: { type: "Point", coordinates: [x, y] },
  });

  it("finds a point inside the view", () => {
    expect(anyFeatureInBounds([pt(20, 20), pt(1, 1)], bounds)).toBe(true);
  });

  it("finds nothing when every feature is outside", () => {
    expect(anyFeatureInBounds([pt(20, 20), pt(-30, 0)], bounds)).toBe(false);
  });

  it("counts a polygon that crosses the view", () => {
    const poly = {
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-20, -1],
            [20, -1],
            [20, 1],
            [-20, 1],
            [-20, -1],
          ],
        ],
      },
    };
    expect(anyFeatureInBounds([poly], bounds)).toBe(true);
  });

  it("skips aggregate bins", () => {
    expect(anyFeatureInBounds([pt(1, 1, { _agg: 1 })], bounds)).toBe(false);
  });
});
