# Recent portals: never-opened last — Condensed design (#1142)

**Issue:** [EnterpriseBT/portal-ai#1142](https://github.com/EnterpriseBT/portal-ai/issues/1142) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A portal list sorted by `lastOpened` descending puts never-opened portals (`last_opened` NULL) first, since Postgres sorts NULLs first under `DESC`. #1075 fixed this for the plain list, but the dashboard's Recent portals, the header launcher's last-used station and the command palette all ask for `include=station`, which takes a different repository path that builds its own `ORDER BY` without `NULLS LAST` or an `id` tiebreaker. So those lists can show only stale portals, and paging over the tied NULLs is unstable. `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The plain list's ordering | `apps/api/src/db/repositories/base.repository.ts:188` (`findMany`) | A NOT NULL column orders plainly; a nullable one or an expression gets `NULLS LAST` (or `nulls: "first"`) in both directions (#1075); then `id` as the tiebreaker (#433) |
| The `include=station` path | `apps/api/src/db/repositories/portals.repository.ts:62` (`findManyWithStation`) | `orderBy(desc(column))` only: NULLs first under DESC, no tiebreaker |
| Callers | `PortalsRepository.findMany` with `include` containing `"station"`; the web's `DashboardRecentPortals` and `RECENT_PORTALS_PARAMS` (`mine=true`, `lastOpened` desc, `include=station`) | |
| #1075's test | `apps/api/src/__tests__/__integration__/routes/portal.router.integration.test.ts:469` | Plain list only, no `include=station` |

## Decision — one ordering for both paths, NULLS LAST

- **NULLS LAST, not `COALESCE(last_opened, created)`.** The issue offers both. NULLS LAST is what the plain list already does (#1075), so `include=station` changes only what's joined, never the order; and "Recent portals" means portals you opened. A never-opened portal still shows, after the opened ones, by its tiebreaker.
- **Shared, not copied.** The base repository's ordering moves into a protected `orderClauses(orderBy)` that `findMany` and `findManyWithStation` both call, so the two paths can't drift again. Its rules are unchanged: plain order for a NOT NULL column, `NULLS LAST`/`FIRST` for a nullable column or an expression, then `id` in the same direction.

## Plan — 1 slice

**Files**
- Edit: `apps/api/src/db/repositories/base.repository.ts` (extract `orderClauses`, `findMany` uses it).
- Edit: `apps/api/src/db/repositories/portals.repository.ts` (`findManyWithStation` uses it).
- Edit: the other joined finders that built their own `ORDER BY` the same way (found in review): `connector-instances.repository.ts` (1), `field-mappings.repository.ts` (2), `portal-results.repository.ts` (1).

**Tests** (`npm run test:integration -- --testPathPattern …` in `apps/api`)
- `portal.router.integration.test.ts`: with `include=station`, a never-opened portal created after two opened ones comes last in `lastOpened` desc, and the opened ones are newest first; three never-opened portals come back in `id` order in the sort's direction (descending for a desc sort) across `limit=1` pages, with no repeat or skip; `mine=true&include=station` (the launcher's params) agrees.
- `portals.repository.integration.test.ts`: `findMany` with `include: ["station"]` orders as above and matches the plain `findMany` (the repository path the router uses).
- The existing ordering tests (#1075, #433, keyset) stay green, proving the extraction changed nothing for the plain list.

## Smoke (manual, against your dev stack)

1. As the e2e owner, open two portals in turn (Playground, then Administrate), then create a third that's never opened: `insert into portals …` with `last_opened` NULL, or a portal created by the API without opening it.
2. Open the dashboard. Expected: Recent portals lists Administrate's portal, then Playground's, then the never-opened one last.
3. Open the header launcher's station menu (or the command palette's Recent portals). Expected: the last-used station is Administrate, not the never-opened portal's.
4. Open another portal, return to the dashboard. Expected: it moves to the top.

## Out of scope

- Ranking never-opened portals by creation time (`COALESCE`), which #1080's "Last portal" uses for a different question.
- Keyset paging on the `include=station` path (it pages by offset today; nothing asks for keyset there).
