# API connector: GraphQL mode, pagination limits, "API" rename — Plan

**This is the TDD sequence for the #1164 contract:**
1. the core schemas and migration;
2. the shared page budget and termination guards;
3. truncation through the sync to the instance row;
4. the GraphQL request, `errors` and Relay pagination;
5. the web forms as pure UI with Storybook stories (the user's sign-off checkpoint);
6. the wired containers;
7. the "API" rename and Help.

Spec: `docs/API_GRAPHQL.spec.md`. Discovery: `docs/API_GRAPHQL.discovery.md`. Issue: #1164.

There are seven slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1164-api-graphql` / PR #1219**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly, `feedback_use_npm_test_scripts`), and locally only the touched files (`--testPathPattern`):

```bash
cd packages/core && npm run test:unit -- --testPathPattern='<pattern>'
cd apps/api && npm run test:unit -- --testPathPattern='<pattern>'
cd apps/api && npm run test:integration -- --testPathPattern='<pattern>'
cd apps/web && npm run test:unit -- --testPathPattern='<pattern>'
```

Each slice follows the same loop:
1. write failing tests;
2. make the smallest change that greens them;
3. run the focused tests;
4. `npm run lint && npm run type-check` at the boundary, plus a **root `npm run build`** whenever core changed (a core model field ripples into web and site fixtures);
5. move to the next slice.

**Sequencing rationale.** Backend first, leaf logic before wiring, UI pure before containers.
- **Slice 1:** the contract every later slice reads: core schemas, ceilings, `SyncTruncation`, the DB columns, the migration, and the endpoint routes' round-trip. It also adds the release note, since it is the first shipped-source change.
- **Slice 2:** `PageBudget` and the guards, as pure iterator logic against the existing strategies. It needs slice 1's limit fields.
- **Slice 3:** wires the budget into the sync. Truncation reaches the job result and the instance row, and the reap is skipped. It needs slices 1–2.
- **Slice 4:** GraphQL (body, `errors`, `relay`). It needs the budget (2) and the sync wiring (3), since a relay sync runs through both.
- **Slice 5:** the web pure UI and Storybook stories. It needs only core types (1), so it could run earlier, but it sits here so the stories show the finished contract. **Implementation pauses after this slice until the user signs off on the stories.**
- **Slice 6:** web containers, the SDK mapping and the instance view. It needs 1–5.
- **Slice 7:** the copy rename, Help, site, troubleshooting and FAQ, plus the fixture strings across suites. It is last because it touches the most files and changes no behaviour.

---

## Slice 1 — Core contract, columns and migration

The new schemas, the ceilings, the truncation shape, two nullable columns and the widened CHECKs. The endpoint routes store and return `graphql` and the limits. Nothing reads them at sync time yet.

**Files**
- Edit: `packages/core/src/models/api-connector.model.ts`:
  - `PAGINATION_MAX_PAGES_CEILING`, `PAGINATION_MAX_RECORDS_CEILING`, the limit fields on every strategy, `PaginationRelaySchema`;
  - `ApiGraphqlRequestSchema`, `ApiEndpointMethodSchema`, the `graphql` field;
  - the new refines (spec → "Core" table) and `SyncTruncationSchema`.
- Edit: `packages/core/src/models/job.model.ts` (`truncated`) and `packages/core/src/models/connector-instance.model.ts` (`lastSyncTruncation`, optional).
- Edit: `packages/core/src/contracts/api-connector.contract.ts`, only if a body doesn't compose the endpoint schema.
- Edit: `apps/api/src/db/schema/api-endpoint-configs.table.ts` (`graphql`, both CHECKs), `connector-instances.table.ts` (`lastSyncTruncation`), `zod.ts`, `type-checks.ts`.
- New: `apps/api/drizzle/0147_api-graphql-and-sync-limits.sql` (via `npm run db:generate -- --name api-graphql-and-sync-limits`, then the `-- destructive-ok` lines on both CHECK drops), plus `meta/_journal.json` and the snapshot.
- Edit: `apps/api/src/routes/api-endpoints.router.ts`. The `method` cast at `:99` widens, and create and patch write and read `graphql`.
- Edit: `apps/api/src/adapters/rest-api/pagination/index.ts`. `resolveIterator` gets a `relay` arm that throws `REST_API_PAGINATION_INVALID` ("Relay pagination isn't available yet") until slice 4. That keeps the switch exhaustive without a forward dependency.
- Edit: `apps/web/src/workflows/RestApiConnector/ApiEndpointForm.component.tsx`, type only: `EndpointDraft.method` widens if type-check demands it. No UI yet.
- New: `release-notes/unreleased/1164-api-graphql.md` (`kind: feature`, the spec's sentence).

**Steps**
1. **Tests (spec → Core).**
   - `api-connector.model.test.ts` gets the 14 schema cases and the `SyncTruncationSchema` case.
   - `api-connector.contract.test.ts` gets its 3.
   - `job.model.test.ts` gets its 1.
   - An API integration round-trip in `apps/api/src/__tests__/__integration__/routes/api-endpoints.router.integration.test.ts`: create a GRAPHQL endpoint with a relay config and limits, read it back unchanged; a limit above the ceiling is a 400 naming the field.

   Run; they fail.
2. **Implement** the schemas, then the table, migration and type checks, then the router mapping. `npm run db:migrate` locally. Green.
3. Lint, type-check and the root build.

**Done when:** the slice-1 schema cases and the round-trip pass, the migration applies on a fresh DB in CI, and no sync path reads the new fields.

**Risk:** a fixture somewhere builds a `ConnectorInstance` literal, and `lastSyncTruncation` is optional so it can't break it. Check the root build anyway (memory: required model fields broke create paths before).

---

## Slice 2 — `PageBudget` and termination guards

The one place limits and the ceiling are enforced, and the guards in the existing iterators. Unit-level only.

**Files**
- New: `apps/api/src/adapters/rest-api/pagination/budget.ts` (`PageBudget`).
- Edit: `pagination/types.ts` (`MAX_PAGES` from core), plus `cursor.iterator.ts`, `page-offset.iterator.ts`, `link-header.iterator.ts` and `link-body.iterator.ts`. Each drops its `MAX_PAGES` loop bound, and gains the empty-page end and its repeat guard.
- Edit: `apps/api/src/constants/api-codes.constants.ts`. Three new `REST_API_PAGINATION_*_REPEATED` codes, and the `PAGINATION_EXCEEDED` JSDoc names the per-endpoint limits.
- Edit: `rest-api.adapter.ts` `syncOneEndpoint` (budget enforcement only). It builds a `PageBudget`, calls `admitPage` before each fetch, and on the streaming path `admitRecord`. **Records aren't sliced and the reap isn't skipped yet; that's slice 3.** The ceiling throw moves here, so the iterators stay unbounded without a gap.

**Steps**
1. **Tests (spec → API unit).**
   - New `pagination/budget.test.ts`: its 10 cases.
   - The 8 iterator cases in the four existing iterator tests.
   - One `rest-api.adapter.test.ts` case: a no-limit run against an endless mocked upstream fails at the ceiling with the new message, so the ceiling survived the move.

   Run; they fail.
2. **Implement** `PageBudget`, then the guards, then the budget in `syncOneEndpoint`. Green.
3. Lint and type-check.

**Done when:** the budget, guard and ceiling cases pass, and the existing `rest-api.paginated.integration.test.ts` is green unchanged (no limits means today's behaviour).

**Risk:** an iterator test that relied on the internal `MAX_PAGES` throw. Move that assertion to the budget test rather than deleting it (memory: diff test names before committing a scripted test edit).

---

## Slice 3 — Truncation through the sync

User limits now cut the sync. The last page is sliced, the reap is skipped, and truncation reaches the job result and the instance row.

**Files**
- Edit: `rest-api.adapter.ts`:
  - `syncOneEndpoint` passes `budget.take()` output to the writer, breaks after a cut, returns `truncation`, and skips `softDeleteBeforeWatermark` and the cascade when truncated (with the `reap-skipped` log);
  - `syncInstance` aggregates the truncations, returns `truncated`, and writes `lastSyncTruncation` (or `null`) in the existing `connectorInstances.update`.
- Edit: `apps/api/src/queues/processors/connector-sync.processor.ts`, only if it re-shapes the adapter result rather than passing it through.

**Steps**
1. **Tests.**
   - `rest-api.adapter.test.ts`: the remaining 5 cases (truncated skips the reap, untruncated reaps, writes and clears `lastSyncTruncation`, the result carries `truncated`).
   - `rest-api.paginated.integration.test.ts`: the 6 integration cases. Among them, a full sync of 10 pages, then a 3-page-truncated re-sync that leaves the records from pages 4–10 alive. A run whose upstream ends exactly at the limit isn't truncated.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the spec's acceptance rows for max pages and max records hold in the integration suite.

**Risk:** `writer.flush()` must still run before the (skipped or not) reap. Keep the flush where it is, and gate only the reap.

---

## Slice 4 — GraphQL request, errors and Relay

A GraphQL endpoint probes, previews and syncs.

**Files**
- New: `apps/api/src/adapters/rest-api/graphql-request.util.ts` (`wireMethod`, `buildGraphqlBody`, `assertNoGraphqlErrors`).
- New: `pagination/relay.iterator.ts`, registered in `resolveIterator`, replacing slice 1's placeholder throw.
- Edit: `fetch-first-page.util.ts`:
  - in `fetchOnePage`, a GRAPHQL request is POST with the JSON content type winning, the body comes from `buildGraphqlBody`, and errors are asserted except on the preview;
  - `wireMethod` is used at the stream call (`:293`).
- Edit: `rest-api.adapter.ts`. `wireMethod` is used at `:444`, and `isStreamingEligible` excludes GRAPHQL.
- Edit: `api-codes.constants.ts` (`REST_API_GRAPHQL_ERRORS`).
- Edit: `TransformEditor.component.tsx`. `EXAMPLE_TRANSFORM` gains its GraphQL comment, since it is the API's documented example, and the editor test keeps it parseable.

**Steps**
1. **Tests.**
   - New `graphql-request.util.test.ts`: its 11 cases.
   - New `relay.iterator.test.ts`: its 7.
   - `fetch-first-page.util.test.ts`: its 5.
   - `rest-api.adapter.test.ts`: the streaming-eligibility case.
   - New `__integration__/connectors/rest-api.graphql.integration.test.ts`: its 5 cases against a local GraphQL-shaped fixture server, built like the paginated suite's upstream.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** a relay sync follows `pageInfo` end to end in the integration suite, `errors` fails the probe and the sync with the upstream message, and a page-2 error deletes nothing.

**Risk:**
- `extractUserMessage` is built for error bodies capped at 8 KB. Pass it the `errors` array alone, not the whole 200 body, which can be large.
- The GraphQL fixture server must not reach the network: reuse the suite's local-upstream pattern.

---

## Slice 5 — Web pure UI and Storybook (sign-off checkpoint)

Every new or changed form state as pure UI, with stories. **After this slice is committed, implementation stops. The user walks the stories in Storybook (`npm run storybook`, web on :7007) and signs off before slice 6.**

**Files**
- New: `apps/web/src/workflows/RestApiConnector/GraphqlRequestFields.component.tsx` (`GraphqlRequestFieldsUI`).
- New: `apps/web/src/workflows/RestApiConnector/PaginationLimitsFields.component.tsx` (`PaginationLimitsFieldsUI`).
- New: `apps/web/src/components/SyncTruncationNote.component.tsx` (`SyncTruncationNoteUI`).
- Edit:
  - `PaginationFields.component.tsx`: the relay sub-form and the limits on every strategy;
  - `ApiEndpointForm.component.tsx` (`ApiEndpointFormUI` only): the GraphQL method, `GraphqlRequestFieldsUI` in place of the body template, and the strategy options per method;
  - `ConnectorInstanceSyncFeedback.component.tsx` (`ConnectorInstanceSyncFeedbackUI` renders the note from a prop).
- Edit: `utils/rest-api-validation.util.ts` (the draft fields, `paginationDraftToConfig`, `validatePaginationLimits`, `validateGraphqlVariables`). It's pure, so it belongs with the UI.
- Edit: the containers, only as far as type-check needs (new draft fields default from `EMPTY_DRAFT`). No new wiring.
- New stories in `apps/web/src/stories/`:
  - `ApiEndpointForm.component.stories.tsx`
  - `PaginationFields.component.stories.tsx`
  - `GraphqlRequestFields.component.stories.tsx`
  - `PaginationLimitsFields.component.stories.tsx`
  - `SyncTruncationNote.component.stories.tsx`

  Also edit `ConnectorInstanceSyncFeedback.stories.tsx` (Truncated). The story names are in the spec.

**Steps**
1. **Tests (spec → Web).** `ApiEndpointForm.test.tsx` (its 5 UI cases), new `GraphqlRequestFields.test.tsx` (4), new `PaginationLimitsFields.test.tsx` (4), `PaginationFields.test.tsx` (4), `rest-api-validation.util.test.ts` (8), new `SyncTruncationNote.test.tsx` (4), and `ConnectorInstanceSyncFeedback.test.tsx` (its render case). Each renders the `…UI` and calls `expectNoAxeViolations`. Run; they fail.
2. **Implement** the components and the util, then write the stories.
3. Lint, type-check, and `npm run build-storybook --workspace @portalai/web` to prove every story compiles.

**Done when:** the web cases pass, every listed story renders in Storybook, and the user has signed off. The user's notes from the walk are fixed in this slice before moving on.

**Risk:** the Component File Policy. No inline helpers: the relay sub-form lives in `PaginationFieldsUI`'s JSX like the other strategies, and anything worth naming gets its own file.

---

## Slice 6 — Web containers and the instance view

Wire the UI to the SDK and show the persisted truncation.

**Files**
- Edit: `RestApiConnectorWorkflow.component.tsx`. The draft → body mapping at `:654` and `:875` sends `graphql` and the limits, and existing endpoints load into the new draft fields.
- Edit: the `ApiEndpointForm` container (submit mapping), `utils/use-connector-instance-sync.util.ts` (extract `truncated`), and the `ConnectorInstanceSyncFeedback` container.
- Edit: `apps/web/src/views/ConnectorInstance.view.tsx`. The "Sync limits" row renders `SyncTruncationNoteUI` from `ci.lastSyncTruncation`, with entity labels from the instance's entities, which the view already loads.
- Edit: `apps/web/src/api/api-connector.api.ts`, only if its request types are hand-written rather than inferred from core.

**Steps**
1. **Tests.**
   - `RestApiConnectorWorkflow.test.tsx`: a GraphQL endpoint created through the workflow posts `graphql`, and an existing relay endpoint loads into the form.
   - `use-connector-instance-sync.util.test.tsx`: `truncated` is extracted.
   - The view's test, or the `Connector.view` stories if the view has no test: the row shows when set and is hidden when null.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** in the dev stack, a GraphQL endpoint can be authored and probed, and a limited sync shows its note live and on the connector page. This is spot-checked here; the full walk is `/smoke`.

**Risk:** the workflow's mapping test fakes the SDK partially (memory: web partial module mocks break on new exports). Extend the mock rather than the export list.

---

## Slice 7 — "API" rename, Help, site and troubleshooting

User-facing copy and documentation, with no behaviour change.

**Files**
- Edit: `apps/api/src/services/seed.service.ts:538` (`"API"`) and `demo-seed.service.ts:138` (`"Demo API"`). Any user-visible thrown message under `adapters/rest-api/` that says "REST API" changes too.
- Edit: `RestApiConnectorWorkflow.component.tsx:178` ("Connect an API") and `apps/web/src/utils/getting-started.util.ts:19`.
- Edit: `packages/core/src/content/`:
  - `glossary.util.ts` (copy and aliases);
  - `faq.util.ts` (two hits plus the "Can I connect a GraphQL API?" entry);
  - `troubleshooting.util.ts` (the `:219` copy plus the four new entries, naming permissions, never roles).
- Edit: `apps/site/src/pages/index.astro`, `features.astro` and `apps/site/src/lib/use-cases.ts`.
- New: `packages/core/src/__tests__/content/api-connector-copy.guard.test.ts`.
- Edit fixture strings in:
  - `system.prompt.test.ts`
  - `station-context.tool.test.ts`
  - `endpoint-testability.util.test.ts`
  - `demo-seed.counts.integration.test.ts`
  - `portal.service.test.ts`
  - the rest-api integration tests that assert the display name.

**Steps**
1. **Tests.** The guard test (1), `help-findability.test.ts` (3: "REST", "GraphQL", "sync stopped early"), and the `RestApiConnectorWorkflow.test.tsx` title case. Run; they fail.
2. **Implement the copy**, then update the fixture strings. Green.
3. Lint, type-check, the root build (the site renders the glossary), and `npm run lint:release-notes`.

**Done when:** a grep for `REST API` in user-facing copy (`apps/web/src` strings, `packages/core/src/content`, `apps/site/src`, the seeds) finds only identifiers, comments and the Swagger tag, and Help search finds the API connector by "REST" and "GraphQL".

**Risk:**
- The permission-copy guards scan `src/content`, so the new troubleshooting entries must name the permission (connector write) and no role.
- Re-check the release note against the shipped wording.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | core schemas, ceilings, `SyncTruncation`, columns, migration `0147`, route round-trip, release note | schema + contract + round-trip cases; root build |
| 2 | `PageBudget`, guards, the ceiling moved into the sync loop | budget + iterator cases; paginated integration unchanged |
| 3 | slicing, the reap skip, `truncated` result, `lastSyncTruncation` | adapter + paginated integration cases |
| 4 | GraphQL body, `errors`, `relay`, wire method, `EXAMPLE_TRANSFORM` | GraphQL util + relay + integration cases |
| 5 | web pure UI + 6 story files | web UI cases + Storybook build + **user sign-off** |
| 6 | containers, SDK mapping, instance view row | workflow + util + view cases |
| 7 | "API" rename, Help, site, troubleshooting, fixtures | guard + findability cases; root build |

## Cross-slice notes

- **Migration.** `0147` is generated in slice 1 and committed with its journal and snapshot (memory: commit the drizzle journal with the migration). `npm run dev` seeds but doesn't migrate, so run `npm run db:migrate` locally after pulling slice 1.
- **The API dev server keeps stale core.** After a core rebuild, restart it before any manual check (slices 1, 4 and 6).
- **One branch window.** Between slice 1 and slice 4, the schema accepts `GRAPHQL` and `relay` but the sync can't run them: `relay` throws `PAGINATION_INVALID` and `GRAPHQL` has no request builder. The branch isn't deployed until merge, so nothing ships in that state. Slice 4 closes it.
- **Docs in sync, by slice:**
  - the troubleshooting, FAQ, glossary, aliases, getting started and site land in 7;
  - `EXAMPLE_TRANSFORM` in 4;
  - the helper text of the new fields in 5;
  - the release note in 1, re-checked in 7.
  - No egress change (the same guarded fetch), so `DEPLOYMENT_SECURITY_REVIEW.md` and `SUBPROCESSORS` are unaffected.
  - The new form fields follow the existing patterns (labelled inputs, `aria-describedby` errors), so no ACR row changes. Confirm against `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` in slice 5.
- **The review chain.** Code review, security review (required: the change touches external egress request building and data deletion semantics), smoke and adversarial run after slice 7.

## Next step

Implementation starts on `feat/1164-api-graphql` with slice 1, tests first, once this plan is confirmed. It pauses after slice 5 for the Storybook sign-off.
