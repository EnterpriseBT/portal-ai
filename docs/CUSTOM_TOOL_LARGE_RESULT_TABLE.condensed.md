# Show a custom tool's large result as a table — Condensed design (#1321)

**Issue:** [EnterpriseBT/portal-ai#1321](https://github.com/EnterpriseBT/portal-ai/issues/1321) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A custom tool declared `production: { kind: "rows", onLarge: "handle" }` can stage a large result and return `{ resultHandle }`. The handle is staged and readable, but the portal draws no table for it: the stored message holds only a `tool-result` block, while the agent says "the table streams above". So a custom toolpack's large row set can't be seen, and #1305's saved-copy search notice has no screen that reaches it. API only (`apps/api`).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Display routing | `apps/api/src/services/portal.service.ts:702` (`resolveDisplayBlock`) | reads `ALL_TOOL_CAPABILITIES[toolName]?.resultKind`, which holds built-in tools only; a custom tool's is `undefined` |
| Data-table arm | `portal.service.ts:782` | `resultKind === "data-table" \|\| toolResult?.type === "data-table"`; a result with a `queryHandle` becomes a handle `data-table` block, which the web renders through TableWidget |
| Built-in handles | `apps/api/src/tools/result-sink.ts:96` (`HandleResult`) | a built-in tool's staged handle is tagged `type: "data-table"`, so it routes without a capability lookup |
| Custom staged handle | `apps/api/src/tools/webhook.tool.ts:331` (`resolveStagedResult`) | returns `{ queryHandle, rowCount, schema, truncated, samplePeek }` with **no** `type`, so neither branch matches |
| Contract | `docs/CUSTOM_TOOLPACK_INTEGRATION.md` → `capability` | `scalar` ⇒ `production.kind: "value"`; only a `rows` production with `onLarge: "handle"` earns the write grant that stages a handle |

## Decision — where the table is decided

- **A. Tag the staged envelope** in `resolveStagedResult` as `type: "data-table"`, as `result-sink.ts` does for built-in handles. One file; the existing data-table arm takes it from there, the live stream and the stored message alike.
- **B. Resolve custom capabilities in `resolveDisplayBlock`.** It's a pure function keyed by tool name and is also used when replaying stored messages (`portal.service.ts:1824`) and by `portal-results.router.ts`. All three would need the station's custom toolpacks threaded in.

**Decision: A.** A staged handle is always a row set: only a `rows` production stages one, and the contract forbids `scalar` there. A table is the one block that can show a handle; a `d3` or `geo` block needs a program the webhook didn't send. B is a larger change for no difference in this case.

## Plan — one slice

**Files**
- Edit: `apps/api/src/tools/webhook.tool.ts`: `resolveStagedResult` returns `type: "data-table"` with the envelope.
- Edit: `docs/CUSTOM_TOOLPACK_INTEGRATION.md`: "Return a large result" says the portal shows the staged handle as a table that pages, searches and sorts its saved rows.
- New: `release-notes/unreleased/1321-custom-tool-large-result-table.md`, `kind: fix`.

**Tests**
- Edit: `apps/api/src/__tests__/tools/webhook.tool.test.ts`: the resolved envelope carries `type: "data-table"`.
- Edit: `apps/api/src/__tests__/services/portal.service.test.ts`: `resolveDisplayBlock` for an unknown (custom) tool name and a tagged handle envelope returns a handle `data-table` block with its `queryHandle`.
- `cd apps/api && npm run test:unit -- --testPathPattern 'webhook.tool|portal.service'`, then `lint` and `type-check`.

## Smoke (manual, against your dev stack)

1. On a Pro org, register a custom toolpack whose tool declares `resultKind: "data-table"`, `production: { kind: "rows", onLarge: "handle" }`, and stages more than 100,000 rows (a temporary local webhook on `http://localhost:<port>`). Attach it to a station.
2. In a portal, ask the agent to call the tool → a table appears under its message: "1–100 of 100,000" (or more), with a search box, and the saved-copy notice saying the table covers the first 100,000 rows.
3. Search `Row 11` → the matches come from the saved rows, with "Search and sort cover the first 100,000 rows of N; the rest isn't included."
4. Sort a column → rows reorder, and the sorted header reports `aria-sort`.
5. Reload the portal → the table is still there (the stored message holds the `data-table` block).
6. Clean up: detach and delete the toolpack, stop the webhook, and restore the org's tier.

## Out of scope

- A custom tool's **small inline** row result also draws no table, for the same lookup reason. That would be fixed by B, or by tagging inline rows from a declared `data-table` tool. It's a separate change to the webhook's inline contract, so file it if wanted.
- Charting a staged handle (`visualize_d3` takes SQL, not a handle).
- Messages stored before the fix keep their `tool-result`-only block.
