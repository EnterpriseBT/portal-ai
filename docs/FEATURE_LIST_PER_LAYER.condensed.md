# A map with two layers lists every feature twice — Condensed design (#1358)

**Issue:** [EnterpriseBT/portal-ai#1358](https://github.com/EnterpriseBT/portal-ai/issues/1358) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A map drawn from a small result gives each spec layer its own GeoJSON source over the same rows, so "Features in view" lists each row once per layer: 12 entries and "(12)" beside a caption of "6 features in 2 layers". A keyboard or screen-reader user reaches a map's features through this list, so it should list each row once. One package: `apps/web`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| List builder | `apps/web/src/modules/MapWidget/utils/rendered-features.util.ts` (`collectRenderedFeatures`) | Keys an entry by `source:sourceLayer:(id ?? hash of properties)`, so a polygon's fill and outline merge, but two sources don't |
| Inline sources | `utils/map-config.util.ts:127` (`featuresForLayer`), `sourceIdFor(index)` = `layer-<n>` | One source per spec layer, every one built from the same `rows`; a feature's properties are its row |
| Inline ids | `MapWidget.component.tsx:610` (`generateId: true`) | An id is the feature's index in its own layer, so ids don't line up across layers (a row without that layer's geometry is skipped) |
| Tiled map | `MapWidget.component.tsx:589` | One vector source for every layer; features carry tile ids, so the existing key already merges its layers |
| Caller | `MapWidget.component.tsx:403` | `collectRenderedFeatures(m.queryRenderedFeatures({ layers }), { template, cap, colorByForLayer })` |

## Decision — key an inline map's entries by row

- **Chosen:** `featuresForLayer` gives each inline feature its row's index in the result (`_row`, `ROW_INDEX_PROP`; the leading "_" keeps it out of a feature's details). `collectRenderedFeatures` takes a new option, `sharedRows: boolean`. When true (an inline map, where every source is built from the same rows), an entry is keyed by that index, ignoring source and id, so one row is one entry whichever layers draw it. The key comes from one helper, `featureListKey`, which the map's click handler uses too, so a clicked feature selects its entry. The tiled path passes false and keeps today's key. `total` then counts rows, matching the caption.
  - Code review on this branch replaced a first draft that keyed by a hash of the properties: the click handler still built the old key (a clicked feature selected no entry), a 32-bit hash can merge two different rows, and hashing every feature's properties on each pan is slow for polygons.
- **The entry kept** is the first `queryRenderedFeatures` returns, the topmost layer, so a pick highlights the mark the user sees on top. If a later layer for the same row encodes a colour (`colorByForLayer`) and the kept entry's label doesn't show one, its label gains that layer's "column: value", so the list doesn't lose the value the colour shows.
- **Rejected:** keying by id across sources (ids are per-layer indexes and don't line up), and building one source for all layers (a rework of the layer and filter wiring, #1320's legend filters included, for a list bug).


## Plan — 1 slice

**Files**
- Edit: `apps/web/src/modules/MapWidget/utils/map-config.util.ts`: `ROW_INDEX_PROP`, set on each inline feature's properties (a copy of the row).
- Edit: `apps/web/src/modules/MapWidget/utils/rendered-features.util.ts`: `CollectOptions.sharedRows`, `featureListKey`, and the label upgrade; doc comment updated.
- Edit: `apps/web/src/modules/MapWidget/MapWidget.component.tsx`: pass `sharedRows: !isTile`, and build the click's `listKey` with `featureListKey`.
- New: `release-notes/unreleased/1358-feature-list-per-layer.md`, `kind: fix`: "A map with more than one layer now lists each feature once under Features in view."

**Tests**
- Edit: `apps/web/src/modules/MapWidget/__tests__/rendered-features.util.test.ts`:
  - two sources over the same 3 rows with `sharedRows` → 3 items, `total` 3;
  - the kept item is the first queried (its layer, source and id);
  - a later layer with a colorBy adds "c_population: 652000" to the kept label;
  - without `sharedRows`, two sources still list separately (the tiled path's key is unchanged);
  - a polygon's fill and outline still merge;
  - `sharedRows` with two different rows keeps both, and two rows with identical values stay apart by index;
  - `featureListKey` gives a click on either layer the key of the row's entry.
- Edit: `apps/web/src/modules/MapWidget/__tests__/map-config.util.test.ts`: each feature carries its row's index, a skipped row included, and the row itself isn't changed.
- `cd apps/web && npm run test:unit -- --testPathPattern='MapWidget'`, then `npm run lint && npm run type-check`.

## Smoke (manual, against your dev stack)

Fixture: a station with the `gis` pack and a small view with coordinates (the e2e org on enterprise; a 6-row cities CSV with city, region, lat, lng and population, attached to Playground). Remove both after the walk.

1. Ask "Map <view> as points, and a heatmap of population under them". The caption reads "6 features in 2 layers (heatmap, points)", and the "Features in view" heading reads "(6)".
2. Open Show list: 6 entries, one per city, each showing its population (from the heatmap's colour column).
3. Pick an entry: its point is highlighted and its details open. Click a point on the map: its entry in the list is selected.
4. A single-layer map still lists 6 entries, and a polygon map still lists each polygon once (fill and outline merge).

## Out of scope

- Highlighting a picked row in every layer that draws it (the top layer's mark is highlighted, as today).
- Tiled maps, whose single source already merges layers.
