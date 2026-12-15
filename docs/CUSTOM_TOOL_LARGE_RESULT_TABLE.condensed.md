# Show a custom tool's large result as a table — Condensed design (#1321)

**Issue:** [EnterpriseBT/portal-ai#1321](https://github.com/EnterpriseBT/portal-ai/issues/1321) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc). Amended after the first smoke walk: api + web.

**Why.** A custom tool declared `production: { kind: "rows", onLarge: "handle" }` can stage a large result and return `{ resultHandle }`. The handle is staged and readable, but the portal draws no table for it: the stored message holds only a `tool-result` block, while the agent says "the table streams above". So a custom toolpack's large row set can't be seen, and #1305's saved-copy search notice has no screen that reaches it. API and web (`apps/api`, `apps/web`).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Display routing | `apps/api/src/services/portal.service.ts:702` (`resolveDisplayBlock`) | reads `ALL_TOOL_CAPABILITIES[toolName]?.resultKind`, which holds built-in tools only; a custom tool's is `undefined` |
| Data-table arm | `portal.service.ts:782` | `resultKind === "data-table" \|\| toolResult?.type === "data-table"`; a result with a `queryHandle` becomes a handle `data-table` block, which the web renders through TableWidget |
| Built-in handles | `apps/api/src/tools/result-sink.ts:96` (`HandleResult`) | a built-in tool's staged handle is tagged `type: "data-table"`, so it routes without a capability lookup |
| Custom staged handle | `apps/api/src/tools/webhook.tool.ts:331` (`resolveStagedResult`) | returns `{ queryHandle, rowCount, schema, truncated, samplePeek }` with **no** `type`, so neither branch matches |
| Contract | `docs/CUSTOM_TOOLPACK_INTEGRATION.md` → `capability` | `scalar` ⇒ `production.kind: "value"`; only a `rows` production with `onLarge: "handle"` earns the write grant that stages a handle |
| Stored block | `apps/api/src/services/stored-result.util.ts` (`toStoredBlockContent`) | #1038: a table keeps only its re-runnable `pipeline`; one without becomes `{ notKept, columns, rowCount }`. Applied when the message is saved and when it's served |
| Persisted table | `apps/web/src/modules/TableWidget/TableWidget.component.tsx` (`baseHandle`) | a persisted block never reads a handle it carries; it re-runs its pipeline as the reader |

## Decision — where the table is decided

- **A. Tag the staged envelope** in `resolveStagedResult` as `type: "data-table"`, as `result-sink.ts` does for built-in handles. One file; the existing data-table arm takes it from there, the live stream and the stored message alike.
- **B. Resolve custom capabilities in `resolveDisplayBlock`.** It's a pure function keyed by tool name and is also used when replaying stored messages (`portal.service.ts:1824`) and by `portal-results.router.ts`. All three would need the station's custom toolpacks threaded in.

**Decision: A.** A staged handle is always a row set: only a `rows` production stages one, and the contract forbids `scalar` there. A table is the one block that can show a handle; a `d3` or `geo` block needs a program the webhook didn't send. B is a larger change for no difference in this case.

## Decision — keeping it after the turn (found walking the smoke)

Tagging alone isn't enough: when the message is saved, #1038's rule reduces a table with no `pipeline` to "This result isn't kept after the conversation", and the page re-reads the saved message when the turn ends. Every built-in table is SQL-backed and has a pipeline; a custom tool's result has nothing to re-run.

- **1. Keep the handle id** on a stored `data-table` block that has no pipeline but has a `queryHandle`. No rows are stored (`samplePeek: []`); the block keeps the id, schema and counts. The table reads the handle until it expires.
- 2. Leave #1038 as is and only stop the agent saying a table is showing.
- 3. Give custom tools a re-runnable recipe (a toolpack contract change).

**Decision: 1.** The rows stay in the handle, never the message. The handle is org- and user-bound: its reads re-check the org and the user, and a pin's definer, as today (#685, #1038). It expires with its TTL, and the message's `tool-result` already keeps the same id. What it gives up is #1038's re-run as the reader, which can't apply: there's no query to re-check. This touches data access, so security review is required for this PR. A pipeline still wins: a block that has one keeps only its recipe, as before.

Code review refined it:
- **The rule is any table with a handle and no query**, not a custom-tool marker. The only other such table is `technical_indicator` over a custom tool's staged rows: the same data, under the same safeguards.
- **The copy is true for every reader.** The handle route answers "expired" to a user who didn't run the tool, so as not to reveal their result; the table says "This result is kept for 24 hours, for the person who ran the tool."
- **No Pin.** The webhook envelope carries `sql: null`, as the contract says for rows supplied from outside, and the message counts a handle as re-runnable only when its `sql` isn't null, so Pin shows its "can't be re-run" reason instead of failing.

## Plan — one slice

**Files**
- Edit: `apps/api/src/tools/webhook.tool.ts`: `resolveStagedResult` returns `type: "data-table"` with the envelope.
- Edit: `apps/api/src/services/stored-result.util.ts`: `toStoredBlockContent` keeps a pipeline-less `data-table` block's `queryHandle`, `schema`, counts and `truncated`, with `samplePeek: []` and `sql: null`, so it parses as `DataTableHandleContentSchema`; `d3` and `geo` are unchanged.
- Edit: `apps/web/src/modules/TableWidget/TableWidget.component.tsx`: a persisted block with no pipeline reads its stored handle; when it can't be read it doesn't try a refresh and says "This result is kept for 24 hours, for the person who ran the tool."
- Edit: `apps/web/src/components/PortalMessage.component.tsx`: `isReRunnableBlock` doesn't count a handle whose `sql` is `null`, so Pin is disabled with its reason.
- Edit: `docs/CUSTOM_TOOLPACK_INTEGRATION.md`: "Return a large result" says the portal shows the staged handle as a table that pages, searches and sorts its saved rows.
- New: `release-notes/unreleased/1321-custom-tool-large-result-table.md`, `kind: fix`.

**Tests**
- Edit: `apps/api/src/__tests__/tools/webhook.tool.test.ts`: the resolved envelope carries `type: "data-table"`.
- Edit: `apps/api/src/__tests__/services/portal.service.test.ts`: `resolveDisplayBlock` for an unknown (custom) tool name and a tagged handle envelope returns a handle `data-table` block with its `queryHandle`.
- Edit: `apps/api/src/__tests__/services/stored-result.util.test.ts`: a pipeline-less handle table keeps its id and counts, never its peek rows; a table with a pipeline still keeps only its recipe; a pipeline-less inline table is still not kept; idempotent.
- Edit: `apps/web/src/modules/TableWidget/__tests__/TableWidget.test.tsx`: a persisted pipeline-less handle block pages its handle; expired, it shows the ask-again message and doesn't refresh; a persisted block with a pipeline still ignores any handle.
- `cd apps/api && npm run test:unit -- --testPathPattern 'webhook.tool|portal.service|stored-result'`, `cd apps/web && npm run test:unit -- --testPathPattern TableWidget`, then `lint` and `type-check` in both.

## Smoke (manual, against your dev stack)

1. On a Pro org, register a custom toolpack whose tool declares `resultKind: "data-table"`, `production: { kind: "rows", onLarge: "handle" }`, and stages more than 100,000 rows (a temporary local webhook on `http://localhost:<port>`). Attach it to a station.
2. In a portal, ask the agent to call the tool → a table appears under its message: "1–100 of 100,000" (or more), with a search box, and the saved-copy notice saying the table covers the first 100,000 rows.
3. Search `Row 11` → the matches come from the saved rows, with "Search and sort cover the first 100,000 rows of N; the rest isn't included."
4. Sort a column → rows reorder, and the sorted header reports `aria-sort`.
5. When the turn ends, and after a reload, the table is still there, reading the saved rows (the stored block holds the handle id, no rows: check `portal_messages.blocks` in psql).
6. Delete the handle's Redis keys (`portal-sql:handle:<id>:*`), reload → "This result is kept for 24 hours, for the person who ran the tool.", with no refresh attempt and no error.
7. Clean up: detach and delete the toolpack, stop the webhook, and restore the org's tier.

## Out of scope

- A custom tool's **small inline** row result also draws no table, for the same lookup reason. That would be fixed by B, or by tagging inline rows from a declared `data-table` tool. It's a separate change to the webhook's inline contract, so file it if wanted.
- Charting a staged handle (`visualize_d3` takes SQL, not a handle).
- Messages stored before the fix keep their `tool-result`-only block.
- Pinning such a table: a pin keeps only a recipe, and `PortalResultPinService.materialize` refuses a block with no query to re-run, as today.

## Adversarial

Probes for how the kept handle breaks: who can read it, what a webhook can make the stored block say, and what happens as it ages. Setup: the Smoke's toolpack, Pro org, a stored table from the Smoke's step 2 (its handle `<H>`, portal `<P>`). The member probes use the second QA identity in the same org (`npm run --workspace @portalai/e2e e2e:use member`). Backend probes run in-page with the signed-in token.

**§1 — Auth & permission boundaries**
- [ ] 1.1 As the org's member, `GET /api/portal-sql/handle/<H>?offset=0&limit=100` → `404 READ_HANDLE_EXPIRED`, no rows. — backend
- [ ] 1.2 As the member, the same with `search=Row&sortBy=n&sortDir=desc` → the same 404; no view is built for `<H>` (no new `portal-sql:handle:<H>:view*` key). — backend
- [ ] 1.3 As the member, open portal `<P>` → either it isn't theirs to open (404), or its table shows "This result is kept for 24 hours, for the person who ran the tool." and no rows.
- [ ] 1.4 As the owner, the table's Pin is disabled with "This result can't be re-run, so it can't be pinned."; `POST` the pin anyway → refused as not re-runnable, and no `portal_results` row is created. — backend

**§2 — Multi-tenant isolation**
- [ ] 2.1 Set the handle's stored org (`_organizationId` in its Redis meta) to another org's id and read it as the owner → 404, no rows; restore it after. — backend

**§3 — Malformed webhook output**
- [ ] 3.1 The webhook returns an earlier call's `resultHandle` instead of this call's → the tool call fails `WEBHOOK_RESULT_HANDLE_INVALID`; the new message stores no table pointing at the earlier handle.
- [ ] 3.2 The webhook returns this call's handle plus `type: "d3"`, `sql`, a `pipeline` and inline `rows` (`INJECTED`) → the block is a `data-table` with `sql: null` and no pipeline; `INJECTED` appears nowhere in the stored message or the table.

**§4 — State & lifecycle**
- [ ] 4.1 Delete the toolpack after the run, reload → the table still reads for the user who ran it (their result, until it expires) and the webhook isn't called again.
- [ ] 4.2 On page 2 of the table, delete `<H>`'s Redis keys, go to page 3 → the kept-for copy, no refresh request, no retry loop.

N/A — boundary inputs (paging, search and sort limits are #1305's, unchanged here); concurrency (reads only, no new write path); misuse sequences beyond §1–4 (the agent's wording is unchanged).

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

Bug-filing template — Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/portal/handle ids):
