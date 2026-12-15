# interactive-charts-maps — Smoke Suite

Manual smoke test for [#1320](https://github.com/EnterpriseBT/portal-ai/issues/1320). It covers charts and maps being interactive by default:
- **Charts** (`visualize_d3` codegen) get tooltips on hover and focus, roving keyboard focus, highlighting and legend toggles.
- **Maps** get hover highlighting, click details with or without a template, and legend filtering with an Other entry.

**Branch under test:** `feat/1320-interactive-charts-maps` (PR [#1342](https://github.com/EnterpriseBT/portal-ai/pull/1342)).

Run **§Preflight** once. After that, each section is independent. Steps tagged `— manual` need a human; the rest can be walked by `/smoke-walk`. Charts are model-written, so a chart step checks what the generated program does in the browser, not the prompt text.

---

## Preflight

### Environment

- [ ] `git checkout feat/1320-interactive-charts-maps && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. The theme gained the legend-toggle rule, and the dev servers run core's built dist. No migration and no seed change.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).
- [ ] Hard-reload the web app after the core build, so the legend rule is served.

### Fixtures

- [ ] The `e2e-fixture` org is seeded (`npm run --workspace @portalai/e2e e2e:seed`, which grants every toolpack). Sign in as its owner.
- [ ] A station in that org with the **visualize**, **gis** and **data_query** toolpacks.
- [ ] Import this CSV into the station as a file-upload connector named **"Smoke cities 1320"**: one entity, `lat`/`lng` mapped to latitude/longitude, `region` a text column and `population` a number.
  ```csv
  city,region,lat,lng,population,founded
  Seattle,West,47.61,-122.33,737015,1851
  Portland,West,45.52,-122.68,652503,1845
  Denver,Mountain,39.74,-104.99,715522,1858
  Salt Lake City,Mountain,40.76,-111.89,200133,1847
  Chicago,Midwest,41.88,-87.63,2746388,1833
  Minneapolis,Midwest,44.98,-93.27,429954,1867
  Boston,Northeast,42.36,-71.06,675647,1630
  New York,Northeast,40.71,-74.01,8804190,1624
  Atlanta,South,33.75,-84.39,498715,1837
  Miami,South,25.76,-80.19,442241,1825
  Dallas,Texas,32.78,-96.80,1304379,1841
  Houston,Texas,29.76,-95.37,2304580,1837
  Phoenix,Desert,33.45,-112.07,1608139,1881
  Las Vegas,Desert,36.17,-115.14,641903,1905
  Anchorage,Alaska,61.22,-149.90,291247,1914
  Honolulu,Pacific,21.31,-157.86,350964,1850
  San Diego,California,32.72,-117.16,1386932,1769
  San Francisco,California,37.77,-122.42,873965,1776
  ```
  There are 10 regions, so a map coloured by region has 8 coloured entries plus an Other entry.

### Reset between runs

- [ ] Legend choices reset on reload. Delete the "Smoke cities 1320" connector when finished.

---

## §1 — Charts are interactive by default (plan slices 1–2)

Ask each prompt in a new portal on the station. The prompts don't mention interactivity.

- [ ] Prompt: **"Chart total population by region as a bar chart."** A chart renders, not a table. Note whether it fell back to a table ("Couldn't generate the visualization…").
- [ ] Hover a bar. A tooltip inside the chart shows its region and population, and the bar is outlined, or the other bars are dimmed.
- [ ] Move the pointer from the bar onto the tooltip. The tooltip stays open. Move off it, and it closes. — manual
- [ ] Tab into the chart. One bar takes focus with a visible focus indicator, and its tooltip shows. ArrowRight and ArrowLeft move between bars, Home and End jump to the first and last, and the tooltip follows. Escape hides the tooltip. — manual
- [ ] With a screen reader on, a focused bar is announced with its values (its `aria-label`, e.g. "West: 1389518"). — manual
- [ ] Prompt: **"Line chart of population by founding year, one line per region for West, Mountain and Midwest."** The legend's series entries are buttons. Press "Mountain": its line disappears, the button reads not pressed, and the y-axis rescales. Press it again to restore it.
- [ ] Hide every series but one. The last series' button can't be activated (it's `aria-disabled`).
- [ ] Prompt: **"Bar chart of population by region, with no tooltips or hover effects."** The chart has no tooltip on hover. The user's interactivity wins over the default.
- [ ] Prompt: **"Chart population by founding year and let me zoom into a range of years."** The chart offers zoom or brushing over the years.

## §2 — Codegen retry rate (spec decision 8: a visible rise blocks merge) — manual

The existing logs record only colour rejections (`visualize_d3 colour literal rejected`, with `attempt`). They don't record syntax-error retries or which attempt succeeded. This step therefore measures what's observable: the table-fallback rate and the colour rejections.

- [ ] Before the run, note the API log's line count. Run the five chart prompts in §1, plus five of your own over the cities data, on this branch.
- [ ] Count the table fallbacks (`Couldn't generate the visualization…`) out of the 10, and the `visualize_d3 colour literal rejected` lines.
- [ ] Repeat the same 10 prompts on `main` (`git checkout main`, restart the API).
- [ ] Record both counts below. A visibly higher fallback count, or more colour rejections, on this branch blocks merge.
  - this branch: fallbacks __ / 10, colour rejections __
  - main: fallbacks __ / 10, colour rejections __

## §3 — Map details and highlighting (plan slices 3–4)

- [ ] Prompt: **"Map the cities as points coloured by region."** A map renders with a legend headed "Colour: region".
- [ ] Hover a point. It grows and takes a ring in the theme's text colour (dark on the light theme). Move to another point: the first loses its ring. — manual
- [ ] Click a point. A popup shows its details as text. With the agent's popup template (the Mapping guidance asks for one), it names the city and region. The point stays highlighted until the popup closes.
- [ ] Ask the agent to redraw the map **"without any popup text"**, or open the `MapWidget` story `DetailsWithoutTemplate`. A click shows the colour column first, then up to four other properties, e.g. "region: West, city: Seattle, lat: 47.61, lng: -122.33, population: 737015".
- [ ] "Features in view (18)" starts collapsed: its heading shows the count, and a "Show list" button (`aria-expanded="false"`) sits under it. Press it by mouse, then by Enter and Space. The list opens and closes, and the button reads "Hide list" while open. (Added when the ticket was amended during the adversarial phase.)
- [ ] "Features in view" labels read the same text, and picking an item opens the same popup.
- [ ] Switch to Brand Dark. The hover and selection ring is light on the dark map. — manual

## §4 — Map legend filtering (plan slice 5)

On the §3 map:

- [ ] The legend lists 8 regions plus **"Other (2 more, listed under Features in view)"**, each a button.
- [ ] Press "West". Seattle and Portland disappear from the map, the button reads not pressed (struck through, faded swatch), and "Features in view" drops them, announcing the new count ("16 features in view").
- [ ] Press "Other". The two uncoloured regions' cities disappear. Press it again to restore them.
- [ ] Press "West" again. Seattle and Portland return.
- [ ] Hide every entry but one. The last shown entry is `aria-disabled`, says "At least one category stays shown" on hover or focus, and a press does nothing.
- [ ] Toggle an entry with Tab plus Enter, and with Space. The map updates the same way.
- [ ] Hide an entry, then press the map's **Refresh**. The legend keeps or drops the choice for entries that still exist, and the map is never blank.
- [ ] Reload the page. Every entry is shown again.
- [ ] Prompt: **"Map the cities coloured by population as a smooth gradient."** The gradient legend shows its range, with no toggle buttons.

## §5 — Help and release note

- [ ] Help → Glossary: "Visualization Widget" mentions hovering or tabbing through a chart and its legend toggles. "Map Visualization" mentions highlighting under the pointer and hiding categories from the legend.
- [ ] `release-notes/unreleased/1320-interactive-charts-maps.md` reads as the user-facing summary (`kind: update`).

## §6 — Error & edge cases

- [ ] A stored chart from before this branch (any pinned chart) still renders unchanged. Stored programs aren't regenerated.
- [ ] A map coloured by a column with at most 8 values has no Other entry.
- [ ] Clicking a cluster of points while zoomed out opens no popup when the layer shows aggregate bins (only on a tiled map of a large result). — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/station/portal ids):
