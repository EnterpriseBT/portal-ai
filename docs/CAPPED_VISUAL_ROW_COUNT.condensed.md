# A capped chart or map tells the agent it drew 100,001 rows — Condensed design (#1357)

**Issue:** [EnterpriseBT/portal-ai#1357](https://github.com/EnterpriseBT/portal-ai/issues/1357) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** When a chart's or map's query passes the 100,000-row cap, the tool result the agent reads carries the handle's raw `rowCount`: the saved rows plus the one look-ahead row (100,001). The agent repeats it ("rendered on a sample of 100,001") or misreads what was drawn ("covers all 120,000 rows"). #1267 fixed this for tables only. The fix is to give capped charts and maps the same treatment, with wording for what a figure draws. One package: `apps/api`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Capped view for the model | `apps/api/src/services/model-output.util.ts:72` (`cappedHandleView`) | Replaces `rowCount` with `savedRows` and a note; returns null unless `type === "data-table"` |
| Live projection | `model-output.util.ts:100` (`toModelView`) | Applies `cappedHandleView` first; every tool result goes through it via `wrapWithModelOutputCap` |
| Counts and wording | `apps/api/src/services/stored-result.util.ts:76` (`cappedCounts`) | `saved`, `savedText`, `totalText` ("120,000" / "at least …" / "more than …") |
| Chart handle result | `apps/api/src/tools/visualize-d3.tool.ts:216` | `{type: "d3", program, title, pipeline, model, ...delivery.envelope}` (`queryHandle`, `rowCount`, `truncated`, `matchedCount`…) |
| Map handle result | `apps/api/src/tools/visualize-map.tool.ts:341` | `{type: "geo", spec, title, pipeline, ...delivery.envelope}` |
| Replay of earlier turns | `apps/api/src/services/portal.service.ts:1879` (`storedSummary`) | Already describes a capped result through `cappedCounts` ("the first 100,000 of 120,000 rows (capped; …)"), so it's unaffected |

## Decision — extend the capped view to charts and maps

- **Fix in `cappedHandleView`** (chosen): accept `d3` and `geo` handle results as well as `data-table`, and choose the note by type. The chart and map notes share the table's hedge about Show data, which pages on past the saved rows only when it can re-run the query.
  - A chart draws only the saved rows: "This chart draws only the first 100,000 of 120,000 rows. Its Show data table pages through every row, and says so if it can't go past the saved 100,000. Give the total as 120,000, and compute any figure in SQL over the whole result."
  - A map doesn't: a handle map is drawn as tiles that re-run its query over the whole result (`portal-map-tile.service.ts`). Its note says "The map draws the whole result (120,000 features) as tiles while the user pans and zooms; the first 100,000 are saved." followed by the same Show data sentence. (Code review on this branch caught that the first draft said a map draws only the saved features.)
  - The table note is unchanged.
- **Fix in the tools** (rejected): change the envelope each tool returns. `rowCount` is the cap+1 staging probe by contract (`QueryHandleEnvelopeFieldsSchema`), and the web and `streamHandle` read it, so the model view is the right place to change.

The note names the drawn count and the total. That covers both mistakes the walk saw: quoting 100,001, and saying the figure covers every row.

## Plan — 1 slice

**Files**
- Edit: `apps/api/src/services/model-output.util.ts`: `cappedHandleView` accepts `type` `d3` and `geo`; the note is picked per type; the module comment says so.
- New: `release-notes/unreleased/1357-capped-visual-row-count.md`, `kind: fix`: "When a chart or map draws only part of a large result, the assistant now gives the right count of what it drew and the true total."

**Tests**
- Edit: `apps/api/src/__tests__/services/model-output.util.test.ts`, in "toModelView of a capped query handle (#1267)":
  - a capped `d3` result loses `rowCount`, gets `savedRows: 100000`, and gets the chart note ("draws only the first …"); "100,001"/"100001" appear nowhere;
  - a capped `geo` result gets the map note (the whole result drawn as tiles; the saved count for Show data);
  - "at least" and "more than" wording for a chart;
  - an uncapped `d3` handle (`truncated: false`) and an inline `d3` block (`rows`, no `queryHandle`) are unchanged;
  - the table note test stays as it is.
- `cd apps/api && npm run test:unit -- --testPathPattern=model-output`, then `npm run lint && npm run type-check`.

## Smoke (manual, against your dev stack)

Fixture: the e2e org on a tier with `visualize` (`npx portalai org set-tier <orgId> enterprise --env local --yes --json`; set it back after), and the `capped120k` view on Playground.

1. Ask "Scatter plot of every row in capped120k, using its first two numeric columns". The chart's caption reads "120,000 rows" with "This chart draws the first 100,000 of 120,000 rows.". The agent's reply never says 100,001, and never says the chart covers all 120,000 rows.
2. Ask "How many rows does that chart draw, and how many are there?". The answer is 100,000 drawn, of 120,000.
3. Ask "Show capped120k as a table". The table result still gets the #1267 note (its reply says the table pages every row), so tables didn't regress.
4. A capped map — manual: needs coordinate data over 100,000 rows, which the fixture lacks. Covered by the unit test.

## Out of scope

- The envelope's `rowCount` itself (cap+1 by contract; read by the web and streaming).
- The duplicated capped notice in a chart's figure text (found in #1355's smoke; separate if wanted).
- #1358 (multi-layer "Features in view").
