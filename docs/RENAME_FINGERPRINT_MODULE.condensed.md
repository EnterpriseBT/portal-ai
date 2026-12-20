# Rename the workbook fingerprint module — Condensed design (#1401)

**Issue:** [EnterpriseBT/portal-ai#1401](https://github.com/EnterpriseBT/portal-ai/issues/1401) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Vite's dev server and the web Storybook serve every module as its own URL, so the browser fetches `/@fs/workspace/packages/spreadsheet-parsing/dist/workbook/fingerprint.js`. Tracker blockers (Dia's built-in one, uBlock Origin and Brave Shields with their default lists) match any `fingerprint.js` as a fingerprinting script and cancel the request. Everything that imports it fails: the web app never renders and 63 of 128 web stories fail to load. The fix renames the file only. Production bundles have hashed chunk names and aren't affected. Package touched: `@portalai/spreadsheet-parsing`. API and web import it unchanged.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The module | `packages/spreadsheet-parsing/src/workbook/fingerprint.ts` (39 lines) | exports `computeWorkbookFingerprint` only |
| Its only importer | `packages/spreadsheet-parsing/src/workbook/index.ts:13` | `export { computeWorkbookFingerprint } from "./fingerprint.js";` |
| Fingerprint schema | `packages/spreadsheet-parsing/src/plan/workbook-fingerprint.schema.ts` | loads today without being blocked; stays as is |
| Tests | `packages/spreadsheet-parsing/src/workbook/__tests__/workbook.test.ts` | import from `../index.js`, not the file itself |

No other source file imports `./fingerprint.js` directly (grep over `packages/*/src` and `apps/*/src`). The package build (`npm run build`) runs `clean` first, so no stale `dist/workbook/fingerprint.js` is left behind.

## Decision: the new file name

Options: `workbook-signature.ts` (the issue's suggestion), `workbook-fingerprint.ts` (mirrors the schema's name), or `compute-fingerprint.ts`. Any name that still contains `fingerprint` depends on how loosely each filter list matches. The schema file shows `workbook-fingerprint.schema.js` gets through today, but another list could be looser.

**Decision: `workbook/workbook-signature.ts`.** No common filter list matches "signature", so the name doesn't rely on any list's matching rules. The exported `computeWorkbookFingerprint` and the layout plan's `fingerprint` field keep their names, since blockers match URLs and not identifiers.

## Decision: a one-time check, no guard test

The issue asks for a check that no other module the web app loads in dev has a blocker-matched name. Run over `apps/web/src`, `packages/core/src` and `packages/spreadsheet-parsing/src` for `fingerprint`, `analytic`, `track`, `ads`, `advert`, `beacon`, `pixel`, `telemetry`, `metrics`, `stats`, `cookie`, `consent`, `popup` and `banner`. The only hits are the fingerprint files above, five `*Banner.component.tsx` files and `oauth-popup.util.ts`. None of those matches the script-name rules these lists apply to first-party URLs, and the issue reports that every other story loads with the blocker on. Smoke step 1 confirms there are no other `ERR_BLOCKED_BY_*` errors.

**Decision: no guard test.** A name blacklist we keep ourselves wouldn't follow the filter lists as they change, and a recurrence shows up at once as a blank dev app.

## Plan: one slice

**Files**
- `git mv packages/spreadsheet-parsing/src/workbook/fingerprint.ts packages/spreadsheet-parsing/src/workbook/workbook-signature.ts` (content unchanged).
- Edit `packages/spreadsheet-parsing/src/workbook/index.ts:13` → `from "./workbook-signature.js"`.
- Add `release-notes/unreleased/1401-rename-fingerprint-module.md` with `kind: none`, since `packages/spreadsheet-parsing/src` changes.

**Tests**: in `packages/spreadsheet-parsing`, run `npm run build`, `npm run type-check`, `npm run lint` and `npm run test:unit` (the existing `workbook.test.ts` covers `computeWorkbookFingerprint` through the barrel). Then run the root `npm run build` so the API and web build against the renamed dist, and `npm run lint:release-notes`.

## Smoke (manual, against your dev stack)

1. Rebuild the package (`npm run build -w @portalai/spreadsheet-parsing`), then run `npm run dev` with Dia's blocker on (or uBlock Origin with its default lists). Hard-reload `http://localhost:3000`. The app renders, and the console and network panel show no `ERR_BLOCKED_BY_*` errors.
2. With the same blocker on, run `npm run storybook` and open the web Storybook (`:7007`). The D3Widget story and the RegionEditor `BindingEditorPopover` story both load. Spot-check a few more stories that failed before.
3. In the network panel, the request is now `…/dist/workbook/workbook-signature.js`, and no request ends in `fingerprint.js`.
4. Upload a spreadsheet in a file-upload connector and reach the region editor. Interpretation still works, so the fingerprint is still computed through the renamed module.

## Out of scope

- Renaming the fingerprint concept, `computeWorkbookFingerprint` or the plan's `fingerprint` field: blockers match file URLs, not identifiers.
- `plan/workbook-fingerprint.schema.ts`: it isn't blocked today.
- Production builds: chunk names are hashed.
- A standing name-guard test (see the second decision above).
