# Paged dropdown search during a page load — Condensed design (#1464)

**Issue:** [EnterpriseBT/portal-ai#1464](https://github.com/EnterpriseBT/portal-ai/issues/1464) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** In the paged ("infinite scroll") selects, a search typed while the next page is loading is lost: the debounced search clears the list and records the new text, then `doFetch` returns early because a fetch is running, and the older unfiltered page lands in the emptied list. Nothing retries until the text changes. A failed `fetchPage` is also uncaught. One hook in `packages/core`; no contract change. No screen uses this mode today (`PaginationToolbar` accepts `fetchPage`, no filter config passes it).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Shared paging hook | `packages/core/src/ui/searchable-select/useInfiniteOptions.ts` | used by both selects below; the bug was `if (loadingRef.current) return;` at the top of `doFetch` |
| Single select | `packages/core/src/ui/searchable-select/InfiniteScrollSelect.tsx:53` | `useInfiniteOptions({ fetchPage, pageSize, debounceMs })` |
| Multi select | `packages/core/src/ui/searchable-select/MultiInfiniteScrollSelect.tsx:56` | same call |
| Debounced search | `useInfiniteOptions.ts:114–131` (`changeInput`, returned as `setInputValue`) | was an effect on `inputValue`; now runs from the input's change event |
| Next-page trigger | `useInfiniteOptions.ts:133–158` | sentinel observer; already skips while `loadingRef` is set |
| Sentinel | `packages/core/src/ui/searchable-select/InfiniteListbox.tsx:61` | inside the listbox, which MUI Autocomplete doesn't render while there are no options |
| Only app caller | `apps/web/src/components/PaginationToolbar.component.tsx:1101,1134` | renders the paged selects when a filter config has `fetchPage` |

Both selects share the hook since #1451, so one fix and one hook test cover both.

## Decision — how a search meets a running load

- **Queue the search** until the running load ends: the stale page still renders briefly, and two awaits must be ordered.
- **Abort the running load:** needs an `AbortSignal` on `fetchPage`, a contract change across every caller.
- **Number the requests (chosen):** every `doFetch` takes `++requestRef.current`; a reset (open, search) starts at once even while loading; a next-page load still waits for the running request. Only the latest request's answer is applied and only it clears `loading`, so a stale answer can't overwrite the search's results or clear its spinner. No contract change; the stale request still completes on the server, which is acceptable for a page of options.

**Failed `fetchPage`: retry only on the user's next action.** The failure is caught; the list keeps what it had and `loading` clears (if latest). Nothing retries by itself. An automatic retry (re-observing the sentinel) was tried and dropped: callers pass an inline `fetchPage`, so the load callbacks changed identity every render and every effect keyed on them re-fired after each failure, an unbounded loop against a failing `fetchPage`; and with no options MUI renders no listbox, so there is no sentinel to re-observe. Instead:
- `fetchPage` is read through a ref (`useInfiniteOptions.ts:56`), so `doFetch` and `setSentinelRef` are stable and a re-render never starts a load.
- The search runs from the input's change event, not an effect. After a failed search, typing the same text again runs it; nothing else does.
- A failed unsearched first page lets the next open (closed → open) fetch again. Any successful unsearched page 0, however loaded, marks the first load done, so a reopen keeps the pages loaded since.
- A failed first page drops the page marker to -1, so a scroll (when a sentinel exists) asks for page 0, not page 1. A failed later page leaves the marker alone, so the next scroll retries that page.

No error UI: the hook exposes none today. Adding an error state would change the components' contract, out of scope here.

## Plan — one slice

**Files**
- Edit: `packages/core/src/ui/searchable-select/useInfiniteOptions.ts` — `requestRef`, reset-bypasses-guard, latest-only apply, `catch` that re-arms page 0, the next open and the same search text after a failed first page; `fetchPage` read through a ref; search started from the input change event.
- New: `packages/core/src/__tests__/ui/useInfiniteOptions.test.ts` — `renderHook` with a hand-resolved `fetchPage` and a mocked `IntersectionObserver`:
  1. page load running → search `19` → search request issued at once; page answers first, then search → only matching items, `loading` false. (Fails on the old code: the search request is never made.)
  2. search answers first, stale page answers after → ignored; next scroll asks for `search: "19", page: 1`.
  3. first `fetchPage` rejects → `loading` false, no unhandled rejection, a later search fills the list.
  4. first page fails → next scroll asks for page 0 (then page 1); a failed search's first page → next scroll asks for that search's page 0.
  5. first open fails → close and reopen fetches page 0 again; after a success, reopening makes no request.
  6. first open fails → scroll loads pages 0 and 1 → close and reopen makes no request and keeps 40 items.
  7. a search fails → retyping the same text within the debounce runs it again.
  8. a new `fetchPage` on re-render after a failure → no request; the next search uses the new one.
- Edit: `packages/core/src/__tests__/ui/SearchableSelect.test.tsx` (`InfiniteScrollSelect`): an inline always-failing `fetchPage` is called once across three re-renders, once more on close + reopen; a fail-then-succeed `fetchPage` shows its options on reopen.

**Tests:** core `npm run test:unit -- --testPathPattern "useInfiniteOptions.test|SearchableSelect.test"`, `npm run lint`; root `npm run build`, `npm run type-check`, `npm run lint:release-notes`, `npm run lint:unused`.

**Release note:** `kind: none` — no screen passes `fetchPage` today, so users see no change.

## Smoke (manual, against your core Storybook)

1. In `packages/core/src/stories/MultiSearchableSelect.stories.tsx`, change the `InfiniteScroll` story's `fetchPage` wait from 300 to 1500 ms (local only, don't commit). Open the story "MultiInfiniteScrollSelect — paginated browse".
2. Open the dropdown, scroll to the end so the next page starts loading (spinner at the bottom), and type `19` before it arrives → the list ends on items matching `19` only, never Items 021–040; the spinner clears once.
3. Wait 6 s → the list still shows only matching items.
4. Clear the search, scroll pages normally → pages keep appending in order with no duplicates.
5. Repeat steps 1–3 on `SearchableSelect.stories.tsx`'s `InfiniteScroll` story, "InfiniteScrollSelect — paginated browse" (single select).
6. Make the story's `fetchPage` throw on its first call only (a local counter), open the dropdown → no uncaught error in the browser console, the spinner clears, and no further request is made while it stays open (Network tab). Close and reopen → Items 001–020 load. Scroll to Items 021–040, close and reopen → all 40 items are still there with no new request.
7. Make it throw on the first `19` request only, type `19` → empty list, spinner clears, no further request. Select the text and type `19` again → matching items load.
8. Make it always throw, open the dropdown and wait 10 s → exactly one request; each close + reopen adds exactly one. Revert the story edits.

## Out of scope

- An error message in the dropdown when `fetchPage` fails (needs an error prop/state on both selects).
- Cancelling the superseded request (`AbortSignal` on `fetchPage`).
- Wiring `fetchPage` into any `PaginationToolbar` filter config.
