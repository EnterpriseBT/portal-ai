import type { Meta, StoryObj } from "@storybook/react";

import { MapWidgetUI } from "../MapWidget.component";
import { VisualDataTableUI } from "../../../components/VisualDataTable.component";

import type { MapSpec } from "@portalai/core/contracts";

/**
 * Storybook is the real-browser surface where MapLibre actually paints (jsdom
 * mocks it). These stories render `MapWidgetUI` directly with inline data, so
 * they need no SDK, router, or provider — per the Component File Policy.
 */

const meta: Meta<typeof MapWidgetUI> = {
  title: "Modules/MapWidget",
  component: MapWidgetUI,
  parameters: { layout: "padded" },
  args: {
    summary:
      "Parcels by land-use class. Most are residential, with commercial parcels along the main road.",
  },
};
export default meta;

type Story = StoryObj<typeof MapWidgetUI>;

const spec = (layers: unknown[], popup?: { template: string }): MapSpec =>
  ({
    basemap: "carto-light",
    initialView: "fit",
    layers,
    popup,
  }) as unknown as MapSpec;

// A handful of SLC-area parcels as GeoJSON polygons + a class for colouring.
const parcel = (
  lng: number,
  lat: number,
  prop_class: string,
  address: string
) => ({
  geom: {
    type: "Polygon",
    coordinates: [
      [
        [lng, lat],
        [lng + 0.01, lat],
        [lng + 0.01, lat + 0.008],
        [lng, lat + 0.008],
        [lng, lat],
      ],
    ],
  },
  prop_class,
  address,
});

const PARCELS = [
  parcel(-111.9, 40.76, "vacant", "100 S Main"),
  parcel(-111.88, 40.77, "improved", "200 E 200 S"),
  parcel(-111.87, 40.75, "vacant", "300 S State"),
  parcel(-111.91, 40.74, "improved", "400 W 400 S"),
];

const POINTS = [
  { lat: 40.76, lng: -111.9, name: "A" },
  { lat: 40.77, lng: -111.88, name: "B" },
  { lat: 40.75, lng: -111.87, name: "C" },
];

export const PolygonsColoredByClass: Story = {
  args: {
    mode: "light",
    title: "Parcels — coloured by zoning",
    spec: spec(
      [
        {
          kind: "polygons",
          source: { geometryColumn: "geom" },
          style: { colorBy: { column: "prop_class" }, opacity: 0.6 },
        },
      ],
      { template: "{{address}} — {{prop_class}}" }
    ),
    rows: PARCELS,
  },
};

export const HighlightVacantByExpression: Story = {
  args: {
    mode: "light",
    title: "Highlight the vacant ones",
    spec: spec([
      {
        kind: "polygons",
        source: { geometryColumn: "geom" },
        // #1022: colour comes from colorBy and the theme (a literal `color`
        // or `outlineColor` is ignored); the highlight is a wider outline.
        style: {
          colorBy: { column: "prop_class" },
          outlineWidth: ["case", ["==", ["get", "prop_class"], "vacant"], 3, 1],
        },
      },
    ]),
    rows: PARCELS,
  },
};

export const Points: Story = {
  args: {
    mode: "light",
    spec: spec([
      { kind: "points", source: { latColumn: "lat", lngColumn: "lng" } },
    ]),
    rows: POINTS,
  },
};

/** #796: the map's attributes behind "Show data", without raw geometry. */
export const PointsWithData: Story = {
  args: {
    ...Points.args,
    title: "Sites",
    data: (
      <VisualDataTableUI
        label="Sites data"
        columns={Object.keys(POINTS[0] ?? {})}
        rows={POINTS}
      />
    ),
  },
};

export const Dark: Story = {
  args: { ...PolygonsColoredByClass.args, mode: "dark" },
};

/** #910: an install with `BASEMAP_MODE=none` — data on a plain background,
 *  no tile egress, no attribution and no notice. */
export const NoBasemap: Story = {
  args: { ...PolygonsColoredByClass.args, installBasemap: { mode: "none" } },
};

/** #910: an install whose custom style can't be reached (`.invalid` never
 *  resolves) — the data still renders, with the "Basemap unavailable" notice. */
export const BasemapUnavailable: Story = {
  args: {
    ...PolygonsColoredByClass.args,
    installBasemap: {
      mode: "custom",
      styleUrl: "https://tiles.example.invalid/style.json",
      styleUrlDark: null,
      attribution: "",
    },
  },
};

export const Empty: Story = {
  args: {
    mode: "light",
    spec: spec([
      { kind: "points", source: { latColumn: "lat", lngColumn: "lng" } },
    ]),
    rows: [],
  },
};

export const ErrorState: Story = {
  args: {
    mode: "light",
    spec: spec([
      { kind: "points", source: { latColumn: "lat", lngColumn: "lng" } },
    ]),
    rows: [],
    error: "The map failed to render.",
    status: "error",
  },
};

export const LargeResultVectorTiles: Story = {
  args: {
    mode: "light",
    title: "All parcels (vector tiles)",
    spec: spec([{ kind: "polygons", source: { geometryColumn: "geom" } }]),
    rows: [],
    tileTemplate: "/api/portal-map/tiles/pin/demo/{z}/{x}/{y}.mvt",
    getTileToken: async () => null,
    // Drives the persistent "simplified at this zoom" notice.
    tileStatus: {
      simplified: true,
      truncated: false,
      timedOut: false,
      aggregated: false,
      failed: false,
      busy: false,
      rateLimited: false,
      unavailable: false,
    },
  },
};

/** #705: the caller's per-user tile rate limit is spent — a timed pause with
 *  its own notice, never the "failed" one. */
export const TilesRateLimited: Story = {
  args: {
    ...LargeResultVectorTiles.args,
    title: "All parcels (tile rate limit reached)",
    tileStatus: {
      simplified: false,
      truncated: false,
      timedOut: false,
      aggregated: false,
      failed: false,
      busy: false,
      rateLimited: true,
      unavailable: false,
    },
  },
};

/** #1320: hover a parcel to highlight it; click one for its details. With no
 *  popup template the details list the colour's column first. */
export const DetailsWithoutTemplate: Story = {
  args: {
    ...PolygonsColoredByClass.args,
    title: "Parcels — no popup template",
    spec: spec([
      {
        kind: "polygons",
        source: { geometryColumn: "geom" },
        style: { colorBy: { column: "prop_class" } },
      },
    ]),
  },
};

/** #1320: the legend's "vacant" entry starts hidden; press it to show those
 *  parcels again. "improved", the last shown entry, can't be hidden. */
export const LegendWithHiddenCategory: Story = {
  args: {
    ...PolygonsColoredByClass.args,
    defaultHiddenLegend: { 0: ["=vacant"] },
  },
};
