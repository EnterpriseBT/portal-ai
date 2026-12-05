# api-graphql — Smoke Suite

Manual smoke test for [#1164](https://github.com/EnterpriseBT/portal-ai/issues/1164): the API connector's GraphQL mode (query, variables, Relay paging, `errors` handling), per-endpoint Max pages and Max records with truncation shown live and on the connector page, the editor-style GraphQL fields, and the "REST API" → "API" rename. **Branch under test:** `feat/1164-api-graphql` (PR [#1219](https://github.com/EnterpriseBT/portal-ai/pull/1219)).

Steps tagged `— manual` need a human. Steps tagged `— backend` are covered by a named suite in CI rather than a browser walk: they need a running sync's data or an upstream the walk can't control. Every other step can be walked by `/smoke-walk docs/API_GRAPHQL.smoke.md`.

## Preflight

### Environment

- [ ] `git checkout feat/1164-api-graphql && git pull --ff-only`
- [ ] `npm install`
- [ ] `cd apps/api && npm run db:migrate`, for **migration `0147_api-graphql-and-sync-limits`** (`api_endpoint_configs.graphql`, `connector_instances.last_sync_truncation`, the widened method and pagination checks). `npm run dev` seeds but doesn't migrate.
- [ ] `npm run build --workspace @portalai/core`, then `npm run dev` (API :3001, web :3000, site :3002). The predev seed renames the connector definition to "API". Restart the API if it was already running: it keeps stale core.
- [ ] Outbound HTTPS works from the API: `curl -s -X POST -H 'content-type: application/json' https://swapi-graphql.netlify.app/graphql -d '{"query":"{ allPeople(first:1){ totalCount } }"}'` returns `{"data":{"allPeople":{"totalCount":82}}}`.

### Fixtures

- [ ] Signed in as the e2e owner in the `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:auth`), which has permission to create connectors.
- [ ] Two public, unauthenticated upstreams:
  - **SWAPI GraphQL** `https://swapi-graphql.netlify.app/graphql`: `allPeople` is a Relay connection of 82 people;
  - **PokeAPI** `https://pokeapi.co/api/v2/pokemon?limit=20`: `{ count, next, results }`, with `next` a full URL.

### Reset between runs

- [ ] Delete the connectors this walk creates ("Smoke 1164 SWAPI", "Smoke 1164 Pokemon") from Connectors → Connected. Their entity keys must be free, since keys are unique across the org.

## §1 — GraphQL endpoint with Relay paging

- [ ] Connectors → Catalog: the definition card reads **API**, not "REST API". Its Connect opens a dialog titled **"Connect an API"**.
- [ ] Basics: Name `Smoke 1164 SWAPI`, Base URL `https://swapi-graphql.netlify.app`, Auth `None`, then Next. Add endpoint: key `swapi_people`, label `People`, path `/graphql`, Method **GraphQL**.
- [ ] Method GraphQL shows **Query** and **Variables (JSON)** in place of the body template, and **Record total (optional)** disappears.
- [ ] Click into Query, then click the `$first` chip, then `$after`. Each is inserted at the caret, as written. Replace the Query with:
  `query($first: Int, $after: String) { allPeople(first: $first, after: $after) { people { id name birthYear } pageInfo { hasNextPage endCursor } } }`
  It renders highlighted: keywords, `$variables` and strings in distinct colours, and the caret sits on the text as you type. — manual (visual: caret alignment and colours)
- [ ] Click into Variables (JSON) and type `{ "first": 10 }`. Put the caret inside the braces after `10` and click `{{pageNumber}}`: `"{{pageNumber}}"` is inserted with its quotes. Delete it again. Each chip column sits to the right of its field.
- [ ] Pagination strategy offers only **None (single page)** and **Relay (pageInfo)**. Choose Relay, then set pageInfo path `data.allPeople.pageInfo` and Cursor variable `after` (the default).
- [ ] Records path `data.allPeople.people`, ID field `id`, then **Preview response**: the raw JSON shows `data.allPeople.people` with 10 people (Luke Skywalker first) and a `pageInfo` with `hasNextPage: true`.
- [ ] Add the endpoint, then Next. The probe's review lists the columns **id**, **name** and **birthYear**. Bind them and commit.
- [ ] On the connector's page, Sync now. Expected: "Sync complete: 82 added, …" with no limit line. The Entities tab's People shows 82 records. DB truth: `entity_records` for the entity has 82 rows with `deleted IS NULL`.

## §2 — GraphQL errors

- [ ] Start a new API connector: Name `Smoke 1164 Errors`, the same base URL, Auth None. Add endpoint key `swapi_bad`, Method GraphQL, Query `{ person(id: "nope") { name } }`, Records path `data.person`, Pagination None.
- [ ] **Preview response** shows the raw reply, including `"errors": [{ "message": "No entry in local cache for …" }]`. The preview isn't refused.
- [ ] Add the endpoint, then Next to the probe. Expected: the step fails with **"The API returned GraphQL errors: No entry in local cache for …"**, and nothing is created. Cancel the dialog.
- [ ] A sync whose page 1 or page 2 returns `errors` fails with that message, writes nothing on page 1, and deletes nothing. — backend (`rest-api.graphql.integration.test.ts`: "a 200 with errors fails the sync…", "errors on page 2 fail the sync, keep page 1's records, and delete nothing")

## §3 — Sync limits and truncation

- [ ] New API connector: Name `Smoke 1164 Pokemon`, Base URL `https://pokeapi.co`, Auth None.
- [ ] Endpoint 1: key `poke_pages`, label `Pokemon`, path `/api/v2/pokemon`, query param `limit` = `20`, Method GET, Pagination **Next link in response body** with Next-URL path `next`, Records path `results`, ID field `name`, **Max pages `3`**.
- [ ] Endpoint 2: key `poke_records`, label `Pokemon (50)`, the same settings but **Max pages blank** and **Max records `50`**.
- [ ] Commit, then Sync now. Expected success toast: "Sync complete: 110 added, …", and under it:
  - "Pokemon: stopped at the 3-page limit, 60 records imported."
  - "Pokemon (50): stopped at the 50-record limit."
- [ ] The connector's page shows a **Sync limits** row with the same two lines. Entities: Pokemon has **60** records, Pokemon (50) has exactly **50**.
- [ ] DB truth: `connector_instances.last_sync_truncation` for the instance is a two-item array: `{ limit: "maxPages", value: 3, pagesFetched: 3, recordsImported: 60 }` and `{ limit: "maxRecords", value: 50, recordsImported: 50 }`, each with its `connectorEntityId` and `entityLabel`.
- [ ] A truncated re-sync keeps records past the limit from an earlier full sync. An upstream that ends exactly at the limit isn't truncated, and clears an earlier truncation. — backend (`rest-api.paginated.integration.test.ts` "a truncated re-sync keeps the records past the limit…", "an upstream that ends at the limit isn't truncated…"; `rest-api.adapter.test.ts` "isn't truncated when a page/offset upstream ends exactly at the limit…")
- [ ] A keyless endpoint's (no ID field) truncated syncs don't pile up copies. — backend (`rest-api.paginated.integration.test.ts` "a keyless endpoint's truncated syncs don't pile up copies")

## §4 — Form validation and strategy options

- [ ] In an Add endpoint form with Method GET, Pagination **Cursor**: Max pages `5000` and Max records `abc`, then Add. Expected: Max pages shows "Max pages can't be more than 1,000, the platform limit." and Max records shows "Enter a whole number of 1 or more.", both fields `aria-invalid="true"`, and the endpoint isn't added.
- [ ] Pagination **None**: only **Max records** is shown.
- [ ] Method GET never offers **Relay (pageInfo)**. Switching a Cursor endpoint to **GraphQL** resets Pagination to None.
- [ ] Method GraphQL with Variables `{ first: 10 }` (unquoted key), then Add: Variables shows "Variables must be valid JSON." and the endpoint isn't added. `{ "after": "x-{{cursor}}" }` shows "Variables can only use {{cursor}} or {{pageNumber}}, as a whole value."
- [ ] The API refuses the same over the wire (400 `REST_API_INVALID_CONFIG`, naming the platform limit). A PATCH can't leave a GraphQL endpoint without a query. — backend (`api-endpoints.router.integration.test.ts` "api-endpoints GraphQL and pagination limits (#1164)")
- [ ] Keyboard: Tab from Query reaches its chips, Tab and Enter on a chip inserts at the field's last caret and returns focus there, and Tab leaves each code field. — manual

## §5 — The platform ceiling and repeat guards

- [ ] With no limit, an upstream that never ends fails at 1,000 pages with "Pagination reached the platform limit of 1,000 pages… Set Max pages or Max records on this endpoint…". — backend (`rest-api.adapter.test.ts` "fails at the platform ceiling when an upstream never ends…")
- [ ] A repeated cursor, next link or (keyed) page fails with its own message before the ceiling, and never echoes the URL. — backend (`cursor`, `link-header`, `link-body`, `page-offset` iterator tests; `rest-api.paginated.integration.test.ts` "a repeated cursor fails with its own code and deletes nothing")
- [ ] Existing endpoints with no limits sync as before. — backend (the rest-api integration suites, unchanged cases)
- [ ] Editing an endpoint while its sync runs is refused (409 `ENTITY_LOCKED_BY_JOB`). — backend (`rest-api.graphql.integration.test.ts` "editing the endpoint while its sync runs is refused")

## §6 — "API" rename and Help

- [ ] Help → search **"REST"**: the FAQ **"Can I connect a REST or GraphQL API?"** is in the top results. Searching **"GraphQL"** finds it too.
- [ ] Help → Glossary → **Connector Definition** reads "…Excel on OneDrive, or an API (REST or GraphQL)."
- [ ] Help → Troubleshooting lists "An API sync stopped before importing everything", "An API sync fails at the 1,000-page limit", "An API sync fails because the API returned GraphQL errors" and "An API sync fails because a page repeats". None of them names a role.
- [ ] Dashboard → Getting started: the connector step reads "…Google Sheets, or an API…".
- [ ] Marketing site (`http://localhost:3002`): home says "pull from an API"; `/features/` says "APIs (REST or GraphQL)"; neither says "REST API". The glossary there matches the app's.
- [ ] No app, Help or site page says "REST API". — backend (`api-connector-copy.guard.test.ts` for Help; the copy diff for the rest)

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
