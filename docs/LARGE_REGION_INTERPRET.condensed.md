# Interpret a very large region — Condensed design (#1492)

**Issue:** [EnterpriseBT/portal-ai#1492](https://github.com/EnterpriseBT/portal-ai/issues/1492) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Interpreting a region of more than about 120,000 rows in an import's review fails with "Maximum call stack size exceeded". The crash is in `packages/spreadsheet-parsing`, in the header step. Behind it is a second problem that the crash hides on sheets this large: a search for a two-column key, whose result is never used, can block the API for over a minute. Both fixes are in that one package.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `detectHeaders` | `packages/spreadsheet-parsing/src/interpret/stages/detect-headers.ts:173` | **The crash.** `merged.push(...candidates)` passes one argument per row that could be a header, which is nearly every row, and overflows the stack |
| `classifyFieldSegments` | `packages/spreadsheet-parsing/src/interpret/stages/classify-field-segments.ts:202` | **The same crash, one step later** (found in code review). With a header column, each row is a field, and the fields were passed the same way |
| `replay` | `packages/spreadsheet-parsing/src/replay/index.ts` | Had the same bug with records. It now appends one at a time, with a comment saying why |
| Pair search | `packages/spreadsheet-parsing/src/interpret/stages/detect-identity.ts:222`, `:289` | When no single column (or row) is unique, reads every pair of columns in full, looking for a two-column key |
| `pickIdentity` | `packages/spreadsheet-parsing/src/interpret/stages/propose-bindings.ts:133` | The only reader of those candidates. It uses a key the user locked, otherwise always row position, so a pair never reaches the plan |

**Measured** by running `interpret` from source on made-up sheets (this machine, no model calls):

| Region | Now | Crash fixed | Crash fixed, no pair search |
|---|---|---|---|
| 100,000 rows × 5 columns | 1.3 s | – | – |
| 125,000 × 5 | crash | – | – |
| 200,001 × 5 | crash | 3 s | – |
| 1,000,000 × 5 | – | 15 s | – |
| 200,001 × 20, no unique column | crash | **88 s** | **15 s** |

Replaying each resulting plan, as the import's commit does, also worked, in under 2 s.

## Decision 1 — the crash

**Append one at a time in both places,** as `replay` does. Keeping only the best few candidates would save memory too, but the later steps read the list, so it would be a wider change for no visible gain.

## Decision 2 — the pair search

- **A. Leave it and file a ticket.** The smallest change. But sheets over about 120,000 rows crash before they reach the search today, so fixing only the crash would turn a quick error into a minute or more in which the API answers nobody. The load balancer marks a task unhealthy after three failed checks, 30 s apart.
- **B. Remove it.** No plan changes, because nothing uses the result.

**Decision: B.** A key the user picks in the Identity panel still works, and so do stored plans with a two-column key: both are read elsewhere.

## Plan — 1 slice

**Files**
- Edit: `detect-headers.ts` — append in a loop.
- Edit: `classify-field-segments.ts` — the same.
- Edit: `detect-identity.ts` — remove both pair searches, and correct the stage's comment.
- Edit: `propose-bindings.ts` — only if its comment still mentions the removed candidates.
- New: `release-notes/unreleased/1492-large-region-interpret.md` — `kind: fix`.

**Tests** — in `packages/spreadsheet-parsing/src/interpret/stages/__tests__/`, written first. 1, 2 and 4 must fail on the current source.
1. `detect-headers.test.ts`: a 200,000-row region on a lazy sheet returns row 1 as the best header.
2. `detect-identity.test.ts`: the existing two-column case now expects row position only.
3. `detect-identity.test.ts`: the matching two-row case never reached the search (its third row is unique), so it keeps its assertions about row locators and loses the pair part.
4. `classify-field-segments.test.ts`: `interpret` finishes on a 200,000-row region with a header column, alone and with a header row.

Run `npm run test:unit` for `packages/spreadsheet-parsing/src/interpret`, then `build`, `type-check`, `lint`, `format:check` and `lint:unused`.

## Smoke (manual, against your dev stack)

Slot 4: web on http://localhost:3040. Rebuild the package first, since the API runs its built copy. Use generated CSV files.

1. Upload a CSV with 200,001 rows and 5 columns, one a unique ID. Draw the region over every row and interpret it. The review opens with the right header row and every column, and no error.
2. Finish that import. The entity holds 200,000 records.
3. Upload a CSV with 200,001 rows and 20 columns, none of them unique. Interpret the whole sheet. The review opens within about a minute, with identity set to row position.
4. Import a small sheet with a unique column. It works as before. Then interpret it with a key the user picked, one column and a pair: the plan keeps that key. (File uploads always use row position and show no Identity panel, so the picked key is sent in the interpret request.)
5. Upload a file of 200,001 rows with labels down column A, draw the whole sheet with a column axis only, and interpret it. There's no stack overflow.

### Agent walk

On `8ba1646a`, slot 4, 2027-01-02, in a real browser with real model calls. Your confirmation is still needed.

| Step | Result | Observed |
|---|---|---|
| 1 | verified | Region A1:E200001 interpreted in 9.1 s. All 5 columns bound, no error. Longest wait for the API's health check: 2.9 s |
| 2 | verified | The import finished in 66 s. 200,000 records with 200,000 distinct ids, and the records page shows 200,000 |
| 3 | verified | Interpreted in 22 s, identity `rowPosition`. Longest wait for the health check: 11 s |
| 4 | verified | 10 records imported, identity `rowPosition`. A user-picked column and a user-picked pair each came back unchanged, marked as the user's |
| 5 | verified | No stack overflow, but not interpreted: after 37 s the app says "The AI model took too long to respond. Try again." See Out of scope |

Screenshots: `packages/e2e/test-results/1492-*.png` in this worktree, not committed.

### Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `0973cfe4`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `packages/spreadsheet-parsing/src/interpret/stages/__tests__/classify-field-segments.test.ts` › a region of 200,000 rows with a header column (#1492) interprets header axes ["column"] without overflowing the stack | errored on old source |
| `packages/spreadsheet-parsing/src/interpret/stages/__tests__/classify-field-segments.test.ts` › a region of 200,000 rows with a header column (#1492) interprets header axes ["row", "column"] without overflowing the stack | errored on old source |
| `packages/spreadsheet-parsing/src/interpret/stages/__tests__/detect-headers.test.ts` › detectHeaders reads a region of 200,000 rows without overflowing the stack (#1492) | errored on old source |
| `packages/spreadsheet-parsing/src/interpret/stages/__tests__/detect-identity.test.ts` › detectIdentity proposes only rowPosition when two columns together are unique but neither is alone (#1492) | caught |

41 other cases in these files passed on both sources.

`packages/spreadsheet-parsing/src/interpret/stages/__tests__/classify-field-segments.test.ts` › a region of 200,000 rows with a header column (#1492) interprets header axes ["column"] without overflowing the stack, on the old source:

```text
RangeError: Maximum call stack size exceeded
    at classifyFieldSegments (packages/spreadsheet-parsing/src/interpret/stages/classify-field-segments.ts:202:17)
    at interpret (packages/spreadsheet-parsing/src/interpret/index.ts:176:11)
    at packages/spreadsheet-parsing/src/interpret/stages/__tests__/classify-field-segments.test.ts:716:20
```

`packages/spreadsheet-parsing/src/interpret/stages/__tests__/classify-field-segments.test.ts` › a region of 200,000 rows with a header column (#1492) interprets header axes ["row", "column"] without overflowing the stack, on the old source:

```text
RangeError: Maximum call stack size exceeded
    at detectHeaders (packages/spreadsheet-parsing/src/interpret/stages/detect-headers.ts:173:14)
    at interpret (packages/spreadsheet-parsing/src/interpret/index.ts:173:11)
    at packages/spreadsheet-parsing/src/interpret/stages/__tests__/classify-field-segments.test.ts:716:20
```

`packages/spreadsheet-parsing/src/interpret/stages/__tests__/detect-headers.test.ts` › detectHeaders reads a region of 200,000 rows without overflowing the stack (#1492), on the old source:

```text
RangeError: Maximum call stack size exceeded
    at detectHeaders (packages/spreadsheet-parsing/src/interpret/stages/detect-headers.ts:173:14)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
    at Object.<anonymous> (packages/spreadsheet-parsing/src/interpret/stages/__tests__/detect-headers.test.ts:434:19)
```

`packages/spreadsheet-parsing/src/interpret/stages/__tests__/detect-identity.test.ts` › detectIdentity proposes only rowPosition when two columns together are unique but neither is alone (#1492), on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 0
+ Received  + 1

  Array [
+   "composite",
    "rowPosition",
  ]
    at Object.<anonymous> (packages/spreadsheet-parsing/src/interpret/stages/__tests__/detect-identity.test.ts:136:52)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

## Out of scope

- The single-column key search. Its result is unused too, unless the user locks a key, but it takes seconds rather than minutes. Worth its own cleanup ticket.
- Running interpret off the API's main thread. 200,001 × 20 still blocks it for about 15 s here.
- Memory: that same run peaked near 1 GB, because interpret loads the whole region.
- A limit on fields. In step 5 each of the 200,001 rows is a field, and all of them go to the model in one request, which times out. The message suggests trying again, which can't help. It should say that the region has too many fields, and suggest checking the header axis.
