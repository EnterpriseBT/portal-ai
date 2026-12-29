# Paged dropdown search during a page load — Condensed design (#1464)

**Issue:** [EnterpriseBT/portal-ai#1464](https://github.com/EnterpriseBT/portal-ai/issues/1464) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** In the paged ("infinite scroll") selects, a search typed while the next page is loading is lost: the debounced search clears the list and records the new text, then `doFetch` returns early because a fetch is running, and the older unfiltered page lands in the emptied list. Nothing retries until the text changes. A failed `fetchPage` is also uncaught. One hook in `packages/core`; no contract change. No screen uses this mode today (`PaginationToolbar` accepts `fetchPage`, no filter config passes it).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Shared paging hook | `packages/core/src/ui/searchable-select/useInfiniteOptions.ts` | used by both selects below; the bug was `if (loadingRef.current) return;` at the top of `doFetch` |
| Single select | `packages/core/src/ui/searchable-select/InfiniteScrollSelect.tsx:53` | `useInfiniteOptions({ fetchPage, pageSize, debounceMs })` |
| Multi select | `packages/core/src/ui/searchable-select/MultiInfiniteScrollSelect.tsx:56` | same call |
| Debounced search | `useInfiniteOptions.ts:79–96` | clears options, resets page, calls `doFetch(inputValue, 0, true)` |
| Next-page trigger | `useInfiniteOptions.ts:98–123` | sentinel observer; already skips while `loadingRef` is set |
| Sentinel | `packages/core/src/ui/searchable-select/InfiniteListbox.tsx:61` | always rendered, so a failed load does not loop |
| Only app caller | `apps/web/src/components/PaginationToolbar.component.tsx:1101,1134` | renders the paged selects when a filter config has `fetchPage` |

Both selects share the hook since #1451, so one fix and one hook test cover both.

## Decision — how a search meets a running load

- **Queue the search** until the running load ends: the stale page still renders briefly, and two awaits must be ordered.
- **Abort the running load:** needs an `AbortSignal` on `fetchPage`, a contract change across every caller.
- **Number the requests (chosen):** every `doFetch` takes `++requestRef.current`; a reset (open, search) starts at once even while loading; a next-page load still waits for the running request. Only the latest request's answer is applied and only it clears `loading`, so a stale answer can't overwrite the search's results or clear its spinner. No contract change; the stale request still completes on the server, which is acceptable for a page of options.

**Failed `fetchPage`:** caught; the list keeps what it had and `loading` clears (if latest). When the failed request was a first page, the page marker drops to -1 so the next scroll asks for page 0, not page 1, and a failed unsearched first page lets the next open fetch again (any successful unsearched page 0, however loaded, marks the first load done, so a reopen keeps the pages loaded since). A failed later page leaves the marker alone, so the next scroll retries that page.

**Retry while the list stays open.** After a failed first page the list is empty and the sentinel already visible, so the observer never reports again. Two ways out, both bounded: (a) a failed reset (open or search) re-observes the sentinel once (disconnect + observe), so a visible sentinel reports again and loads page 0. That retry is a next-page load, which never re-observes, so a `fetchPage` that keeps failing costs one extra request per user action, never a loop. A backoff timer was rejected as more state for the same outcome. (b) A failed search is marked, so typing that same text again runs it (the debounce otherwise skips text equal to the last search). No error UI: the hook exposes none today. Adding an error state would change the components' contract, out of scope here.

## Plan — one slice

**Files**
- Edit: `packages/core/src/ui/searchable-select/useInfiniteOptions.ts` — `requestRef`, reset-bypasses-guard, latest-only apply, `catch` that re-arms page 0, the open fetch and the same search text after a failed first page, and re-observes the sentinel once.
- New: `packages/core/src/__tests__/ui/useInfiniteOptions.test.ts` — `renderHook` with a hand-resolved `fetchPage` and a mocked `IntersectionObserver`:
  1. page load running → search `19` → search request issued at once; page answers first, then search → only matching items, `loading` false. (Fails on the old code: the search request is never made.)
  2. search answers first, stale page answers after → ignored; next scroll asks for `search: "19", page: 1`.
  3. first `fetchPage` rejects → `loading` false, no unhandled rejection, a later search fills the list.
  4. first page fails → next scroll asks for page 0 (then page 1); a failed search's first page → next scroll asks for that search's page 0.
  5. first open fails → close and reopen fetches page 0 again; after a success, reopening makes no request.
  6. first open fails → scroll loads pages 0 and 1 → close and reopen makes no request and keeps 40 items.
  7. failed first open with a sentinel → `observe` called again once; the retry failing doesn't re-observe.
  8. a search fails → retyping the same text within the debounce runs it again.

**Tests:** core `npm run test:unit -- --testPathPattern "useInfiniteOptions.test|SearchableSelect.test"`, `npm run lint`; root `npm run build`, `npm run type-check`, `npm run lint:release-notes`, `npm run lint:unused`.

**Release note:** `kind: none` — no screen passes `fetchPage` today, so users see no change.

## Smoke (manual, against your core Storybook)

1. In `packages/core/src/stories/MultiSearchableSelect.stories.tsx`, change the `InfiniteScroll` story's `fetchPage` wait from 300 to 1500 ms (local only, don't commit). Open the story "MultiInfiniteScrollSelect — paginated browse".
2. Open the dropdown, scroll to the end so the next page starts loading (spinner at the bottom), and type `19` before it arrives → the list ends on items matching `19` only, never Items 021–040; the spinner clears once.
3. Wait 6 s → the list still shows only matching items.
4. Clear the search, scroll pages normally → pages keep appending in order with no duplicates.
5. Repeat steps 1–3 on `SearchableSelect.stories.tsx`'s `InfiniteScroll` story, "InfiniteScrollSelect — paginated browse" (single select).
6. Make the story's `fetchPage` throw once (local edit), open the dropdown → no uncaught error in the browser console; the list retries once by itself and Items 001–020 appear (not 021–040). Scroll to load Items 021–040, close and reopen → all 40 items are still there with no new load. Make `fetchPage` throw on its first two `19` requests only (a local counter), type `19` → empty list, spinner clears after the one automatic retry; retype `19` (select it and type it again) → matching items load. With a `fetchPage` that always throws, open the dropdown → the network/console shows two attempts, then it stops. Revert the story edits.

## Out of scope

- An error message in the dropdown when `fetchPage` fails (needs an error prop/state on both selects).
- Cancelling the superseded request (`AbortSignal` on `fetchPage`).
- Wiring `fetchPage` into any `PaginationToolbar` filter config.
