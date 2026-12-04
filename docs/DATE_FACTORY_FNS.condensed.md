# Remove DateFactory.fns — Condensed design (#1217)

**Issue:** [EnterpriseBT/portal-ai#1217](https://github.com/EnterpriseBT/portal-ai/issues/1217) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `DateFactory` re-exports the whole date-fns namespace as `readonly fns = dateFns`. The web app uses `DateFactory` on eager pages (`DateFactory.relativeTime` on the dashboard cards), and a bundler can't tree-shake a namespace object held in a property. So all of date-fns (~81 KB raw, ~20 KB brotli) stays in the first load, though web never calls `fns`. #1131 measured it and left it out of scope because removing it changes core's API. Packages: `packages/core` (the class and its tests) and `apps/api` (the one runtime user, plus its own `date-fns` dependency).

## Current shape

| Piece | Location | Note |
|---|---|---|
| The namespace import and property | `packages/core/src/utils/date.factory.ts:1, 52` | `import * as dateFns from "date-fns"` · `readonly fns = dateFns` |
| JSDoc example | `date.factory.ts:28-30` | `dates.fns.format(…)`, `dates.fns.addDays(…)` |
| Named wrappers (stay) | `date.factory.ts:2-10` (named imports), `:91…` (`format`, `add`, `sub`, `startOfDay`, …), `:162` (`relativeTime`) | added as named imports in #1131 |
| The API's use | `apps/api/src/utils/coercion.util.ts:1, 4, 158, 167, 172, 181` | `utcDateFactory.fns.isValid` (×3), `.fns.parse` (×1); `toTZDate` stays on the factory |
| API dependencies | `apps/api/package.json` | no `date-fns`; it resolves through core's hoisted `date-fns ^4.1.0` (`packages/core/package.json:143`) |
| Core tests | `packages/core/src/__tests__/utils/date.util.test.ts:26-36, 225-229` | `factory.fns.format/addDays/startOfMonth` |
| API tests | `apps/api/src/__tests__/utils/coercion.util.test.ts` | the date coercion contract, unchanged |

## Decision — remove `fns` outright

- **A.** Keep `fns` and add a lint rule against using it in web. That doesn't help: the property itself pins the namespace whether anyone reads it or not.
- **B.** Remove `fns`, and have the two users import from `date-fns` directly.

**Chosen: B**, with no compatibility getter (the no-aliases rule). `DateFactory` keeps its named wrappers and `tzContext`. Its JSDoc example shows calling a `date-fns` function with `{ in: factory.tzContext }`. The API declares `date-fns` (same range as core, `^4.1.0`) so it doesn't depend on hoisting, the lesson from #1131's `lodash-es` check.

## Plan — 1 slice

**Files**
- Edit: `packages/core/src/utils/date.factory.ts` (drop the namespace import and `fns`; update the JSDoc).
- Edit: `packages/core/src/__tests__/utils/date.util.test.ts` (import `format`, `addDays`, `startOfMonth` from `date-fns`; the "exposes fns" assertions become "is not a namespace carrier": `"fns" in factory` is `false`).
- Edit: `apps/api/src/utils/coercion.util.ts` (`import { isValid, parse } from "date-fns"`); `apps/api/package.json` + `package-lock.json` (`date-fns`).
- Edit: `apps/web/bundle-budget.json` (`--write-baseline`, after a full root build).
- New: `release-notes/unreleased/1217-date-factory-fns.md` (`kind: none`: no user-visible change; the speed-up is covered by #1131's note, which hasn't shipped yet).

**Tests** (npm scripts):
- `cd packages/core && npm run test:unit -- --testPathPattern='date'`;
- `cd apps/api && npm run test:unit -- --testPathPattern='coercion'`;
- `npm run build` (root) and `npm run lint:web-bundle`, ratcheted;
- `grep -rn "\.fns\b"` over `apps/` and `packages/` source returns nothing;
- a second `npm install` leaves the lockfile unchanged.

## Smoke (manual, against your dev stack)

1. `npm run lint:web-bundle` after a fresh `npm run build`. Expected: the initial total is below 360,325 B, and the ratchet note prints.
2. A sourcemap build of web (`npx vite build --sourcemap --outDir <scratch>`) attributes no more than a few KB of the entry chunk to `date-fns` (it was ~81 KB raw). — backend
3. The dashboard's "Opened … ago" / "Last portal … ago" labels still render on Recent portals and Favourite stations.
4. Import a CSV with a date column bound to a format (e.g. `MM/dd/yyyy`): the dates land as before (the API's `parse`/`isValid` path).

## Out of scope

- Lazy-loading highlight.js.
- Any change to `DateFactory`'s behaviour or time zones.
