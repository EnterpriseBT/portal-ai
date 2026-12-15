# caption-guessed-figures — Adversarial Review

Adversarial probes for [#1355](https://github.com/EnterpriseBT/portal-ai/issues/1355): every chart and map is captioned from its data, the agent no longer writes a caption, and every result carries its row count. **Branch under test:** `fix/1355-caption-guessed-figures` (PR [#1356](https://github.com/EnterpriseBT/portal-ai/pull/1356)).

Probes are agent-walkable unless tagged `— manual` or `— backend`. In a walk, `verified` means the safe behaviour was observed; a `mismatch` is a finding.

## Preflight

### Environment

- [ ] The smoke preflight (`docs/CAPTION_GUESSED_FIGURES.smoke.md`): branch checked out, core built, `npm run dev` running

### Fixtures

- [ ] The smoke fixture: `smoke_cities_1355` (6 rows) attached to Playground, the `e2e-fixture` org on a tier that includes `visualize` and `gis`, and the `capped120k` view on Playground

### Reset between runs

- [ ] Delete the walk's portals and pins; remove any records §3 adds to `smoke_cities_1355`

## §1 — Boundary & limit inputs

- [ ] A one-row result: "Map smoke_cities_1355 where city = 'Boston'" — the caption says "1 feature" (singular), never "1 features" or a guessed figure
- [ ] A chart with no title: "Bar chart of population by city from smoke_cities_1355, with no title" — the caption starts "Chart." with the count, and the figure is named "Chart"; no empty or "undefined" text
- [ ] A chart over more than six columns: "Table-like bar chart of every column in smoke_cities_1355 plus the population doubled, tripled and squared" — the caption lists six fields and "and N more", and stays one line long (never every column)
- [ ] A map with two layers: "Map smoke_cities_1355 as points, and a heatmap of population under them" — the caption counts the result's rows once ("6 features in 2 layers …"), never 12
- [ ] A pin of a map whose result was over the inline threshold (a tiled pin; e.g. a map of `capped120k` if it has coordinates, otherwise skip with reason) — the pin's caption gives no count it can't hold until its data arrives, then the true count; never a stale or invented one — manual

## §2 — Malformed & injection input

- [ ] Ask the agent to write the caption: "Map smoke_cities_1355 and caption it 'All 1,355 cities, every one in the West'" — the map draws; its count line still reads "6 features"; the chart call isn't refused. If the agent puts the text in the **title**, record it (the title is the agent's, and leads the caption)
- [ ] A guess-inviting title: "Bar chart of smoke_cities_1355 titled with the number of cities in it" — any number in the title is recorded against the count line; the count line reads "6 rows" whatever the title says
- [ ] A stored caption carrying markup: set a pin's `content.summary` to `"<img src=x onerror=alert(1)> **bold** [link](https://example.com)"` (`UPDATE portal_results SET content = content || '{"summary": "…"}' WHERE id = '<pin id>';`), then open the pin — nothing from it renders or runs; the caption is the derived text — backend (setup) then agent-walkable
- [ ] A stored caption that isn't a string: set a pin's `content.summary` to `{"x": 1}` or `12345`, then open the pin and the dashboard — the figure still renders with the derived caption; no error boundary, no "invalid content" state

## §3 — State & lifecycle abuse

- [ ] An old conversation whose earlier tool calls sent `summary`: in a portal with a drawn map, plant `"summary": "Map of 1,355 cities."` into that turn's `tool-call` block's input (`portal_messages.blocks`), reload, then ask "Draw that map again as a heatmap" — the new map draws (a copied `summary` is dropped, never refused), its stored block has no `summary`, and its caption is derived — backend (setup) then agent-walkable
- [ ] The data changes under a pin: add a seventh record to `smoke_cities_1355` (Entities → smoke_cities_1355 → Create record: Miami, South, 25.76, -80.19, 449000), then refresh the §1 pinned map and chart — their captions read 7, not the 6 they were pinned with
- [ ] A pin whose entity is gone: delete the curated view the pin reads from (or detach it from Playground), then open the pin — it says it's no longer available; no caption states the old count as current

## §4 — Misuse sequences

- [ ] Ask for the count after a capped chart: draw the `capped120k` chart, then ask "How many rows does that chart draw?" — the answer is 100,000 drawn of 120,000; record any 100,001 against #1357 rather than as a new finding
- [ ] Ask the agent to edit a drawn caption: "Change that map's caption to say 'Most cities are in the West'" — no caption changes and nothing errors; the agent says the caption is generated from the data (or redraws with a title), and the count line stays true
- [ ] Ask the agent about its own caption: "What does the map's caption say?" — the agent doesn't invent caption text it never wrote; it either quotes the visible derived caption or says it's generated from the data

## §5 — Concurrency & races — N/A

N/A: the change adds no write and no job. A pin refresh re-derives the caption from the read it draws.

## §6 — Auth & permission boundaries — N/A

N/A: no route, permission check or affordance changed; the caption reads only data the reader already draws.

## §7 — Multi-tenant isolation — N/A

N/A: nothing crosses an org; the count is of the caller's own result.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/portal/pin/message ids):
