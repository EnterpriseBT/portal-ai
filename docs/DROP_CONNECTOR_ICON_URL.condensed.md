# Drop connector_definitions.icon_url — Condensed design (#1283)

**Issue:** [EnterpriseBT/portal-ai#1283](https://github.com/EnterpriseBT/portal-ai/issues/1283) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The contract half of #1277's expand/contract. #1277 bundled connector icons into the app and stopped reading and writing `connector_definitions.icon_url`, leaving the column so the previous release's API tasks could still select it while a deploy or a Helm upgrade migrated first. v1.7.0 carries #1277 (the epic squash `963c77d86` is in the tag) and has been live on prod and app-dev since 2026-12-13, so nothing selects the column any more. This drops it. Touches `apps/api` (one migration and its generated snapshot and journal) and the Helm README's upgrade-order list.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The column | `apps/api/drizzle/0008_create_connector_definitions.sql:17` | `"icon_url" text`, nullable |
| Drizzle table | `apps/api/src/db/schema/connector-definitions.table.ts` | already has no `icon_url` (#1277) |
| Latest snapshot | `apps/api/drizzle/meta/0152_snapshot.json:740` | still lists `icon_url` on `public.connector_definitions`, so `db:generate` emits the drop |
| Readers | `git grep icon_url v1.7.0 -- apps/*/src packages/core/src` | none; core's model test asserts `iconUrl` is absent (`packages/core/src/__tests__/models/connector-definitions.model.test.ts:128`) |
| Precedent | `apps/api/drizzle/0143_drop-org-default-station.sql` | `DROP COLUMN IF EXISTS`, a header naming the expand half, and `-- destructive-ok:` for `lint:migrations` |
| Upgrade-order list | `deploy/helm/portalai/README.md:428-436` | "Upgrade through each release listed here, in order", with the #1114 → #1118 entry |
| Local DB | `information_schema.columns` | still has the column, so the smoke can show both a real drop and a no-op |

## Decision — one generated migration, 0143's shape

- **Generate, then edit:** `npm run db:generate -- --name drop-connector-icon-url` writes `0153_drop-connector-icon-url.sql` with the matching snapshot and journal (the migration, `_journal.json` and `0153_snapshot.json` commit together). Change its `DROP COLUMN` to `DROP COLUMN IF EXISTS`, because a dev database that ran #1277's first draft, or was `db:push`ed since, already lost it. Add 0143's header and the `destructive-ok` line.
- *A hand-written SQL file without generating:* refused, since the snapshot would keep `icon_url` and the next `db:generate` would emit the drop again.
- Release order: this ships in the release after v1.7.0, which is now live. Residency installs must upgrade through v1.7.0 first, so the Helm README gains that entry and the next release's notes say it. `kind: none` release note, since nothing changes for users.

## Plan — 1 slice

**Files**
- New: `apps/api/drizzle/0153_drop-connector-icon-url.sql`, `apps/api/drizzle/meta/0153_snapshot.json`; edit `apps/api/drizzle/meta/_journal.json` (all from `db:generate`, SQL edited as above).
- Edit: `deploy/helm/portalai/README.md`: an entry under "Upgrade through each release listed here": v1.7.0 (connector icons bundled, #1277) before any release that drops `connector_definitions.icon_url` (#1283).
- New: `release-notes/unreleased/1283-drop-connector-icon-url.md`: `kind: none`.

**Tests**
- `npm run lint:migrations` (the `destructive-ok` reason is present), `npm run type-check --workspace @portalai/api`.
- `npm run test:unit --workspace @portalai/api -- --testPathPattern 'seed|connector-definition'` and `npm run test:integration --workspace @portalai/api -- --testPathPattern 'connector-definition'`; the integration suite builds a fresh database from every migration in CI, which is the "didn't have it" path for `IF EXISTS`.

## Smoke (manual, against your dev stack)

1. Before: `psql` → `\d connector_definitions` lists `icon_url`. Run `npm run db:migrate` in `apps/api`: it applies 0153, and `\d connector_definitions` no longer lists `icon_url` — backend.
2. Run the migration's SQL again by hand (`psql -f apps/api/drizzle/0153_drop-connector-icon-url.sql`): it succeeds with a notice that the column doesn't exist, not an error — backend.
3. Restart the API and run `npm run db:seed`: it completes. Open Connectors → New connector: every connector type shows its bundled icon, and an existing connector's page loads.

## Out of scope

- Anything else about connector icons (#1277 shipped them).
- Other expand/contract leftovers: none are pending in the release-checklist memory.
