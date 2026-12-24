# sql_query returns its refusals — Condensed design (#1426)

**Issue:** [EnterpriseBT/portal-ai#1426](https://github.com/EnterpriseBT/portal-ai/issues/1426) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `sql_query` throws every refusal: the SQL gate's (`PORTAL_SQL_FORBIDDEN`, a forbidden relation, function or shape), a Postgres error mapped to a 400 (unknown column, wrong argument types), the cost gate's `SQL_QUERY_COST_NOT_ACKNOWLEDGED` and `SQL_QUERY_COST_ACKNOWLEDGEMENT_INVALID`. A thrown tool error reaches `handleToolError`, which stores the generic `TOOL_EXECUTION_FAILED`, "The tool failed while running." (#687), so the conversation and the user see a crash where the query was refused for a reason the agent could fix. Before the sync path refuses, the predictive EXPLAIN probe has already hit the same refusal and swallowed it, so the gate runs twice. The fix returns a 4xx as a typed result, the way the bulk tools do (#1161), and stops the probe swallowing one. Package: `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `build` → `execute` | `apps/api/src/tools/sql-query.tool.ts:136` | catch: `throw withFunctionLookup(err)` |
| `withFunctionLookup` | `apps/api/src/tools/sql-query.tool.ts:52` | adds the `function_lookup` pointer to a function refusal (#1370) |
| Predictive EXPLAIN probe | `apps/api/src/tools/sql-query.tool.ts:224` | `.catch` logs "EXPLAIN probe failed; falling back to sync path", returns null for any error |
| Sync path | `apps/api/src/tools/sql-query.tool.ts:262` | a timeout escalates to the job tier; anything else re-thrown |
| `rejectForCostAck` | `apps/api/src/tools/sql-query.tool.ts:291` | throws 400 `SQL_QUERY_COST_NOT_ACKNOWLEDGED` with the cost estimate in `details` |
| Timeout mapping | `apps/api/src/services/portal-sql.service.ts:2962` | `57014` → 400 `PORTAL_SQL_TIMEOUT` (a 4xx the probe must still fall back on) |
| `handleToolError` | `apps/api/src/services/portal.service.ts:649` | any thrown tool error → stored `TOOL_EXECUTION_FAILED` |
| `toolFailure` / `bulkPreflightEnvelope` | `apps/api/src/tools/tool-error.util.ts:33`, `:61` | #1161: a 4xx keeps message, code, recommendation and details |

## Decision — how a refusal leaves the tool

- **A. `toolFailure` (`{ error, code }`).** Loses `recommendation` and `details`: the cost estimate the agent tells the user, the gate's `reason`, and the `lookupTool` pointer.
- **B. The bulk tools' envelope (chosen).** A 4xx `ApiError` returns `{ success: false, message, code, recommendation?, details? }`, the shape `bulkPreflightEnvelope` already returns for a 4xx. Its 4xx branch moves into a shared `refusalEnvelope(err)` in `tool-error.util.ts` that returns the envelope or `null`; `bulkPreflightEnvelope` calls it, unchanged in behaviour. `sql_query`'s `build` catch runs `withFunctionLookup` first, then returns `refusalEnvelope(...)` when there is one.
- **Anything else is still thrown** (a 5xx, a database fault, a non-`ApiError`), so `handleToolError` stores the generic failure as today and no raw text reaches the conversation.

The EXPLAIN probe returns a 4xx refusal at once instead of falling back, except `PORTAL_SQL_TIMEOUT` (an EXPLAIN that timed out says nothing about the query) and any non-4xx, which keep falling back to the sync path. The sync path would refuse the same query, so the only change is one gate run instead of two.

The tool's `acknowledgeCost` description ("first rejected with `SQL_QUERY_COST_NOT_ACKNOWLEDGED`") stays true. The portal's own cost-ack flow keys on the recorded rejection, not on a throw.

## Plan — 1 slice

**Files**
- Edit `apps/api/src/tools/tool-error.util.ts`: `refusalEnvelope(err)`; `bulkPreflightEnvelope` uses it.
- Edit `apps/api/src/tools/sql-query.tool.ts`: the `build` catch returns the envelope for a 4xx; the probe returns a 4xx refusal other than `PORTAL_SQL_TIMEOUT`.
- Add `release-notes/unreleased/1426-sql-query-gate-refusal.md` (`kind: fix`).

**Tests** (`npm run test:unit -- --testPathPattern 'sql-query.tool|tool-error'`)
- `apps/api/src/__tests__/tools/sql-query.tool.test.ts`: the ten cases that expect a 4xx to reject now expect the envelope (code, message, `details.estimatedCost` on a cost rejection, `details.lookupTool` on a function refusal); a gate refusal from the probe returns without running the sync path; a probe `PORTAL_SQL_TIMEOUT` and a probe 5xx still fall back; a sync-path 5xx is still thrown.
- `tool-error.util` cases: `refusalEnvelope` returns the full envelope for a 4xx and `null` for a 5xx, a `ZodError` and a plain `Error`; `bulkPreflightEnvelope`'s existing cases pass unchanged.
- Integration suites that call `sql_query` (`npm run test:integration -- --testPathPattern 'compute-from-handle|curated-view-tools|strip-stored-result-rows'`) still pass, with any 4xx `rejects` moved to the envelope.

## Smoke (manual, against your dev stack)

1. In a portal on the e2e station, ask: *"Run this SQL exactly: SELECT * FROM pg_catalog.pg_class LIMIT 1"*. The tool result is `success: false`, `PORTAL_SQL_FORBIDDEN` with the gate's message, not `TOOL_EXECUTION_FAILED`; the agent says the query was refused and why. The API log has no "EXPLAIN probe failed" line and no `TOOL_EXECUTION_FAILED` (a refusal is returned, not logged).
2. Ask for a query with a misspelled column on the ledger (*"Run SELECT amout FROM ledger LIMIT 1"*): the result carries the unknown-column refusal, and the agent names the right column. Whether it reruns on its own is up to the model.
3. Ask for a function that doesn't exist (*"Run SELECT frobnicate(amount) FROM ledger"*): the result's message points at `function_lookup`.
4. An ordinary query (*"How many ledger records are there?"*) still returns rows.

## Out of scope

- The other tools that throw a 4xx (#1161 converted the bulk and CRUD tools; any left are their own tickets).
- What `handleToolError` stores for a thrown 5xx (#687's rule stands).
