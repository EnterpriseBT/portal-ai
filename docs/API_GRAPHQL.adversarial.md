# api-graphql — Adversarial Review

Adversarial probes for [#1164](https://github.com/EnterpriseBT/portal-ai/issues/1164): the API connector's GraphQL mode, per-endpoint sync limits with truncation, the pagination guards, and the editor-style GraphQL fields. **Branch under test:** `feat/1164-api-graphql` (PR [#1219](https://github.com/EnterpriseBT/portal-ai/pull/1219)).

Steps tagged `— backend` are API or DB probes outside a browser walk; each names the request to send, or the suite that already holds it. Steps tagged `— manual` need a human. Every other step can be walked by `/smoke-walk docs/API_GRAPHQL.adversarial.md`.

## Preflight

### Environment

- [ ] The smoke preflight (`docs/API_GRAPHQL.smoke.md`): branch checked out, migration `0147` applied, core rebuilt, `npm run dev` restarted.
- [ ] For `— backend` probes, an API token from the signed-in tab (`auth0spajs` in localStorage) and an endpoint id: `GET /api/connector-instances/<id>/api-endpoints`.

### Fixtures

- [ ] The e2e owner in `e2e-fixture`. Public upstreams: SWAPI GraphQL `https://swapi-graphql.netlify.app/graphql`, and PokeAPI `https://pokeapi.co`.
- [ ] For §4 and §5: the e2e member fixture, and a second org (any other `e2e-fixture` org id from `organizations`).

### Reset between runs

- [ ] Delete the connectors the probes create (names start `Adv 1164`).

## §1 — Boundary and limit inputs

- [ ] Over the wire, bypassing the form: `POST /api/connector-instances/<id>/api-endpoints` with `pagination: { strategy: "cursor", …, maxPages: 0 }`, then `maxPages: 1001`, then `maxRecords: 1000001`, then `maxPages: 2.5`. Each is refused (400 `REST_API_INVALID_CONFIG`, naming the field and the platform limit where one applies), and no endpoint row is written. — backend
- [ ] `maxPages: 1000` and `maxRecords: 1000000` are accepted. A sync that reaches 1,000 pages with `maxPages: 1000` stops as truncated instead of failing at the ceiling. — backend (`budget.test.ts` "a user maxPages equal to the ceiling truncates instead of throwing")
- [ ] A GraphQL `query` of 32,769 characters is refused (400). An empty query is refused ("A GraphQL endpoint needs a query."). — backend
- [ ] In the form, Max records `1` on a GraphQL endpoint with Pagination None, Query `query { allPeople(first: 20) { people { id name } } }`, records path `data.allPeople.people`, ID field `id`. Commit as `Adv 1164 One`. The sync imports exactly **1** record, and the connector page shows "…stopped at the 1-record limit." The cut came on the buffered path: a GraphQL endpoint is never streamed.

## §2 — Malformed and injection input

- [ ] Over the wire: `graphql.variables: { "after": "x-{{cursor}}" }`, then `{ "v": "{{apiKey}}" }`, then `{ "v": "{{ cursor }}x" }`. Each is refused (400: "Variables can only use {{cursor}} or {{pageNumber}}, as a whole value."). Nothing is spliced at sync time either: `buildGraphqlBody` refuses the same. — backend
- [ ] Over the wire: `graphql` on a `GET` endpoint, `bodyTemplate` on a `GRAPHQL` endpoint, `totalCount` on a `GRAPHQL` endpoint, and `relay` on a `GET` endpoint. Each is refused (400, naming the field). — backend
- [ ] In the form, type `<img src=x onerror=alert(1)>` and `</textarea><script>alert(1)</script>` into Query and Variables. They render as text in the highlighted editor. No dialog opens, and no `img` or `script` element appears under `[data-code-input]`.
- [ ] A cursor that holds quotes and backslashes (`a"b\c`) reaches the upstream as one JSON string, never breaking the request body. — backend (`graphql-request.util.test.ts` "never splices into text…")
- [ ] An endpoint header `Content-Type: text/plain` on a GraphQL endpoint is overridden: the request goes as `application/json`. — backend (`fetch-first-page.util.test.ts` "sends a GraphQL endpoint as POST with a JSON content type the endpoint's headers can't override")
- [ ] An upstream GraphQL error whose message holds markup (`<b>x</b><script>…`) shows as text in the probe's error, never as markup. Public upstreams can't be made to return one, and a local server is blocked by the guarded fetch. — manual (inspect the error alert's DOM against an upstream you control on a public host, or accept the React text rendering)

## §3 — Concurrency and races

- [ ] Editing an endpoint while its sync runs is refused (409 `ENTITY_LOCKED_BY_JOB`), the limits included. — backend (`rest-api.graphql.integration.test.ts` "editing the endpoint while its sync runs is refused")
- [ ] Press Sync now twice quickly on `Adv 1164 One`. Only one sync job runs, and the second press reports the sync already running. The record count stays exact (1), and no duplicate rows appear.

## §4 — Auth and permission boundaries

- [ ] As the e2e **member** (who can't write the connector's entities), `PATCH /api/connector-instances/<id>/api-endpoints/<entityId>` with `{ "config": { "pagination": { …, "maxPages": 1 } } }`. Refused (403, or 404 when the entity isn't readable to them), and the stored `pagination_config` is unchanged. — backend
- [ ] As the member, a `PATCH` switching `method` to `GRAPHQL` with a query is refused the same way. The PATCH merge-and-validate runs only after the write check, so it never reveals the stored config. — backend

## §5 — Multi-tenant isolation

- [ ] From the e2e owner, `PATCH` an endpoint of **another org's** connector with a GraphQL config and limits: 404, and the other org's row is unchanged. — backend (`api-endpoints.router.integration.test.ts` "api-endpoints by another org's entity id (#685)", which covers PATCH generally; rerun with a `graphql` body)
- [ ] `GET /api/connector-instances/<another org's instance id>`: 404. Its `lastSyncTruncation` (entity ids and labels) never reaches the caller. — backend

## §6 — State and lifecycle abuse

- [ ] Over the wire, `PATCH` a GraphQL endpoint with `{ "config": { "method": "GET", "path": "/items", "pagination": { "strategy": "none" } } }`. Accepted; the stored `graphql` is cleared (null) and the GET endpoint works. A `PATCH` setting `method: "GRAPHQL"` with no query is refused (400). — backend (`api-endpoints.router.integration.test.ts` GraphQL cases)
- [ ] A `PATCH` that leaves `recordsPath` out keeps it, and doesn't reset it to `""`. — backend (`api-endpoints.router.integration.test.ts` "a patch that leaves recordsPath out keeps it (#1164)")
- [ ] A truncated sync never deletes keyed records past the limit, and a keyless endpoint's truncated syncs leave exactly N rows (no copies). — backend (`rest-api.paginated.integration.test.ts`)
- [ ] An upstream that fails on page 2 (GraphQL `errors`) fails the sync, keeps page 1's records, and deletes nothing. The instance keeps its previous `lastSyncTruncation`. — backend (`rest-api.graphql.integration.test.ts`)
- [ ] Delete `Adv 1164 One` from Connectors while its "Sync limits" row shows. The delete goes through as for any connector, and nothing about it still shows afterwards.

## §7 — Misuse sequences

- [ ] **Relay without a cursor in the query.** GraphQL endpoint `Adv 1164 NoCursor`: Query `query { allPeople(first: 10) { people { id name } pageInfo { hasNextPage endCursor } } }` (no `$after`), Relay with pageInfo path `data.allPeople.pageInfo`, records path `data.allPeople.people`, ID field `id`. The upstream ignores the cursor variable, so every page is page 1. Commit (the commit's sync runs). Expected: the sync fails with **"The API returned the same page cursor twice, so pagination would never end."** after 2 requests, not at the 1,000-page ceiling, and the endpoint holds the 10 records from page 1 at most.
- [ ] **A wrong pageInfo path.** As above, with `$after` in the query but pageInfo path `data.people.pageInfo`. Expected: the probe or sync fails with "hasNextPage path "data.people.pageInfo.hasNextPage" not found in first-page response", naming the path.
- [ ] **A page parameter the upstream ignores.** PokeAPI endpoint `Adv 1164 Ignored`: path `/api/v2/pokemon`, `limit=20`, Pagination Page / offset (page style) with param `pagee`, records path `results`, ID field `name`. Every page is the first 20. Expected: the sync fails with **"The API returned the same page of records twice; check the page parameter."** after 2 requests.
- [ ] **The same, with no ID field.** The repeat guard needs an id, so a keyless endpoint pages until the ceiling. Don't walk this one against a public API (1,000 requests); it's held by `rest-api.adapter.test.ts` ("fails at the platform ceiling…"). — backend
- [ ] **Switching methods with a draft full of the other method's fields.** In the form, fill a POST body template, switch to GraphQL and fill a query, then switch back to GET and add. The endpoint saves as GET with no body template and no `graphql` (DB: `api_endpoint_configs.body_template` and `graphql` are null).
- [ ] **A placeholder in the wrong field.** Type `{{cursor}}` into the Query (not Variables). Add is accepted (the query is sent as written), and the hint says placeholders go in Variables. The upstream then receives the literal text `{{cursor}}`, and a GraphQL syntax error comes back through the `errors` handling as a clear failure, not a hang. — manual (judge whether the hint is enough)

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §7 Relay without a cursor; a page parameter the upstream ignores | Each failed cleanly with its own message after 2 requests, but the queue retried the job 3 times (attempts 3/3), calling the upstream again each time. A repeat is deterministic. | low | fixed-in-PR: the sync processor fails the repeat codes and the platform ceiling on the first attempt (`UnrecoverableError`, as for #931's blocked URL); GraphQL `errors` stay retryable |
| §1 `maxPages: 2.5` over the wire | Refused (400), but the message is "config.pagination: Invalid input": the pagination union hides the field-level issue | low | waived: still refused, and the form never sends a non-integer (`validatePaginationLimits`) |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
