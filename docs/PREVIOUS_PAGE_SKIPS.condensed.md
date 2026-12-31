# Previous page skips pages on records lists — Condensed design (#1495)

**Issue:** [EnterpriseBT/portal-ai#1495](https://github.com/EnterpriseBT/portal-ai/issues/1495) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** In a development build, each **Previous** press on an entity's or view's records page lowers the page label by 2 while the rows move back one page. The label reaches 0, Previous turns disabled, and page 1 can't be reached. `usePagination` sets other state inside a state updater, and StrictMode runs updaters twice. The fix is in `apps/web`, in one hook.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `retreatCursor` | `apps/web/src/components/PaginationToolbar.component.tsx:468` | Calls `setCursor`, `setPageNumber(p => p ± 1)` and clears `nextCursorRef` inside the `setCursorStack` updater. Run twice, the relative page change applies twice; the cursor is set to the same value twice, so the rows stay right |
| `advanceCursor` | same file, just above | Already correct: three separate setters in the callback body |
| `goToPrev` / `goToNext` | same file, below | Previous retreats on a normal walk; **Next** retreats on the walk back from the Last page, so it over-counts the same way |
| Previous / Next disabled state | same file, `:1349`, `:1357` | Derived from `currentPage`, which is why a wrong label also locks the button |
| StrictMode | `apps/web/src/providers/Application.provider.tsx:51` | Wraps the whole app; its double updater runs are development-only |
| Keyset users | `apps/web/src/utils/curated-view-table.util.ts:93`, `apps/web/src/views/EntityDetail.view.tsx:304` | The two affected pages |
| Existing tests | `apps/web/src/__tests__/PaginationToolbar.test.tsx:1255` | Cover Previous in keyset mode, but not under StrictMode, so they pass today |

## Decision — read the stack in the callback, not in the updater

- **A. Move the side effects out.** `retreatCursor` reads `cursorStack` from its closure, returns if it is empty, then calls the setters side by side. `cursorStack` joins the dependency list. This mirrors `advanceCursor`.
- **B. Derive the page number** from the stack's length and direction, and drop the `pageNumber` state. It removes the possibility of drift, but the inverted walk also needs the last page's number at the time Last was pressed, so it still needs state.

**Decision: A.** It is the smallest change and matches the function beside it. React renders between two separate clicks, so the closure's stack is current on each press.

`setFilter` and `toggleSortOrder` in the same hook call `persist` inside an updater. That writes the same value twice, which is harmless, so they stay as they are.

## Plan — 1 slice

**Files**
- Edit: `apps/web/src/components/PaginationToolbar.component.tsx` — `retreatCursor` as in A.
- New: `release-notes/unreleased/1495-previous-page-skips.md` — `kind: none`: the double run is development-only, so nothing changes for users.

**Tests** — edit `apps/web/src/__tests__/PaginationToolbar.test.tsx`, in the keyset block, rendering the hook with `wrapper: StrictMode`. Written first; both must fail on the current source.
1. Next three times, then Previous three times: the page reads 4 → 3 → 2 → 1 and the cursor steps back to none.
2. Last, Previous twice, then Next twice (35 rows, 10 per page): the page reads 4 → 3 → 2 → 3 → 4, and the cursor returns to none.

Run `npm run test:unit -- --testPathPattern PaginationToolbar` in `apps/web`, then `type-check`, `lint` and `format:check`.

## Smoke (manual, against your dev stack)

Slot 6: web on http://localhost:3060.

### Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `47215cd3`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/web/src/__tests__/PaginationToolbar.test.tsx` › usePagination — keyset mode (#433) under StrictMode steps back one page at a time to page 1 | caught |
| `apps/web/src/__tests__/PaginationToolbar.test.tsx` › usePagination — keyset mode (#433) under StrictMode steps forward one page at a time back to the last page | caught |

125 other cases in these files passed on both sources.

`apps/web/src/__tests__/PaginationToolbar.test.tsx` › usePagination — keyset mode (#433) under StrictMode steps back one page at a time to page 1, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 3
+ Received  + 3

  Array [
    Object {
      "cursor": "cur-2",
-     "page": 3,
+     "page": 2,
    },
    Object {
      "cursor": "cur-1",
-     "page": 2,
+     "page": 0,
    },
    Object {
      "cursor": undefined,
-     "page": 1,
+     "page": -2,
… (6 more lines)
```

`apps/web/src/__tests__/PaginationToolbar.test.tsx` › usePagination — keyset mode (#433) under StrictMode steps forward one page at a time back to the last page, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 2
+ Received  + 2

  Array [
    Object {
      "cursor": "inv-1",
-     "page": 3,
+     "page": 4,
    },
    Object {
      "cursor": undefined,
-     "page": 4,
+     "page": 6,
    },
  ]
    at Object.<anonymous> (apps/web/src/__tests__/PaginationToolbar.test.tsx:1358:20)
    at new Promise (<anonymous>)
    at runNextTicks (node:internal/process/task_queues:64:5)
… (1 more lines)
```

### Walkthrough

Use an entity with at least 50 records, 10 per page.

- [ ] On the entity's records page, press **Next** three times, then **Previous** three times. The label reads 4, 3, 2, 1, each page shows the rows it showed on the way out, and Previous is disabled only on page 1.
- [ ] Press **Last**, **Previous** twice, then **Next** twice. The label counts down two and back up to the last page, with matching rows, and Next is disabled only on the last page.
- [ ] Repeat the first step on the records page of a view over that entity.
- [ ] On a list that pages by offset (for example Entities), Next and Previous still work.

## Out of scope

- Offset paging: `goToPrev` there is a pure updater and is correct.
- The updaters in `setFilter` and `toggleSortOrder` (see the decision).
