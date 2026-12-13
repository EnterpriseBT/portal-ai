# unzipper via exceljs fails the API image gate — Condensed design (#1289)

**Issue:** [EnterpriseBT/portal-ai#1289](https://github.com/EnterpriseBT/portal-ai/issues/1289) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Every Deploy Dev since 2026-12-09 fails at the API image's Trivy gate on `unzipper@0.10.14` (CVE-2026-59972, HIGH, Zip Slip; fixed in 0.12.5). `exceljs@4.4.0`, the latest exceljs, pins it, so app-dev's API is stuck on the build before #1257 while the web app and infra keep deploying, and the epic #1175 app-dev check that gates the next prod release can't run. The fix forces `exceljs`'s `unzipper` up to the patched line with a root `overrides` entry. Touches the root `package.json` / `package-lock.json` and `docs/SUPPLY_CHAIN.md`; no source change.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The pin | `exceljs@4.4.0` → `unzipper@0.10.14` (`npm ls unzipper`) | the only `unzipper` in the tree |
| The live call | `node_modules/exceljs/lib/stream/xlsx/workbook-reader.js:82` | `unzip.Parse({forceStream: true})`; 0.12.5 keeps `forceStream` (`lib/parse.js:159`) |
| Our caller | `apps/api/src/services/workbook-adapters/xlsx.adapter.ts:186` | XLSX uploads read through ExcelJS' streaming `WorkbookReader` (#997) |
| Root overrides | `package.json:59` | only `@types/react*` today |
| The image install | `apps/api/Dockerfile:11,17,40,45` | copies the root `package.json` + lockfile and runs `npm ci`, so a root override reaches the image |
| The gate | `.github/actions/image-gate`, policy in `docs/SUPPLY_CHAIN.md` → "Patch SLA" / "Exceptions" | fixable HIGH blocks the deploy; High SLA 30 days |

## Decision — override, not exception or replacement

- **Root `overrides` scoped to exceljs** (`"exceljs": { "unzipper": "^0.12.5" }`): ships the fix now, one line, no code change. Risk: exceljs was written against 0.10; the one API it uses (`Parse` with `forceStream`) is unchanged in 0.12, and 0.12 swaps `readable-stream`/`fstream` for Node's own streams. The XLSX tests prove it.
- *Trivy exception:* refused. The path is reachable: a user-uploaded XLSX goes through `unzipper.Parse`. The exception policy needs "not reachable".
- *Replace exceljs / wait for upstream:* exceljs 4.4.0 is current, and a reader swap is far bigger than the bug.

Chosen: the scoped override, kept until exceljs's own range includes a fixed `unzipper`. `docs/SUPPLY_CHAIN.md` → "Patch SLA" gains one paragraph naming this as the fix for a fixable package a direct dependency pins below the patch.

## Plan — 1 slice

**Files**
- Edit: `package.json` — `overrides.exceljs.unzipper: "^0.12.5"`.
- Edit: `package-lock.json` — `npm install`, then a second `npm install` to confirm the lock is stable; `npm ls unzipper` shows `0.12.5` (overridden).
- Edit: `docs/SUPPLY_CHAIN.md` — the override paragraph under "Patch SLA".
- New: `release-notes/unreleased/1289-unzipper-image-gate.md` — `kind: none`.

**Tests** (no new test; the existing XLSX path is the proof)
- `npm run test:unit --workspace @portalai/api -- --testPathPattern 'xlsx-adapter|file-upload-parse.processor|workbook-cache'`
- `npm run test:integration --workspace @portalai/api -- --testPathPattern file-uploads.router`
- `npm run type-check`, `npm run lint:release-notes`.

## Smoke (manual, against your dev stack)

1. `npm ls unzipper` → `exceljs@4.4.0` → `unzipper@0.12.5 overridden`; no other `unzipper`.
2. Restart the API (`npm run dev`). Upload a multi-sheet XLSX through Connectors → File Upload; the region editor shows every sheet's cells, and Interpret → Commit lands the records.
3. After merge: **Deploy Dev** for the merge commit passes "Gate API image (linux/arm64)" and deploys the backend; app-dev's health check reports the new build — backend.

## Out of scope

- Replacing exceljs or its streaming reader.
- The web image (no `unzipper`) and any unfixed findings, which don't block the gate.
