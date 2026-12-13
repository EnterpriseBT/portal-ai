-- #1283: the contract half of #1277's expand/contract. Nothing has read or
-- written this column since #1277 bundled connector icons into the app, which
-- shipped in v1.7.0, so no running task selects it when this applies.
-- IF EXISTS: a dev database that ran #1277's first draft, or was synced with
-- `db:push` since, already lost it.
-- destructive-ok: column unread since #1277 (shipped in v1.7.0)
ALTER TABLE "connector_definitions" DROP COLUMN IF EXISTS "icon_url";
