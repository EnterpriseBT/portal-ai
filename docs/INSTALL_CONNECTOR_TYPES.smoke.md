# install-connector-types — Smoke Suite

Manual smoke test for [#1276](https://github.com/EnterpriseBT/portal-ai/issues/1276). An install chooses which connector types it offers with `CONNECTOR_TYPES` (Helm `connectors.active`). The others show as Inactive in the catalog, and their existing connections are read-only until the type is offered again. **Branch under test:** `feat/1276-install-connector-types` (PR [#1361](https://github.com/EnterpriseBT/portal-ai/pull/1361)).

Run **§Preflight** once. Each section then starts from the `CONNECTOR_TYPES` value it names. Changing the value takes three steps:

1. Edit `apps/api/.env`.
2. Run `npm run db:seed` from `apps/api/`.
3. Restart the API: stop `npm run dev` and start it again, or touch `apps/api/src/index.ts`.

A step tagged `— manual` needs a human. A step tagged `— backend` is a terminal, API or DB check outside the browser. Every other step is agent-walkable with `/smoke-walk`.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, set its type to `Bug`, and link this file's section in the body. The template is at the bottom.

---

## Preflight

### Environment

- [ ] `git checkout feat/1276-install-connector-types && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. The field-mapping contract changed, so the dev servers need the rebuilt core dist.
- [ ] No migration: `is_active` already exists on `connector_definitions`. The seed writes it.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`). With `CONNECTOR_TYPES` unset, the API log has `Connector types resolved` listing all five types: `sandbox`, `file-upload`, `google-sheets`, `microsoft-excel`, `rest-api`. — backend
- [ ] Sign in as the e2e owner. Login lands on the dashboard.

### Fixtures

- [ ] The `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:seed`). Its **Sandbox** connection, which every org is provisioned with, is the connection under test: it has entities with records, field mappings, and write enabled.
- [ ] Note one Sandbox entity with at least one record (alias **sandbox-entity**), and one column definition that a Sandbox field mapping uses (alias **sandbox-column**).
- [ ] A station with the Sandbox connection attached and the `data_query` toolpack (the e2e fixture's Playground station), with a curated view over **sandbox-entity** attached. The agent reads entities only through views, so §4's agent steps need it.
- [ ] Optional, for §4's REST step: a REST API connection in the org (any public JSON endpoint), made while `rest-api` is still offered.

### Reset between runs

- [ ] Unset `CONNECTOR_TYPES` in `apps/api/.env`, run `npm run db:seed` and restart the API. Every type is active again, and nothing was deleted.
- [ ] Delete any `smoke-1276-*` org created in §7. — backend

---

## §1 — The setting and the seed

- [ ] Set `CONNECTOR_TYPES=file-upload,rest-api`, run `npm run db:seed` and restart the API. The log reads `Connector types resolved` with `["file-upload","rest-api"]`. — backend
- [ ] In `npm run db:studio` → `connector_definitions`, `is_active` is `true` for `file-upload` and `rest-api`, and `false` for `sandbox`, `google-sheets` and `microsoft-excel`. — backend
- [ ] Run `npm run db:upgrade` from `apps/api/`. It prints `UPGRADE COMPLETE`, and the three types stay `is_active = false`: an upgrade never brings back a type the setting leaves out. — backend
- [ ] Set `CONNECTOR_TYPES=` (set, but empty) and start the API. It exits, and the log reads `Connector types config is invalid — refusing to start` with `code: CONNECTOR_TYPES_CONFIG_INVALID`. — backend
- [ ] Set `CONNECTOR_TYPES=file-upload,google-sheet` (misspelled) and start the API. It exits the same way, and the error names `google-sheet`. `npm run db:upgrade` prints `UPGRADE FAILED`, and `connector_definitions` is unchanged. — backend
- [ ] Helm: `helm template deploy/helm/portalai --set 'connectors.active={file-upload,rest-api}' | grep CONNECTOR_TYPES` renders `CONNECTOR_TYPES: "file-upload,rest-api"`. Without the `--set`, there is no such line. `--set 'connectors.active={ftp}'` fails the values schema. — backend

## §2 — The catalog

Start with `CONNECTOR_TYPES=file-upload,rest-api`.

- [ ] Open **Connectors → Catalog**. All five types are listed, with no filter applied by default.
- [ ] **File Upload** and **API** cards show **Connect**.
- [ ] **Sandbox**, **Google Sheets** and **Microsoft 365 Excel** cards show a disabled **Inactive** button. Hovering it or focusing it with Tab shows the tooltip "Not available on this install". Clicking it does nothing.
- [ ] Each inactive card's Status chip reads "Inactive".
- [ ] Signed in as someone without permission to create connections, the inactive cards show no button at all. The e2e member can create connections in e2e-fixture, so this needs a role without that permission. — manual

## §3 — Creating a connection of an inactive type is refused

Start with `CONNECTOR_TYPES=file-upload,rest-api`.

- [ ] From the page (DevTools console, with the signed-in token), `POST /api/connector-instances` with the Sandbox definition's id. The answer is `409 CONNECTOR_TYPE_NOT_OFFERED`, "Sandbox isn't available on this install.", and no row is added to `connector_instances`.
- [ ] `POST /api/connectors/google-sheets/authorize` → `409`, "Google Sheets isn't available on this install." The same with `microsoft-excel` → "Microsoft 365 Excel isn't available on this install."
- [ ] OAuth callback: with Google Sheets offered, click Connect on Google Sheets and stop on Google's consent screen. Remove `google-sheets` from `CONNECTOR_TYPES`, reseed and restart the API, then finish consent. The popup shows the failure page saying Google Sheets isn't available on this install, and no Google Sheets connection is created. — manual
- [ ] File upload: set `CONNECTOR_TYPES=rest-api`, reseed and restart. On the catalog, File Upload shows Inactive. `POST /api/file-uploads/presign` with one CSV file answers `409`, "File Upload isn't available on this install."
- [ ] Agent: in the Playground station, prompt **"Create a new entity called Smoke Test on the Sandbox connector."** The station has no writable connection, so the write tools aren't offered and no tool call is made. The agent says it can't, because Sandbox's connector type isn't available on this install, and doesn't point at plans or billing. No entity is created.
- [ ] `GET /api/connector-config` answers `google: null` while `google-sheets` is left out. With `google-sheets` back in (and its keys set), `google` is an object again. — backend

## §4 — An existing connection of an inactive type is read-only

Start with `CONNECTOR_TYPES=file-upload,rest-api`, so Sandbox is inactive.

- [ ] Open the **Sandbox** connection page. An info notice reads: "This connector type isn't available on this install. Its data stays readable; syncing and changes are paused until the install offers it again."
- [ ] Edit, Edit layout plan and Create entity are disabled. Each one's tooltip reads "Not available on this install". The capability flags can't be changed.
- [ ] **Delete** on the connection page is still enabled (don't confirm it; §6 needs the connection).
- [ ] Open **sandbox-entity**. Its records list and count match before the change.
- [ ] On **sandbox-entity**, Edit, Delete, Add record and Clear records are disabled with "Not available on this install". Re-validate is still enabled.
- [ ] Open one record. Edit and Delete are disabled with "Not available on this install".
- [ ] Open **sandbox-column** (Columns → the column). Its Sandbox field-mapping row's Edit and Delete icons are disabled with "Not available on this install".
- [ ] In the Create Entity dialog (from the Entities page), the connection picker doesn't list the Sandbox connection.
- [ ] From the page, `POST /api/connector-entities/<sandbox-entity id>/records` with `{"normalizedData":{}}` answers `409 CONNECTOR_TYPE_NOT_OFFERED`. `POST …/records/import` with `{}` answers the same.
- [ ] Agent, in the Playground station: **"How many records are in <sandbox-entity label>?"** The agent answers with the count: reads still work.
- [ ] Agent: **"Add a record to <sandbox-entity label> with name Smoke."** The agent says the connection is read-only because its type isn't available on this install. No record is added.
- [ ] REST step (only if you made the optional REST connection): set `CONNECTOR_TYPES=file-upload`, reseed and restart. On the REST connection page, Sync and an endpoint card's **Test** are disabled with "Not available on this install". `POST /api/connector-instances/probe-endpoint-draft` with `{}` answers `409`, "API isn't available on this install."
- [ ] A view or portal that reads **sandbox-entity** still shows its rows.

## §5 — Offering the type again

- [ ] Unset `CONNECTOR_TYPES`, reseed and restart the API.
- [ ] The Sandbox connection page has no notice. Edit, Edit layout plan and Create entity are enabled again.
- [ ] In `db:studio` → `connector_instances`, the Sandbox row's `enabled_capability_flags` is unchanged from before §1. — backend
- [ ] On **sandbox-entity**, add a record, edit it, then delete it. Each one succeeds.
- [ ] The catalog shows Connect on all five cards.

## §6 — Deleting a connection of an inactive type

- [ ] With `CONNECTOR_TYPES` unset, create a throwaway **File Upload** connection by uploading any small CSV.
- [ ] Set `CONNECTOR_TYPES=rest-api`, reseed and restart. The File Upload connection's page shows the notice.
- [ ] Delete that File Upload connection from its page. It succeeds, and it leaves the Connectors list.

## §7 — Provisioning without the Sandbox

- [ ] With `CONNECTOR_TYPES=file-upload,rest-api`, run `npm --workspace @portalai/api run db:seed:org -- --name smoke-1276-nosandbox --owner-email <your e2e owner email>`. It completes. — backend
- [ ] That org has no row in `connector_instances`, and it has its Administrate and Playground stations, with Playground having no connector attached. — backend
- [ ] With `CONNECTOR_TYPES` unset, the same command with `--name smoke-1276-sandbox` creates an org with its Sandbox connection, as before. — backend

## §8 — Unchanged for types that can't write

With `CONNECTOR_TYPES` unset:

- [ ] From the page, `POST /api/connector-instances` for a REST API definition with `"enabledCapabilityFlags": {"read": true, "write": true}` answers `400 CONNECTOR_INSTANCE_CAPABILITY_NOT_SUPPORTED`, "This connector type does not support writes". This is the same refusal an edit gives.
- [ ] An existing Google Sheets, Microsoft Excel or REST connection's entity page still offers no Add record or record edit. — manual (needs a real vendor connection)

## §9 — Docs and Help

- [ ] **Help → Troubleshooting**: searching "connector inactive" finds "A connector shows Inactive, or its sync and edits are paused".
- [ ] **Help → FAQ**: "What is Portals AI and what can I do with it?" says a self-hosted install may offer only some sources.
- [ ] **Help → Version history**, unreleased notes, or `release-notes/unreleased/1276-install-connector-types.md`: the note is present. — manual
- [ ] `deploy/helm/portalai/README.md` has the `connectors.active` row and the "Offering fewer connector types" note. `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 names `CONNECTOR_TYPES` on the Google, Microsoft and REST rows. — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · `CONNECTOR_TYPES` value: · Identifiers (org/connection/entity ids):
