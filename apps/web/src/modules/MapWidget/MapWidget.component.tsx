import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { Alert, Box, CircularProgress, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";
import * as maplibregl from "maplibre-gl";
// maplibre v6 computes its worker URL as
// `new URL("./maplibre-gl-worker.mjs", import.meta.url)` split across two
// internal functions, which Vite's static `new Worker(new URL(…))` detection
// can't see — so the worker chunk was never emitted, and the runtime request
// for `/assets/maplibre-gl-worker.mjs` fell through to the SPA's index.html
// (a non-JS `text/html` MIME → blocked module script), leaving every map
// blank and stuck "Rendering…" in the deployed build (fine in `vite dev`,
// which serves the worker directly). Point maplibre at a Vite-bundled worker:
// `?worker&url` bundles the worker + its shared chunk into one self-contained
// asset and yields the emitted (hashed, correctly-served) URL. Must run before
// the first Map is constructed — module scope is fine (MapWidget is lazy).
import maplibreWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";

maplibregl.setWorkerUrl(maplibreWorkerUrl);

import {
  GeoBlockContentSchema,
  NotKeptContentSchema,
} from "@portalai/core/contracts";
import { WidgetFreshnessBar } from "@portalai/core";
import { partialDataNote, deriveVisualSummary } from "@portalai/core/utils";
import { PartialDataNotice, StatusMessage, THEME_MAP } from "@portalai/core/ui";

import { useAuth } from "../../providers/Auth.provider";
import { useViewerTimeZone } from "../../utils/time-zone.util";
import { resolveApiUrl } from "../../utils/api.util";
import { getInstallBasemap } from "../../utils/runtime-config.util";
import { useWidgetRefresh } from "../../utils/use-widget-refresh.util";
import { StoredResultNoticeUI } from "../../components/StoredResultNotice.component";
import { VisualFigureUI } from "../../components/VisualFigure.component";
import { VisualDataTable } from "../../components/VisualDataTable.component";
import { mapTableColumns } from "./utils/map-table-columns.util";
import { toSummaryInput } from "../../utils/visual-summary-input.util";
import { BasemapUnavailableNoticeUI } from "./BasemapUnavailableNotice.component";
import { MapFeatureListUI } from "./MapFeatureList.component";
import {
  anyFeatureInBounds,
  collectRenderedFeatures,
  featureDetailsText,
  featureListKey,
  RENDERED_FEATURE_CAP,
} from "./utils/rendered-features.util";
import { MapAttributionUI } from "./MapAttribution.component";
import { MapLegendUI } from "./MapLegend.component";
import { toSafeAttributions } from "./utils/attribution.util";
import {
  BASEMAP_LOAD_TIMEOUT_MS,
  EMPTY_ROWS,
  boundsOf,
  emptyBasemapStyle,
  featuresForLayer,
  hiddenMatches,
  isTileBoundGeo,
  layerToMapLibre,
  legendFilter,
  pickMapRows,
  pruneHiddenLegend,
  resolveBasemapStyle,
} from "./utils/map-config.util";
import {
  EMPTY_TILE_STATUS,
  popupText,
  tilePath,
  TILE_SOURCE_LAYER,
  type TileStatus,
} from "./utils/tile-source.util";
import {
  installPortalMapProtocol,
  protocolTileUrl,
  registerTileContext,
  unregisterTileContext,
} from "./utils/tile-protocol.util";

import type { BlockRef } from "@portalai/core";
import type { GeoBlockContent, MapSpec } from "@portalai/core/contracts";
import { type DisplayZone } from "@portalai/core/utils";
import type { InstallBasemap } from "../../utils/runtime-config.util";
import type { AttributionPart } from "./utils/attribution.util";
import type { MapColours, MapLegend } from "./utils/map-config.util";
import type {
  QueriedFeature,
  RenderedFeature,
} from "./utils/rendered-features.util";

const MAP_HEIGHT = 380;

/** Wait after the view moves before announcing the count in view (#796), so
 *  a pan of several steps is announced once. */
const VIEW_ANNOUNCE_DELAY_MS = 500;

/** A feature-state target (#796): MapLibre's `FeatureIdentifier`. */
/** A feature's details to open on the map (#1320). */
interface FeatureDetails {
  target: FeatureTarget | null;
  lngLat: [number, number];
  text: string;
  /** The feature's "Features in view" key, to mark it pressed and to take
   *  focus back when the details close from the keyboard. */
  listKey: string | null;
}

interface FeatureTarget {
  source: string;
  sourceLayer?: string;
  id: string | number;
}

// A stable reference: the map effect depends on `installBasemap`, so an inline
// default would rebuild the map on every render.
const DEFAULT_INSTALL_BASEMAP: InstallBasemap = { mode: "default" };
// Likewise stable: an inline `(p) => p` default re-ran the map effect, and so
// rebuilt the map, on every state change when the prop was omitted.
const IDENTITY_TILE_URL = (path: string): string => path;

// The install basemap is fixed for the page's lifetime (config.js loads before
// the bundle), so it's read once and every widget shares one reference.
let installBasemapOnce: InstallBasemap | undefined;
const readInstallBasemapOnce = (): InstallBasemap =>
  (installBasemapOnce ??= getInstallBasemap());

// ── UI (pure — props only; `mode` and auth are passed in, not read here) ──

export interface MapWidgetUIProps {
  spec: MapSpec;
  /** The viewer's zone, for the freshness cue's full time (#1407). */
  zone?: DisplayZone;
  rows: Record<string, unknown>[];
  mode: "light" | "dark";
  /** The theme's data colours (#1022). The container passes the live
   *  theme's `palette.dataViz`; without them, the brand theme's for `mode`. */
  colours?: MapColours;
  title?: string;
  /** Text alternative (#796), resolved through `deriveVisualSummary`. */
  summary: string;
  /** The data alternative (#796), behind "Show data". The container builds
   *  it; it's offered in every state, an error included. */
  data?: React.ReactNode;
  loading?: boolean;
  error?: string | null;
  /** Real API tile template (`…/{z}/{x}/{y}.mvt`) for a large/handle result;
   *  present ⇒ render through vector tiles instead of inline GeoJSON. */
  tileTemplate?: string | null;
  /** Handle result with no server-addressable ref — can't tile; explain why. */
  largeUnpersisted?: boolean;
  getTileToken?: () => Promise<string | null>;
  resolveTileUrl?: (path: string) => string;
  /** Controlled tile-notice state (tests/stories); otherwise managed live. */
  tileStatus?: TileStatus;
  /** Epoch ms of the last hydration — drives the "Updated X ago" cue (#348). */
  lastUpdatedAt?: number | null;
  /** Controlled tile-rendering state (tests/stories); otherwise managed live
   *  from the map's dataloading/idle events (#352). */
  tilesLoading?: boolean;
  canRefresh?: boolean;
  isRefreshing?: boolean;
  onRefresh?: () => void;
  notRefreshable?: boolean;
  /** The last refresh failed or was rate-limited (#349) — the freshness cue
   *  flips to a degraded chip while the map keeps its last-good data. */
  degraded?: boolean;
  status?: "loading" | "ready" | "error" | "refreshing";
  /** #1212: the map has its rows (or failed), so the gate may measure its
   *  height for the offscreen placeholder. Not while it's still loading. */
  onReady?: () => void;
  /** The install-wide basemap (#910); `custom`/`none` override the spec's.
   *  Pass a stable reference — the map is rebuilt when it changes. */
  installBasemap?: InstallBasemap;
  /** Where "Features in view" sits (#796): under the map (default), or beside
   *  it. The view decides, per the view-owns-layout rule. */
  layout?: "stacked" | "side";
  /** Legend entries hidden when the map first draws (#1320), by spec layer
   *  index; for stories and tests. The user's toggles take over from it. */
  defaultHiddenLegend?: Record<number, string[]>;
}

export const MapWidgetUI: React.FC<MapWidgetUIProps> = ({
  spec,
  zone,
  rows,
  mode,
  colours: coloursProp,
  title,
  summary,
  data,
  loading = false,
  error = null,
  tileTemplate = null,
  largeUnpersisted = false,
  getTileToken,
  resolveTileUrl = IDENTITY_TILE_URL,
  tileStatus,
  lastUpdatedAt = null,
  tilesLoading,
  canRefresh = false,
  isRefreshing = false,
  onRefresh,
  notRefreshable = false,
  degraded = false,
  status = "ready",
  onReady,
  installBasemap = DEFAULT_INSTALL_BASEMAP,
  layout = "stacked",
  defaultHiddenLegend,
}) => {
  const mapRef = useRef<HTMLDivElement>(null);
  // #1212: settled once it isn't loading: its figure has its final shape.
  useEffect(() => {
    if (status !== "loading") onReady?.();
  }, [status, onReady]);
  const colours =
    coloursProp ??
    THEME_MAP[mode === "dark" ? "brand.dark" : "brand"].palette.dataViz;
  // #796: keyboard inspection. The live map, its open popup and highlighted
  // feature, and the list that is the keyboard route into its features.
  const mapInstanceRef = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const selectedTargetRef = useRef<FeatureTarget | null>(null);
  // #1320: the map's click handlers are bound once per map; they reach the
  // current render's details opener through this ref.
  const openDetailsRef = useRef<(details: FeatureDetails) => void>(() => {});
  const featureListRef = useRef<HTMLDivElement>(null);
  // The title names the canvas, but a title change shouldn't rebuild the map.
  const titleRef = useRef(title);
  useEffect(() => {
    titleRef.current = title;
  }, [title]);
  const keysHintId = useId();
  const [inView, setInView] = useState<{
    items: RenderedFeature[];
    total: number;
  }>({ items: [], total: 0 });
  // #1320: with nothing drawn, whether hidden legend categories have features
  // in view, so "Show all categories" is offered only when it would help.
  const [hiddenInView, setHiddenInView] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  // #1320: "Features in view" starts collapsed, like "Show data".
  const [featureListOpen, setFeatureListOpen] = useState(false);
  const [viewAnnouncement, setViewAnnouncement] = useState("");
  // #1320: the legend entries the user hid, per spec layer. They last until
  // the view reloads, and a new spec shows everything again.
  const [hiddenLegend, setHiddenLegend] = useState<
    Readonly<Record<number, readonly string[]>>
  >(() => defaultHiddenLegend ?? {});
  const [hiddenFor, setHiddenFor] = useState(spec);
  if (hiddenFor !== spec) {
    setHiddenFor(spec);
    setHiddenLegend({});
  }
  // The map's layer attach reads the current choice when it (re)builds.
  const hiddenLegendRef = useRef(hiddenLegend);
  // A toggle changes what's in view, so the next settle announces the count.
  const announceNextIdleRef = useRef(false);
  // React's useId() returns colon-wrapped ids (":r0:"); strip to URL-safe chars
  // because ctxId rides in the tile URL authority (`portalmap://<ctxId>/…`),
  // where a colon is invalid and silently breaks tile dispatch.
  const ctxId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const [internalTileStatus, setInternalTileStatus] =
    useState<TileStatus>(EMPTY_TILE_STATUS);
  // A style/expression error thrown by MapLibre at addLayer time (row 9).
  const [renderError, setRenderError] = useState<string | null>(null);
  // Live tile-rendering flag from the map's dataloading/idle events (#352);
  // a controlled prop overrides it for tests/stories.
  const [internalTilesLoading, setInternalTilesLoading] = useState(false);
  // The basemap style failed or timed out and the map fell back to the empty
  // style (#910); the data layers still render.
  const [basemapUnavailable, setBasemapUnavailable] = useState(false);
  // The style's source attributions, reduced to safe text and links (#928).
  const [attributions, setAttributions] = useState<AttributionPart[][]>([]);
  const tiles = tileStatus ?? internalTileStatus;
  const tilesRendering = tilesLoading ?? internalTilesLoading;

  const isTile = tileTemplate != null;

  // #337: a truncated line tile keeps the longest (major) features, not an
  // arbitrary subset — so its notice reads as "most prominent", not "partial".
  const hasLineLayer = spec.layers.some((l) => l.kind === "lines");

  // Pure spec→MapLibre translation (unit-tested in map-config.util.test).
  const {
    layerData,
    mlLayers,
    colorByForLayer,
    legend,
    bounds,
    featureCapNotice,
    hasFeatures,
  } = useMemo(() => {
    const data = spec.layers.map((l, i) => featuresForLayer(l, i, rows));
    const perLayer = spec.layers.map((l, i) => ({
      colorBy: l.style?.colorBy?.column,
      ...layerToMapLibre(l, i, rows, {
        tiled: isTile,
        // #796: the selection ring contrasts with the basemap; #1320: in
        // the theme's text colour, never a literal.
        highlightColor:
          THEME_MAP[mode === "dark" ? "brand.dark" : "brand"].palette.text
            .primary,
        colours,
      }),
    }));
    const layers = perLayer.flatMap((p) => p.layers);
    // #796: what each MapLibre layer's colour encodes, for the list's labels.
    const colorBy = Object.fromEntries(
      perLayer.flatMap((p) => p.layers.map((l) => [l.id, p.colorBy]))
    );
    // Each layer's legend from the pass above (what `buildLegend` returns),
    // so a colorBy is resolved once per render.
    const lg: MapLegend[] = perLayer.flatMap((p) =>
      p.legend ? [p.legend] : []
    );
    const truncated = data.filter((d) => d.truncated);
    const shown = data.reduce((n, d) => n + d.collection.features.length, 0);
    // #1267: the shared partial-data sentence.
    const notice =
      partialDataNote({
        shown,
        matchedCount: truncated.reduce((n, d) => Math.max(n, d.total), 0),
        matchedCountExact: true,
        truncated: truncated.length > 0,
        unit: "features",
        surface: "map",
      }) ?? null;
    return {
      layerData: data,
      mlLayers: layers,
      colorByForLayer: colorBy,
      legend: lg,
      bounds: boundsOf(data.map((d) => d.collection)),
      featureCapNotice: notice,
      hasFeatures: data.some((d) => d.collection.features.length > 0),
    };
  }, [spec, rows, isTile, mode, colours]);

  // #1320: only choices that still name an entry of the current legend.
  const shownHidden = useMemo(
    () => pruneHiddenLegend(legend, hiddenLegend),
    [legend, hiddenLegend]
  );

  const showMap = !error && (isTile || hasFeatures);

  useEffect(() => {
    if (!showMap || mapRef.current == null) return;
    let map: maplibregl.Map | null = null;
    let basemapTimer: ReturnType<typeof setTimeout> | undefined;
    let announceTimer: ReturnType<typeof setTimeout> | undefined;

    if (isTile) {
      installPortalMapProtocol(maplibregl, resolveTileUrl);
      registerTileContext(ctxId, {
        getToken: getTileToken ?? (async () => null),
        onStatus: setInternalTileStatus,
      });
    }

    try {
      map = new maplibregl.Map({
        container: mapRef.current,
        style: resolveBasemapStyle(
          spec.basemap,
          mode,
          installBasemap
        ) as maplibregl.StyleSpecification,
        // #928: MapLibre's control renders source attribution as HTML, and a
        // spec's basemap can be a style its author chose; MapAttributionUI
        // renders it as text instead.
        attributionControl: false,
        // #796: the focusable canvas (MapLibre's own region) is named after
        // the map, and described by the key hint under it.
        locale: {
          "Map.Title": `Map: ${titleRef.current?.trim() || "untitled"}`,
        },
      });
      map.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        "top-right"
      );
      const m = map;
      mapInstanceRef.current = m;
      m.getCanvas().setAttribute("aria-describedby", keysHintId);
      // #352: reflect tile fetch/render activity — busy on dataloading, clear
      // when the map settles (`idle` is the natural debounce).
      m.on("dataloading", () => setInternalTilesLoading(true));
      m.on("idle", () => setInternalTilesLoading(false));
      const template = spec.popup?.template;

      // #796: "Features in view" re-reads what the map draws whenever it
      // settles, and the count is announced once the view stops moving.
      let viewMoved = false;
      // The map's own first fit (fitBounds/jumpTo on load) fires moveend too;
      // only a move after the first settle is the user's, worth announcing.
      let settled = false;
      let inViewKey = "";
      m.on("moveend", () => {
        viewMoved = true;
      });
      m.on("idle", () => {
        if (!settled) {
          settled = true;
          viewMoved = false;
        }
        // A layer MapLibre refused at addLayer can't be queried (it errors).
        const layers = mlLayers.map((l) => l.id).filter((id) => m.getLayer(id));
        const collected = collectRenderedFeatures(
          (layers.length > 0
            ? m.queryRenderedFeatures({ layers })
            : []) as unknown as QueriedFeature[],
          {
            template,
            cap: RENDERED_FEATURE_CAP,
            colorByForLayer,
            // #1358: an inline map's layers each draw the same rows.
            sharedRows: !isTile,
          }
        );
        // Hidden features aren't rendered, so the sources are asked: a
        // feature there in view, with nothing drawn, is one the legend hides.
        const hasHidden = Object.values(hiddenLegendRef.current).some(
          (keys) => keys.length > 0
        );
        let hiddenFeaturesInView = false;
        if (collected.total === 0 && hasHidden) {
          const b = m.getBounds();
          const bounds = {
            west: b.getWest(),
            south: b.getSouth(),
            east: b.getEast(),
            north: b.getNorth(),
          };
          const sources = new Set(
            mlLayers
              .filter((l) => l.metadata.legendFiltered && m.getLayer(l.id))
              .map((l) => l.source)
          );
          hiddenFeaturesInView = [...sources].some((source) =>
            anyFeatureInBounds(
              m.querySourceFeatures(
                source,
                isTile ? { sourceLayer: TILE_SOURCE_LAYER } : undefined
              ) as unknown as QueriedFeature[],
              bounds
            )
          );
        }
        setHiddenInView(hiddenFeaturesInView);
        const key = `${collected.total}|${collected.items.map((i) => i.key).join(",")}`;
        if (key !== inViewKey) {
          inViewKey = key;
          setInView(collected);
        }
        if (viewMoved || announceNextIdleRef.current) {
          viewMoved = false;
          announceNextIdleRef.current = false;
          clearTimeout(announceTimer);
          announceTimer = setTimeout(() => {
            const n = collected.total;
            setViewAnnouncement(
              `${n.toLocaleString("en-US")} ${n === 1 ? "feature" : "features"} in view`
            );
          }, VIEW_ANNOUNCE_DELAY_MS);
        }
      });

      // #910: data layers attach on the first `style.load` — whichever style
      // that is — so they never wait on the basemap. A basemap style that
      // errors (or, for an operator's `custom` server, hasn't loaded within
      // BASEMAP_LOAD_TIMEOUT_MS) is swapped for the empty style, whose
      // `style.load` then runs this. SaaS's `default` CARTO gets no timeout: a
      // slow style there still arrives. Under `none` the style is inline and
      // there is nothing to fall back from.
      let styleLoaded = false;
      let fellBack = false;
      // After the style loads, the basemap can still fail tile by tile (an XYZ
      // template's style is inline, so it always "loads"). Its sources are the
      // ones that aren't ours; once one of their tiles arrives, a later tile
      // error is an edge 404, not an unavailable basemap.
      let basemapTileLoaded = false;
      const dataSources = new Set(
        isTile ? [ctxId] : layerData.map((d) => d.sourceId)
      );
      const isBasemapSource = (id: unknown) =>
        typeof id === "string" && !dataSources.has(id);
      const canFallBack = installBasemap.mode !== "none";
      const fallBack = (reason: unknown) => {
        if (styleLoaded || fellBack) return;
        fellBack = true;
        clearTimeout(basemapTimer);
        console.error("[map] basemap unavailable", reason);
        m.setStyle(emptyBasemapStyle(mode) as maplibregl.StyleSpecification, {
          diff: false,
        });
        setBasemapUnavailable(true);
      };
      // Credit the sources a visible layer draws from, as MapLibre's control
      // did. Re-read when the style changes or a source's metadata arrives (a
      // TileJSON source only knows its attribution once fetched), never per
      // tile: getStyle() serializes the whole style. Set state only when the
      // strings change. An operator's custom basemap keeps its https credit
      // links; any other style (a spec's own URL) gets allow-listed hosts only.
      const anyHttpsLink = installBasemap.mode === "custom";
      let attributionKey = "";
      const updateAttribution = () => {
        const style = m.getStyle();
        const used = new Set(
          (style?.layers ?? [])
            .filter((l) => l.layout?.visibility !== "none")
            .map((l) => ("source" in l ? l.source : undefined))
            .filter((id): id is string => typeof id === "string")
        );
        const strings = [...used].map((id) => m.getSource(id)?.attribution);
        const key = strings.join("\n");
        if (key === attributionKey) return;
        attributionKey = key;
        setAttributions(toSafeAttributions(strings, { anyHttpsLink }));
      };
      m.on("styledata", updateAttribution);
      m.on("sourcedata", (e: { sourceDataType?: string }) => {
        if (
          e?.sourceDataType === "metadata" ||
          e?.sourceDataType === "visibility"
        ) {
          updateAttribution();
        }
      });
      m.on(
        "data",
        (e: { dataType?: string; sourceId?: unknown; tile?: unknown }) => {
          if (
            e?.dataType === "source" &&
            e.tile &&
            isBasemapSource(e.sourceId)
          ) {
            basemapTileLoaded = true;
          }
        }
      );
      // Registering a listener replaces MapLibre's default console logging,
      // so every error is still logged as one.
      m.on("error", (e: { error?: unknown; sourceId?: unknown }) => {
        const reason = e?.error ?? e;
        if (!styleLoaded && canFallBack) {
          fallBack(reason);
          return;
        }
        console.error("[map]", reason);
        if (
          canFallBack &&
          !fellBack &&
          !basemapTileLoaded &&
          isBasemapSource(e?.sourceId)
        ) {
          setBasemapUnavailable(true);
        }
      });
      if (installBasemap.mode === "custom") {
        basemapTimer = setTimeout(
          () =>
            fallBack(
              new Error(
                `basemap style did not load within ${BASEMAP_LOAD_TIMEOUT_MS}ms`
              )
            ),
          BASEMAP_LOAD_TIMEOUT_MS
        );
      }

      // #1320: a (re)built map draws with the hidden legend entries filtered.
      const withLegendFilter = <L extends (typeof mlLayers)[number]>(l: L) => {
        if (!l.metadata.legendFiltered) return l;
        const filter = legendFilter(
          l.filter,
          hiddenMatches(legend, hiddenLegendRef.current, l.metadata.layerIndex)
        );
        return filter ? { ...l, filter } : l;
      };
      // #1320: the feature under the pointer, highlighted like a selection.
      let hovered: FeatureTarget | null = null;
      const setHovered = (next: FeatureTarget | null) => {
        if (
          hovered?.source === next?.source &&
          hovered?.sourceLayer === next?.sourceLayer &&
          hovered?.id === next?.id
        ) {
          return;
        }
        if (hovered) m.removeFeatureState(hovered, "hover");
        hovered = next;
        if (next) m.setFeatureState(next, { hover: true });
      };

      m.once("style.load", () => {
        styleLoaded = true;
        clearTimeout(basemapTimer);
        try {
          if (isTile) {
            m.addSource(ctxId, {
              type: "vector",
              tiles: [protocolTileUrl(ctxId, tileTemplate as string)],
              minzoom: 0,
              maxzoom: 22,
            } as never);
            mlLayers.forEach((l) =>
              m.addLayer({
                ...withLegendFilter(l),
                source: ctxId,
                "source-layer": TILE_SOURCE_LAYER,
              } as never)
            );
            if (typeof spec.initialView === "object") {
              m.jumpTo({
                center: spec.initialView.center,
                zoom: spec.initialView.zoom,
              });
            }
          } else {
            layerData.forEach((d) =>
              m.addSource(d.sourceId, {
                type: "geojson",
                data: d.collection as never,
                // #796: ids let a feature picked from the list be highlighted
                // through feature state.
                generateId: true,
              })
            );
            mlLayers.forEach((l) => m.addLayer(withLegendFilter(l) as never));
            if (bounds)
              m.fitBounds(bounds, { padding: 32, animate: false, maxZoom: 15 });
          }
        } catch (e) {
          // A malformed style/expression MapLibre rejects at addLayer time (row 9).
          setRenderError(e instanceof Error ? e.message : "Invalid map style.");
          return;
        }
        for (const l of mlLayers) {
          m.on("mouseenter", l.id, () => {
            m.getCanvas().style.cursor = "pointer";
          });
          m.on("mouseleave", l.id, () => {
            m.getCanvas().style.cursor = "";
            setHovered(null);
          });
          m.on("mousemove", l.id, (e) => {
            const f = e.features?.[0];
            const props = (f?.properties ?? {}) as Record<string, unknown>;
            const sourceLayer = f?.sourceLayer || undefined;
            setHovered(
              f && f.id != null && !("_agg" in props)
                ? {
                    source: f.source,
                    ...(sourceLayer ? { sourceLayer } : {}),
                    id: f.id,
                  }
                : null
            );
          });
          // #1320: every map shows a clicked feature's details and
          // highlights it, with or without a popup template. An aggregate
          // bin is a density summary, not a feature, so it opens nothing.
          m.on("click", l.id, (e) => {
            const f = e.features?.[0];
            const props = (f?.properties ?? {}) as Record<string, unknown>;
            if (!f || "_agg" in props) return;
            const sourceLayer = f.sourceLayer || undefined;
            openDetailsRef.current({
              target:
                f.id != null
                  ? {
                      source: f.source,
                      ...(sourceLayer ? { sourceLayer } : {}),
                      id: f.id,
                    }
                  : null,
              lngLat: [e.lngLat.lng, e.lngLat.lat],
              // #1016: text, never HTML (record values are untrusted).
              text: template
                ? popupText(template, props)
                : featureDetailsText(props, colorByForLayer[l.id]),
              // The same key the list uses (#1358), so the clicked
              // feature's entry is the one selected.
              listKey:
                f.id != null || !isTile
                  ? featureListKey(f as unknown as QueriedFeature, !isTile)
                  : null,
            });
          });
        }
      });
    } catch {
      // Construction failure (e.g. no WebGL) — chrome still renders.
    }
    return () => {
      clearTimeout(basemapTimer);
      clearTimeout(announceTimer);
      mapInstanceRef.current = null;
      popupRef.current = null;
      selectedTargetRef.current = null;
      setInView({ items: [], total: 0 });
      setHiddenInView(false);
      setSelectedKey(null);
      // Per-map state resets as the map is torn down rather than at the top
      // of the effect (a synchronous setState there cascades renders), so the
      // next map starts with no render error and its basemap presumed fine.
      setRenderError(null);
      setBasemapUnavailable(false);
      setAttributions([]);
      map?.remove();
      if (isTile) unregisterTileContext(ctxId);
    };
  }, [
    showMap,
    isTile,
    spec,
    rows,
    mode,
    tileTemplate,
    ctxId,
    getTileToken,
    resolveTileUrl,
    layerData,
    mlLayers,
    colorByForLayer,
    legend,
    bounds,
    installBasemap,
    keysHintId,
  ]);

  // #1320: hidden legend entries filter the live map's layers; showing them
  // all again restores each layer's own filter.
  useEffect(() => {
    hiddenLegendRef.current = shownHidden;
    const m = mapInstanceRef.current;
    if (!m) return;
    for (const l of mlLayers) {
      if (!l.metadata.legendFiltered || !m.getLayer(l.id)) continue;
      m.setFilter(
        l.id,
        // undefined clears the filter, for a layer with no base filter.
        legendFilter(
          l.filter,
          hiddenMatches(legend, shownHidden, l.metadata.layerIndex)
        ) as never
      );
    }
  }, [shownHidden, mlLayers, legend]);
  const handleLegendToggle = (layerIndex: number, key: string) => {
    announceNextIdleRef.current = true;
    setHiddenLegend(() => {
      const prev = shownHidden;
      const keys = prev[layerIndex] ?? [];
      return {
        ...prev,
        [layerIndex]: keys.includes(key)
          ? keys.filter((k) => k !== key)
          : [...keys, key],
      };
    });
  };

  // #1320: categories are fixed when the map is drawn, so the ones left shown
  // can have no rows; the empty list offers them all back. Focus moves to the
  // legend's first entry, since the offer disappears with the click.
  const hiddenLegendCount = Object.values(shownHidden).reduce(
    (n, keys) => n + keys.length,
    0
  );
  const handleShowAllLegend = () => {
    announceNextIdleRef.current = true;
    setHiddenLegend({});
    featureListRef.current?.parentElement
      ?.querySelector<HTMLElement>('[data-testid="map-widget-legend-entry"]')
      ?.focus();
  };

  // #796: picking a feature from the list opens its details on the map and
  // highlights it; closing the details (Escape included) clears both and
  // returns focus to the list.
  const clearHighlight = () => {
    const target = selectedTargetRef.current;
    selectedTargetRef.current = null;
    if (target) mapInstanceRef.current?.removeFeatureState(target, "selected");
  };
  const focusListItem = (key: string) => {
    const buttons =
      featureListRef.current?.querySelectorAll<HTMLElement>(
        "[data-feature-key]"
      ) ?? [];
    for (const button of buttons) {
      if (button.dataset.featureKey !== key) continue;
      // #1320: a collapsed list's items can't take focus, so its toggle does.
      if (button.closest("[hidden]")) {
        featureListRef.current
          ?.querySelector<HTMLElement>("[data-feature-list-toggle]")
          ?.focus();
      } else {
        button.focus();
      }
    }
  };
  // #1320: a feature's details, from the list or a click on the map, open
  // through one path, so the highlight, the text and the close behaviour
  // can't drift apart.
  const openFeatureDetails = (details: FeatureDetails) => {
    const m = mapInstanceRef.current;
    if (!m) return;
    const previous = popupRef.current;
    popupRef.current = null;
    previous?.remove();
    clearHighlight();
    if (details.target) {
      m.setFeatureState(details.target, { selected: true });
      selectedTargetRef.current = details.target;
    }
    const popup = new maplibregl.Popup().setLngLat(details.lngLat);
    popup.setText(details.text);
    popup.addTo(m);
    // Focus returns to the list only when the details were closed from the
    // keyboard (Escape, or the popup's own close button while focused). A
    // click elsewhere on the map closes them too, and must not pull focus.
    // MapLibre removes the element before "close", so focus is tracked here.
    let focusInside = false;
    let closedFromPopup = false;
    const element = popup.getElement();
    element?.addEventListener("focusin", () => {
      focusInside = true;
    });
    element?.addEventListener("focusout", (event) => {
      if (!element.contains(event.relatedTarget as Node | null)) {
        focusInside = false;
      }
    });
    element?.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        closedFromPopup = true;
        popup.remove();
      }
    });
    element?.addEventListener("click", (event) => {
      const target = event.target as Element | null;
      if (target?.closest(".maplibregl-popup-close-button")) {
        closedFromPopup = true;
      }
    });
    popup.on("close", () => {
      if (popupRef.current !== popup) return;
      popupRef.current = null;
      clearHighlight();
      setSelectedKey(null);
      if (details.listKey && (closedFromPopup || focusInside)) {
        focusListItem(details.listKey);
      }
    });
    popupRef.current = popup;
    setSelectedKey(details.listKey);
  };
  useEffect(() => {
    openDetailsRef.current = openFeatureDetails;
  });
  const handleSelectFeature = (item: RenderedFeature) => {
    const template = spec.popup?.template;
    openFeatureDetails({
      target:
        item.featureId != null
          ? {
              source: item.source,
              ...(item.sourceLayer ? { sourceLayer: item.sourceLayer } : {}),
              id: item.featureId,
            }
          : null,
      lngLat: item.lngLat,
      // #1016: text, never HTML (record values are untrusted).
      text: template ? popupText(template, item.properties) : item.label,
      listKey: item.key,
    });
  };

  // #349: the header is the shared WidgetFreshnessBar — d3, table, and the
  // pin detail view render the identical chrome.
  const header = (
    <WidgetFreshnessBar
      title={title}
      zone={zone}
      lastUpdatedAt={lastUpdatedAt}
      isRefreshing={isRefreshing}
      canRefresh={canRefresh}
      notRefreshable={notRefreshable}
      degraded={degraded}
      status={status}
      refreshLabel="Refresh map"
      onRefresh={onRefresh}
    />
  );

  let body: React.ReactNode;
  const effectiveError = error ?? renderError;
  if (effectiveError) {
    body = (
      <Alert severity="error" data-testid="map-widget-error">
        {effectiveError}
      </Alert>
    );
  } else if (largeUnpersisted) {
    body = (
      <Alert severity="info" data-testid="map-widget-large-unpersisted">
        This result is too large to map inline. Pin it to explore it on a map.
      </Alert>
    );
  } else if (loading) {
    body = (
      <Box
        sx={{
          display: "flex",
          alignItems: "center",
          gap: 1,
          py: 4,
          justifyContent: "center",
        }}
      >
        <CircularProgress size={18} />
        <Typography variant="caption" color="text.secondary">
          Loading map…
        </Typography>
      </Box>
    );
  } else if (!isTile && !hasFeatures) {
    body = (
      <Typography
        variant="body2"
        color="text.secondary"
        data-testid="map-widget-empty"
        sx={{ py: 4, textAlign: "center" }}
      >
        No mappable features in this result.
      </Typography>
    );
  } else {
    body = (
      // Laid out from the theme (#796): the `map-body`, `map-main` and
      // `feature-panel` visual parts, side by side from md up.
      <Box data-visual-part="map-body" data-layout={layout}>
        <Box data-visual-part="map-main">
          <Box sx={{ position: "relative" }}>
            <Box
              ref={mapRef}
              data-testid="map-widget-canvas"
              sx={{
                width: "100%",
                height: MAP_HEIGHT,
                borderRadius: 1,
                overflow: "hidden",
              }}
            />
            {basemapUnavailable ? <BasemapUnavailableNoticeUI /> : null}
            <MapAttributionUI attributions={attributions} />
          </Box>
          {/* #796: the canvas's description (aria-describedby). */}
          <Typography id={keysHintId} variant="caption" color="text.secondary">
            Arrow keys pan, + and − zoom, when the map has focus.
          </Typography>
          {/* #352: tile fetch/render in progress (tile path only). */}
          {isTile && tilesRendering ? (
            <Box
              sx={{ display: "flex", alignItems: "center", gap: 0.5 }}
              data-testid="map-widget-tiles-loading"
            >
              <CircularProgress size={12} />
              <Typography variant="caption" color="text.secondary">
                Rendering…
              </Typography>
            </Box>
          ) : null}
          {/* Visibility of limits — no quiet degradation (#314). */}
          {tiles.timedOut ? (
            <Typography
              variant="caption"
              color="error"
              data-testid="map-widget-tile-timeout"
            >
              A map tile timed out — pan or zoom to retry.
            </Typography>
          ) : null}
          {tiles.unavailable ? (
            <Typography
              variant="caption"
              color="text.secondary"
              data-testid="map-widget-tile-unavailable"
            >
              This pin&apos;s data isn&apos;t available.
            </Typography>
          ) : null}
          {tiles.failed ? (
            <Typography
              variant="caption"
              color="error"
              data-testid="map-widget-tile-failed"
            >
              A map tile failed to load — pan or zoom to retry.
            </Typography>
          ) : null}
          {tiles.busy ? (
            <Typography
              variant="caption"
              color="warning.main"
              data-testid="map-widget-tile-busy"
            >
              Map server is busy — tiles will load when you pan or zoom.
            </Typography>
          ) : null}
          {tiles.rateLimited ? (
            <Typography
              variant="caption"
              color="warning.main"
              data-testid="map-widget-tile-rate-limited"
            >
              Loading map tiles too quickly — tiles will load when you pan or
              zoom.
            </Typography>
          ) : null}
          {tiles.simplified ? (
            <Typography
              variant="caption"
              color="warning.main"
              data-testid="map-widget-simplified"
            >
              Simplified at this zoom — shapes are approximations. Zoom in for
              full detail.
            </Typography>
          ) : null}
          {tiles.aggregated ? (
            <Typography
              variant="caption"
              color="text.secondary"
              data-testid="map-widget-aggregated"
            >
              Dense areas are summarized — zoom in for detail.
            </Typography>
          ) : tiles.truncated ? (
            <Typography
              variant="caption"
              color="text.secondary"
              data-testid="map-widget-tile-truncated"
            >
              {hasLineLayer
                ? "Showing the most prominent features — zoom in for the rest."
                : "Partial at this zoom — zoom in for all features."}
            </Typography>
          ) : null}
          {/* #1267: an inline map's line is reserved, so its notice never
              shifts the map; tiles say what they draw above. */}
          {isTile ? null : (
            <PartialDataNotice
              message={featureCapNotice ?? undefined}
              data-testid="map-widget-cap-notice"
            />
          )}
          <MapLegendUI
            legends={legend}
            hidden={shownHidden}
            onToggle={handleLegendToggle}
          />
        </Box>
        <Box ref={featureListRef} data-visual-part="feature-panel">
          <MapFeatureListUI
            items={inView.items}
            total={inView.total}
            selectedKey={selectedKey}
            onSelect={handleSelectFeature}
            expanded={featureListOpen}
            onToggleExpanded={() => setFeatureListOpen((open) => !open)}
            hiddenCount={hiddenInView ? hiddenLegendCount : 0}
            onShowAll={handleShowAllLegend}
          />
        </Box>
        {/* Mounted with the map so the count is read when it changes. */}
        <StatusMessage message={viewAnnouncement} visuallyHidden />
      </Box>
    );
  }

  return (
    <VisualFigureUI
      kind="map"
      title={title}
      summary={summary}
      header={header}
      data={data}
      testId="map-widget"
    >
      {body}
    </VisualFigureUI>
  );
};

// ── Container ──────────────────────────────────────────────────────────

export interface MapWidgetProps {
  content: GeoBlockContent | unknown;
  blockRef?: BlockRef;
  /** Epoch ms the block was persisted. Not shown: a stored map shows the
   *  time of the read that drew it (#1038). */
  dataUpdatedAt?: number;
  /** #1212: see `MapWidgetUIProps.onReady`. */
  onReady?: () => void;
}

export const MapWidget: React.FC<MapWidgetProps> = ({
  content,
  blockRef,
  onReady,
}) => {
  const zone = useViewerTimeZone();
  const muiTheme = useTheme();
  const mode = muiTheme.palette.mode === "dark" ? "dark" : "light";
  const colours = muiTheme.palette.dataViz;
  const { getToken } = useAuth();
  const installBasemap = readInstallBasemapOnce();

  const parsed = useMemo(
    () => GeoBlockContentSchema.safeParse(content),
    [content]
  );
  const parsedContent = parsed.success ? parsed.data : null;

  const {
    fresh,
    isRefreshing,
    error: refreshError,
    notRefreshable,
    retired,
    allowed: refreshAllowed,
    refresh,
    lastUpdatedAt,
    unavailable,
  } = useWidgetRefresh(blockRef);

  const getTileToken = useMemo(
    () => async () => {
      try {
        return await getToken();
      } catch {
        return null;
      }
    },
    [getToken]
  );

  // #1038: nothing to draw — no recipe (not kept), or the reader lost access.
  if (
    NotKeptContentSchema.safeParse(content).success ||
    (blockRef?.kind === "message" && notRefreshable)
  ) {
    return (
      <StoredResultNoticeUI
        reason={retired ? "retired" : "not-kept"}
        title={parsedContent?.title}
      />
    );
  }
  if (unavailable) {
    return (
      <StoredResultNoticeUI reason="unavailable" title={parsedContent?.title} />
    );
  }

  if (!parsedContent) {
    return (
      <MapWidgetUI
        spec={{ layers: [] } as unknown as MapSpec}
        rows={[]}
        mode={mode}
        colours={colours}
        summary="This map couldn't be read."
        error="Invalid map block content."
        status="error"
        onReady={onReady}
      />
    );
  }

  // A successful refresh's delivery overrides the persisted binding; the spec
  // always comes from the block itself. #371: a materialized pin drops the
  // ephemeral `queryHandle`, so a large pin carries a durable `tiled` marker —
  // `isTileBoundGeo` renders it through the pin's tile endpoint on mount (the
  // full dataset), exactly as a refresh would, rather than the bounded inline
  // snapshot.
  // #1038: a stored message block draws only its live read — never rows or a
  // handle it carries — so before that read it has nothing to draw.
  const awaitingRead = blockRef?.kind === "message" && fresh == null;
  const isHandle =
    !awaitingRead && isTileBoundGeo(fresh, parsedContent, blockRef != null);
  // Stable identity across renders (#341): the old inline `?? []` handed the
  // map-lifecycle effect a new array every unrelated re-render, remounting every
  // map. `pickMapRows` returns existing references only (shared `EMPTY_ROWS` for
  // tiled/handle maps), so a plain call is stable — no memo needed.
  const rows = awaitingRead ? EMPTY_ROWS : pickMapRows(fresh, parsedContent);

  // Large result → vector tiles keyed to the block's own persisted ref.
  const tileTemplate = isHandle ? tilePath(blockRef) : null;

  // #796 / #1355: described from the data the map draws, never a stored
  // agent summary.
  // A tiled map with no envelope (a tiled pin) and a pin before its first
  // delivery have no count to state.
  const handle =
    fresh?.kind === "handle"
      ? fresh
      : !awaitingRead && fresh == null && "queryHandle" in parsedContent
        ? parsedContent
        : null;
  const countKnown =
    handle != null ||
    (!isHandle && !awaitingRead && (fresh != null || blockRef?.kind !== "pin"));
  const summary = deriveVisualSummary(
    toSummaryInput({
      kind: "map",
      title: parsedContent.title,
      spec: parsedContent.spec,
      handle,
      rows: countKnown && !handle ? rows : null,
    })
  );

  // #796: the table reads the map's own data — its handle when it tiles, its
  // rows when inline — without the raw geometry. A tiled pin with no handle
  // draws only from its tile endpoint, so it has no table.
  const tableLabel = `${parsedContent.title?.trim() || "Map"} data`;
  const data = handle ? (
    <VisualDataTable
      key={handle.queryHandle}
      label={tableLabel}
      source={{
        kind: "handle",
        handleId: handle.queryHandle,
        matchedCount: handle.matchedCount,
        matchedCountExact: handle.matchedCountExact,
        truncated: handle.truncated,
        columns: mapTableColumns(parsedContent.spec, handle.schema),
      }}
      onRefresh={refreshAllowed && !notRefreshable ? refresh : undefined}
    />
  ) : countKnown && !isHandle ? (
    <VisualDataTable
      key={lastUpdatedAt ?? "base"}
      label={tableLabel}
      source={{
        kind: "inline",
        rows,
        columns: mapTableColumns(
          parsedContent.spec,
          Object.keys(rows[0] ?? {}).map((name) => ({ name }))
        ),
      }}
    />
  ) : undefined;

  const status: NonNullable<MapWidgetUIProps["status"]> = isRefreshing
    ? "refreshing"
    : refreshError
      ? "error"
      : awaitingRead
        ? "loading"
        : "ready";

  return (
    <MapWidgetUI
      zone={zone}
      spec={parsedContent.spec}
      rows={rows}
      mode={mode}
      colours={colours}
      title={parsedContent.title}
      summary={summary}
      data={data}
      error={refreshError?.message ?? null}
      tileTemplate={tileTemplate}
      largeUnpersisted={isHandle && tileTemplate == null}
      getTileToken={getTileToken}
      resolveTileUrl={resolveApiUrl}
      canRefresh={refreshAllowed && !notRefreshable}
      isRefreshing={isRefreshing}
      onRefresh={refresh}
      notRefreshable={notRefreshable}
      // #349: only when the map still has rows to show — otherwise the failure
      // already replaces the body and the chip would be noise.
      degraded={refreshError != null && rows.length > 0}
      status={status}
      lastUpdatedAt={lastUpdatedAt}
      installBasemap={installBasemap}
      onReady={onReady}
    />
  );
};
