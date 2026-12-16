import { ROW_INDEX_PROP } from "./map-config.util";
import { popupText } from "./tile-source.util";

/** The parts of a `queryRenderedFeatures` result this list reads. */
export interface QueriedFeature {
  id?: string | number;
  layer: { id: string };
  source: string;
  sourceLayer?: string;
  properties: Record<string, unknown> | null;
  geometry: { type: string; coordinates?: unknown };
}

/** One entry in "Features in view" (#796). */
export interface RenderedFeature {
  key: string;
  layerId: string;
  /** Feature-state target: the feature's source, tile layer and id. */
  source: string;
  sourceLayer?: string;
  featureId?: string | number;
  label: string;
  properties: Record<string, unknown>;
  lngLat: [number, number];
}

export interface CollectOptions {
  /** The spec's popup template, which labels each item when present. */
  template?: string;
  /** Items listed; the rest are counted in `total`. */
  cap: number;
  /** MapLibre layer id → the column its colour encodes, so the label carries
   *  what the colour shows. */
  colorByForLayer?: Record<string, string | undefined>;
  /** Every source is built from the same rows (an inline map, one source
   *  per spec layer), so an item is a row: keyed by its row index, whichever
   *  layer, source or per-layer id drew it (#1358). */
  sharedRows?: boolean;
}

/** Items listed under a map at most (#796). */
export const RENDERED_FEATURE_CAP = 200;

/** Properties a template-less label shows besides the colour's (#1320). */
const DETAIL_FIELDS = 4;

/** djb2 over the sorted entries: a stable key for a feature with no id. */
function stableHash(props: Record<string, unknown>): string {
  const text = JSON.stringify(
    Object.keys(props)
      .sort()
      .map((k) => [k, props[k]])
  );
  let hash = 5381;
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

const isPlain = (v: unknown) =>
  v != null && (typeof v !== "object" || v instanceof Date);

/**
 * A feature's details when the spec has no popup template (#1320): the
 * colour-by column first, then up to four other plain properties whose names
 * don't start with "_" (`_fid`, `_agg`, `_count` are internal), in stored
 * order, as "name: value" joined by ", ". The map's click popup and the
 * "Features in view" label read the same text.
 */
export function featureDetailsText(
  props: Record<string, unknown>,
  colorBy?: string
): string {
  const shown = (k: string, v: unknown) => !k.startsWith("_") && isPlain(v);
  const lead =
    colorBy && shown(colorBy, props[colorBy])
      ? [[colorBy, props[colorBy]] as const]
      : [];
  const rest = Object.entries(props)
    .filter(([k, v]) => k !== colorBy && shown(k, v))
    .slice(0, DETAIL_FIELDS);
  return [...lead, ...rest].map(([k, v]) => `${k}: ${String(v)}`).join(", ");
}

/** Every [lng, lat] pair in a GeoJSON coordinates array, at any depth. */
function* positions(coords: unknown): Generator<[number, number]> {
  if (!Array.isArray(coords)) return;
  if (typeof coords[0] === "number" && typeof coords[1] === "number") {
    yield [coords[0], coords[1]];
    return;
  }
  for (const c of coords) yield* positions(c);
}

function anchorOf(
  geometry: QueriedFeature["geometry"]
): [number, number] | null {
  if (geometry.type === "Point") {
    const [first] = positions(geometry.coordinates);
    return first ?? null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of positions(geometry.coordinates)) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (!Number.isFinite(minX)) return null;
  return [(minX + maxX) / 2, (minY + maxY) / 2];
}

/**
 * A feature's key in "Features in view", which a map click uses too, so the
 * clicked feature's entry is the one selected. With `sharedRows`, a feature
 * carrying its row index ({@link ROW_INDEX_PROP}) is keyed by that row
 * (#1358); otherwise by source, tile layer and id, or a hash of its
 * properties when it has no id.
 */
export function featureListKey(
  f: Pick<QueriedFeature, "id" | "source" | "sourceLayer" | "properties">,
  sharedRows = false
): string {
  const props = f.properties ?? {};
  const row = props[ROW_INDEX_PROP];
  if (sharedRows && typeof row === "number") return `row:${row}`;
  return `${f.source}:${f.sourceLayer ?? ""}:${f.id ?? stableHash(props)}`;
}

/** An item's label: the template or the feature's details, plus what the
 *  colour encodes unless the label already shows that value (a template like
 *  "Segment: {{segment}}" does, #796 smoke). */
function labelFor(
  props: Record<string, unknown>,
  template: string | undefined,
  colorBy: string | undefined
): string {
  let label = template
    ? popupText(template, props)
    : featureDetailsText(props, colorBy);
  const shown = colorBy != null ? props[colorBy] : null;
  if (
    colorBy &&
    shown != null &&
    !label.toLowerCase().includes(String(shown).toLowerCase())
  ) {
    label += `${label ? " · " : ""}${colorBy}: ${String(shown)}`;
  }
  return label || "Feature";
}

/**
 * The features a map is drawing, as a deduplicated, capped list (#796).
 * A polygon draws as a fill and an outline layer, and a tiled feature can
 * appear once per tile it crosses, so items are keyed by source and feature
 * (its id, or a hash of its properties), never by MapLibre layer. With
 * `sharedRows` (#1358) the key is the row's index: an inline map's layers
 * each have their own source over the same rows, with per-layer index ids. The
 * first-queried (topmost) feature is kept as the pick target; a later layer
 * that colours the row lends its colour column to a label that has none.
 * Aggregate bins (`_agg`) are a density summary, not features, and are
 * skipped.
 */
export function collectRenderedFeatures(
  features: QueriedFeature[],
  opts: CollectOptions
): { items: RenderedFeature[]; total: number } {
  const seen = new Map<string, { item?: RenderedFeature; coloured: boolean }>();
  const items: RenderedFeature[] = [];
  let total = 0;
  for (const f of features) {
    const props = f.properties ?? {};
    if ("_agg" in props) continue;
    const key = featureListKey(f, opts.sharedRows);
    const colorBy = opts.colorByForLayer?.[f.layer.id];
    const prior = seen.get(key);
    if (prior) {
      if (prior.item && !prior.coloured && colorBy) {
        prior.item.label = labelFor(props, opts.template, colorBy);
        prior.coloured = true;
      }
      continue;
    }
    total += 1;
    const entry: { item?: RenderedFeature; coloured: boolean } = {
      coloured: colorBy != null,
    };
    seen.set(key, entry);
    if (items.length >= opts.cap) continue;
    const lngLat = anchorOf(f.geometry);
    if (!lngLat) continue;

    entry.item = {
      key,
      layerId: f.layer.id,
      source: f.source,
      sourceLayer: f.sourceLayer,
      featureId: f.id,
      label: labelFor(props, opts.template, colorBy),
      properties: props,
      lngLat,
    };
    items.push(entry.item);
  }
  return { items, total };
}

/** A map view's edges, in degrees. */
export interface ViewBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

/**
 * Whether any feature's extent overlaps the view, aggregate bins aside
 * (#1320). Fed a source's features, drawn or filtered out, so a map that
 * draws nothing can tell hidden legend categories from an empty view.
 */
export function anyFeatureInBounds(
  features: Pick<QueriedFeature, "properties" | "geometry">[],
  bounds: ViewBounds
): boolean {
  for (const f of features) {
    if ("_agg" in (f.properties ?? {})) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of positions(f.geometry.coordinates)) {
      minX = Math.min(minX, x);
      minY = Math.min(minY, y);
      maxX = Math.max(maxX, x);
      maxY = Math.max(maxY, y);
    }
    if (
      minX <= bounds.east &&
      maxX >= bounds.west &&
      minY <= bounds.north &&
      maxY >= bounds.south
    ) {
      return true;
    }
  }
  return false;
}
