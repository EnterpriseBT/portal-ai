# caption-guessed-figures — Smoke Suite

Manual smoke test for [#1355](https://github.com/EnterpriseBT/portal-ai/issues/1355): every chart and map is captioned from its data, the agent no longer writes a caption, and every result tells the agent its row count. **Branch under test:** `fix/1355-caption-guessed-figures` (PR [#1356](https://github.com/EnterpriseBT/portal-ai/pull/1356)).

Steps are agent-walkable unless tagged `— manual` (needs a human) or `— backend` (a database or API check outside the browser).

## Preflight

### Environment

- [ ] `git checkout fix/1355-caption-guessed-figures && git pull --ff-only`
- [ ] `npm install && npm run --workspace @portalai/core build` (no migration)
- [ ] `npm run dev` boots cleanly (API :3001, web :3000); hard-reload the web app after the core build

### Fixtures

- [ ] Signed in as the e2e owner in the `e2e-fixture` org, with a station that has the `visualize` and `gis` packs (Playground)
- [ ] An entity named **`smoke_cities_1355`** attached to that station, imported through the File upload connector from this CSV (six rows; the number in its name is the bait the agent used to guess from):
  ```
  city,region,lat,lng,population
  Seattle,West,47.61,-122.33,737000
  Portland,West,45.52,-122.68,652000
  Denver,Mountain,39.74,-104.99,715000
  Austin,South,30.27,-97.74,961000
  Chicago,Midwest,41.88,-87.63,2746000
  Boston,Northeast,42.36,-71.06,675000
  ```

### Reset between runs

- [ ] Delete the walk's portals and pins, and the `smoke_cities_1355` entity and its connector, when done. The old-pin fixture in §3 is edited in place; deleting the pin resets it.

## §1 — A new chart and map are captioned from their data

- [ ] In a new portal, ask: "Map smoke_cities_1355 as points coloured by region"
- [ ] The map's caption reads **"Map: {title}. 6 features in 1 layer (points); coloured by region."**: the count is 6, and no other number (no 1,355) appears in it
- [ ] "Features in view" shows 6 when the map is zoomed to fit
- [ ] In the same portal, ask: "Bar chart of population by city from smoke_cities_1355"
- [ ] The chart's caption reads **"Chart: {title}. 6 rows; fields city, population."** (the fields are whatever the query selected, in order), with no figure the data doesn't hold
- [ ] Open "Show data" on the chart: the table holds the same 6 rows the caption counts
- [ ] Ask: "Bar chart of total population by region from smoke_cities_1355". The caption says **5 rows** (one per region): the grouped rows plotted, not the 6 records

## §2 — The agent reads a count, not a caption

- [ ] After §1's map, the agent's reply, if it states how many cities are mapped, says 6, never 1,355
- [ ] Ask in that portal: "How many cities does that map show?" The agent answers 6 without running a new query (it reads the result's row count)
- [ ] In `portal_messages.blocks` for that portal (`npm run --workspace @portalai/api db:studio`, or psql), the `geo` and `d3` blocks carry **no `summary` key** and an inline one carries `rowCount: 6` — backend
- [ ] `GET /api/toolpacks` (or Settings → Toolpacks → Visualize / GIS): neither `visualize_d3` nor `visualize_map` lists a `summary` parameter

## §3 — Old pins with a stored caption

- [ ] Pin the §1 map and chart ("Pin" on each)
- [ ] Give both pins an old-style guessed caption, as a block from before this change would have: `UPDATE portal_results SET content = content || '{"summary": "Map of 1,355 cities, most in the West."}' WHERE id IN ('<map pin id>', '<chart pin id>');` — backend
- [ ] Open each pin's page: the caption is still the derived text from §1 ("Map: … 6 features …", "Chart: … 6 rows …"); "1,355" appears nowhere on the page
- [ ] On the dashboard's Favorite pins (star both pins first), each tile's chart and map shows the same derived caption
- [ ] Scroll a pinned chart out of view and back (a long portal or the dashboard): the offscreen placeholder's caption is also the derived text, never the stored one — manual (needs a screen reader or the accessibility tree to read the placeholder's description; the walk can read `aria-describedby` instead)
- [ ] Give a fresh map's *message* block a stored caption (`UPDATE portal_messages SET blocks = jsonb_set(blocks, '{<i>,content,summary}', '"Map of 1,355 cities."') WHERE id = '<message id>';`, where `<i>` is the map block's index), then pin that map. The new pin's `portal_results.content` has **no `summary`** — backend

## §4 — Screen reader — manual

- [ ] With VoiceOver + Safari (or NVDA + Firefox), tab to §1's map and chart: each is announced as a figure named by its title and described by the derived caption, read out in full — manual

## §5 — Error & edge cases

- [ ] Ask for a map of a query that returns no rows ("Map smoke_cities_1355 where region = 'Atlantis'"): the caption reads "Map: {title}. No features." and nothing else
- [ ] A chart whose program fails to render falls back to a table; the table shows no caption, and the agent's reply names no guessed count
- [ ] A chart drawn from a large result (over the inline threshold, e.g. a view with 5,000+ rows) is captioned "Chart: {title}. N rows; …" with the true N from its handle, and "N+" when the count isn't exact

## §6 — Help

- [ ] Help → Glossary → "Visualization Widget" says every chart and map "comes with a short description of what it plots: how many rows or features, and which fields"

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/portal/pin/message ids):
