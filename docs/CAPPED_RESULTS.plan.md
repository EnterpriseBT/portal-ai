# Capped results: say so, and page every row — Plan

**This is the TDD-sequenced implementation of #1267:**
- a shared partial-data notice;
- the envelope without `sampled`;
- a total order staged with each handle;
- a keyset continuation past the 100,000-row saved copy, behind the handle read route;
- the table pager;
- the notice on charts, maps and Show data;
- the agent's capped-result summary and copy, and the docs.

Spec: `docs/CAPPED_RESULTS.spec.md`. Discovery: `docs/CAPPED_RESULTS.discovery.md`. Issue: #1267. It builds on the shipped #129 cursor tier (`streamHandle`, `sqlLiteral`, `fenceSql`), #340 (`matchedCount`) and #640 (pin-definer handle reads).

There are nine slices. Each one sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1267-capped-results`** (PR #1306): one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly, per `feedback_use_npm_test_scripts`):

```bash
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit
cd apps/api && npm run test:integration
cd apps/web && npm run test:unit
```

Each slice:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests (`--testPathPattern`).
4. Run `npm run lint && npm run type-check` in each touched package at the boundary. A core change also runs the root `npm run build` before pushing (`feedback_core_model_change_run_full_build`).
5. Move to the next slice.

**Sequencing rationale.** Leaf logic comes first, then staging, then the read path, then the UI that consumes it, then the agent and docs:
- **Slice 1** is the core text util and the notice: pure, with nothing consuming them yet. It carries the release note.
- **Slice 2** cuts `sampled` across core, the API and the extending contracts. It lands early, so later slices never write against a field that's going away.
- **Slice 3** is the order, keyset and cursor util: pure functions over the SQL parse tree, unit-tested in isolation.
- **Slice 4** stages with the stable order (`runSqlQuery` `stableOrder`, `produce` → `_order`). This is the first slice that changes what is saved.
- **Slice 5** is `getPage`, the route contract, the rate bucket, the env var and Helm. It carries the boundary and concurrency integration tests, and is the backend's done point.
- **Slice 6** is `DataTableBlock`'s paging props and the TableWidget pager on the new route.
- **Slice 7** puts the notice on the chart, the map and Show data, and deletes `data-cap-note.util.ts`.
- **Slice 8** is the agent: the stored summary, the four descriptions with their mirrors, and the budgets.
- **Slice 9** is the docs: FAQ, glossary, troubleshooting, the ACR and the A11Y audit.

There's no migration (spec → "Migration / Seed").

---

## Slice 1 — `partialDataNote` + `PartialDataNotice` (core)

The sentence and the component every surface will use. Nothing renders them yet.

**Files**

- New: `packages/core/src/utils/partial-data-note.util.ts`, which `partialDataNote(input)` per the spec's tables. It is exported from the utils barrel.
- New: `packages/core/src/ui/PartialDataNotice.tsx`, with its reserved-height caption and a `StatusMessage visuallyHidden` that stays mounted. It is exported from `@portalai/core/ui`. Its styles go in both theme JSONs, or in `a11yComponents()`, never in `sx`.
- New: `packages/core/src/stories/PartialDataNotice.stories.tsx`, covering each surface and the exact, inexact and absent totals.
- New: `packages/core/src/__tests__/utils/partial-data-note.util.test.ts` and `packages/core/src/__tests__/ui/PartialDataNotice.test.tsx`.
- New: `release-notes/unreleased/1267-capped-results.md`, `kind: update`: "Tables, charts and maps now tell you when they show only part of a large result, with the true total, and you can page a large table all the way to its last row."

**Steps**

1. **Tests** (spec → Core: the `partial-data-note` cases (≈ 14) and the `PartialDataNotice` cases (≈ 5)):
   - every surface × exact, inexact and absent totals;
   - `undefined` when not truncated, or when matched ≤ shown;
   - `en-US` grouping;
   - the live region stays mounted and updates its text;
   - an empty reserved line;
   - axe.

   Run them; they fail.
2. **Implement** the util and the component. The tests go green.
3. Lint and type-check (core), and `npm run lint:release-notes`.

**Done when:** the ≈ 19 cases pass, and the story renders in core Storybook.

**Risk:** the reserved height must come from the theme (`component-axe` and the styling guard).

---

## Slice 2 — Remove `sampled` and `SAMPLING_THRESHOLD`

**Files**

- Edit: `packages/core/src/contracts/portal-sql.contract.ts`. Remove `sampled` and `sampleSize`, and drop the `superRefine`, so `QueryHandleEnvelopeSchema` is the fields schema.
- Edit: `packages/core/src/constants/large-data-ops.constants.ts`. Delete `SAMPLING_THRESHOLD`.
- Edit: `apps/api/src/services/portal-sql-handle.service.ts` (`:197-199`, `:269-271`, `:410-412`), `apps/api/src/services/portal.service.ts:795` and `apps/api/src/tools/webhook.tool.ts:355`.
- Edit: the extending contracts and fixtures wherever type-check names them (d3, data-table, map-spec, pinned-result, plus the test fixtures that set `sampled`).

**Steps**

1. **Tests** (spec → Core contract (≈ 1); `portal-sql-handle.service.test.ts` `:149`). A produced envelope has no `sampled` or `sampleSize`, and the contract strips or refuses neither (it's a plain object). Update the existing sampled assertion to assert the field's absence. Run them; they fail.
2. **Implement** the removal. Follow the type-check errors to every reader and fixture. The tests go green.
3. Run the root `npm run build`, plus lint and type-check in core, api and web.

**Done when:** `grep -rn "sampled\|sampleSize\|SAMPLING_THRESHOLD"` over `apps/*/src` and `packages/core/src` finds nothing except `portal-sql-response.util.ts`'s unrelated inline `sampleSize` parameter.

**Risk:** fixtures across three packages. The type-check finds them, and no runtime reader is left after it.

---

## Slice 3 — Order, keyset and cursor util (API, pure)

**Files**

- New: `apps/api/src/services/portal-sql-order.util.ts`, holding:
  - `HandleOrderKey` and `HandleOrder`;
  - `resolveOrderKeys(sql, columns)`;
  - `keysetAfterSql(order, values)`;
  - the cursor zod schema, `encodeHandleCursor`, `decodeHandleCursor` and `handleOrderFingerprint(sql, order)`.
- New: `apps/api/src/__tests__/services/portal-sql-order.util.test.ts`.
- Edit: `apps/api/src/constants/api-codes.constants.ts`. Add `PORTAL_SQL_HANDLE_CURSOR_INVALID`, which the decoder throws.

**Steps**

1. **Tests** (spec → API unit, `portal-sql-order.util` (≈ 20)):
   - `resolveOrderKeys` by name and by position; ASC, DESC and default nulls; explicit `NULLS FIRST/LAST`;
   - `null` for an expression, a function call, a qualified ref, a top-level LIMIT or OFFSET, and an aggregate; `[]` for no ORDER BY;
   - `keysetAfterSql` for each of the four direction/nulls rows, with a null cursor value and with three keys, compared with the expected SQL strings; quotes in values are escaped by `sqlLiteral`;
   - the cursor round-trips, and rejects a bad type, a length mismatch, a fingerprint mismatch, non-base64 input and a 4 KiB overflow.

   Run them; they fail.
2. **Implement**, reusing `parsePortalSql`. Move `sqlLiteral` and `quoteIdent` (module-private at `portal-sql-handle.service.ts:801,814`) into the new util, and have the service import them from it, so the service and the util don't import each other. The existing #129 cursor tests keep `streamHandle`'s behaviour pinned. The tests go green.
3. Lint and type-check (api).

**Done when:** the util is fully covered and nothing calls it yet.

**Risk:** libpg-query's node shapes (`SortBy`, `A_Const`). Assert them against real parses, not hand-built trees.

---

## Slice 4 — Stage with a stable order

**Files**

- Edit: `apps/api/src/services/portal-sql.service.ts` (`runSqlQuery`). Add the `stableOrder` param, the `LIMIT 0` describe run, the ordered wrapper and `appliedOrder` in the response.
- Edit: `apps/api/src/services/portal-sql-handle.service.ts`. `produce` passes `stableOrder: true` and stores `_order` in `StoredHandleMeta`.
- Edit: `apps/api/src/__tests__/__integration__/services/portal-sql-handle.integration.test.ts`.

**Steps**

1. **Tests** (spec → API integration, the first case, plus the not-continuable shapes as meta assertions):
   - a handle over an entity view with `ORDER BY` a column is staged in (column, `_record_id`) order, and `_order` is recorded;
   - with no ORDER BY, it's staged by `_record_id` alone;
   - an expression ORDER BY, a top-level LIMIT, no tiebreaker column and an aggregate each record `_order: null`, with rows in the query's own order;
   - the exact count and `truncated` are unchanged.

   Run them; they fail.
2. **Implement.** The tests go green.
3. Lint and type-check, then the existing `portal-sql-handle` unit and integration suites plus `sql-query.tool` tests (nothing else regresses).

**Done when:** every new handle carries `_order` when it's eligible. Reads are unchanged so far.

**Risk:** the extra sort on large results. Watch the integration timing of the 120k-row case. The rollback is `stableOrder: false`.

---

## Slice 5 — `getPage`, the route, and the rate bucket

**Files**

- Edit: `packages/core/src/contracts/portal-sql.contract.ts`. Add `QueryHandleSnapshotQuerySchema` and `QueryHandleSnapshotResponseSchema`.
- Edit: `apps/api/src/services/portal-sql-handle.service.ts`. Add `getPage` (offset, boundary fill and cursor continuation).
- Edit: `apps/api/src/routes/portal-sql-handle.router.ts`:
  - parse the query through `invalidPayload(PORTAL_SQL_INVALID_QUERY)`;
  - rate-limit only cursor requests, in-route;
  - `setDbCancelPolicy("always")`;
  - update the `@openapi` block.
- Edit: `apps/api/src/middleware/authenticated-rate-limit.middleware.ts`. Add the `"handle-pages"` bucket.
- Edit: `apps/api/src/environment.ts` and `.env.example`. Add `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN` (default 120).
- Edit: `apps/api/src/constants/api-codes.constants.ts`. Add `PORTAL_SQL_INVALID_QUERY` and `PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED`.
- Edit: `apps/api/src/config/swagger.config.ts`. Regenerate `QueryHandleSnapshotResponse` from the schema.
- Edit: `apps/api/src/__tests__/config/route-authorization.map.ts`, to note the bucket.
- Edit: `deploy/helm/portalai/values.yaml`, `templates/_env.tpl` and `README.md`. Add the env var, and a `scripts/check-helm.mjs` scenario if the chart validates it.
- New or edit: `apps/api/src/__tests__/routes/portal-sql-handle.router.test.ts`, `apps/api/src/__tests__/__integration__/routes/portal-sql-handle.router.integration.test.ts`, and the integration service test.

**Steps**

1. **Tests** (spec → API unit, router (≈ 4); API integration, the remaining ≈ 11):
   - the schema's 400s (offset with cursor, limit over 5,000, a bad cursor);
   - a cursor request is counted in `handle-pages` and an offset request isn't; the 429 code;
   - offset → boundary fill → cursor pages yield every row exactly once, compared with an `ORDER BY` over the whole table;
   - inserts behind and ahead of the cursor between pages behave as specified;
   - DESC and NULLS keys across the seam;
   - `continuable: false` shapes refuse a cursor;
   - a cursor from another handle is refused;
   - a pin handle's cursor page re-checks the definer, and an unshared pin refuses it;
   - a revoked view refuses the cursor page inside the 30s cache.

   Run them; they fail.
2. **Implement.** The tests go green.
3. Lint and type-check (core, api), `npm run lint:helm`, and the root build.

**Done when:** the backend acceptance criteria (rows 2, 4 and 5 of the spec's list) hold through the API.

**Risk:** the integration suite's seed time with 120k rows. Share one seeded table across the cases (`beforeAll`), and keep `STRIPE_*` exported for the full suite (`project_integration_suite_needs_stripe_env`).

---

## Slice 6 — The table pager

**Files**

- Edit: `packages/core/src/ui/DataTableBlock.tsx`. Add `totalIsLowerBound`, `sequentialFrom`, `hasNext`, and the "of at least" label.
- Edit: `packages/core/src/__tests__/ui/DataTableBlock.test.tsx`.
- Edit: `apps/web/src/api/portal-sql.api.ts`:
  - `HandleSnapshotPayload` becomes `QueryHandleSnapshotResponse`;
  - a new `handlePage` (`useAuthMutation`, GET, `{handleId, offset?, cursor?, limit}`);
  - existing callers keep `offset` and `limit`.
- Edit: `apps/web/src/modules/TableWidget/TableWidget.component.tsx`:
  - the pager, the `page → cursor` map, and the expired, access and error states;
  - `PartialDataNotice` when not continuable;
  - remove `SNAPSHOT_LIMIT` and the `Alert`.
- Edit: `apps/web/src/modules/TableWidget/__tests__/TableWidget.test.tsx`.

**Steps**

1. **Tests** (spec → Core `DataTableBlock` (≈ 5); Web `TableWidget` (≈ 10)):
   - "of at least";
   - Last becomes "Go to last saved page" from `sequentialFrom` (amended after the adversarial walk);
   - `hasNext=false` disables Next;
   - paging within the saved copy, then via cursor;
   - Previous past the cap from the stored cursor;
   - a rows-per-page change resets to page 0;
   - the not-continuable notice on the last saved page;
   - expired → refresh → the same page, with the fresh-run line;
   - a lost-access refusal drops the rows and shows the server's reason; another 422 stays retryable (amended after the smoke walk, #1038);
   - error + Retry for 5xx/429/status 0, error alone otherwise, the pager on the page shown (amended after the adversarial walk);
   - axe in each state.

   Run them; they fail.
2. **Implement.** The tests go green.
3. Lint and type-check (core, web), and the root build.

**Done when:** a table pages a handle end to end against mocked SDK responses. The live walk is the smoke's job.

**Risk:** the refresh-then-resume path goes through `use-widget-refresh.util.ts`. Keep its call in the container, so the UI stays pure (Component File Policy).

---

## Slice 7 — The notice on the chart, the map and Show data

**Files**

- Edit: `apps/web/src/modules/D3Widget/D3Widget.component.tsx`. Show `PartialDataNotice` (`chart`) once the render completes on a truncated handle.
- Edit: `apps/web/src/modules/MapWidget/MapWidget.component.tsx`. The inline-cap caption becomes `PartialDataNotice` (`map`); the tile notices are untouched.
- Edit: `apps/web/src/components/VisualDataTable.component.tsx`. The caption becomes `PartialDataNotice` (`data`).
- Delete: `apps/web/src/utils/data-cap-note.util.ts` and `apps/web/src/__tests__/data-cap-note.util.test.ts`.
- Edit: the three widgets' tests.

**Steps**

1. **Tests** (spec → Web: D3/Map (≈ 4), VisualDataTable (≈ 2)). Each shows the notice text when truncated and nothing otherwise, and the live region is present. Run them; they fail.
2. **Implement.** The tests go green.
3. Lint and type-check (web).

**Done when:** no web file imports `dataCapNote`, and every handle-backed view of a truncated result renders the notice.

**Risk:** none beyond the existing test ids (`map-widget-cap-notice`): keep them on the new component through `data-testid`.

---

## Slice 8 — The agent: capped-result summary and copy

**Files**

- Edit: `apps/api/src/services/stored-result.util.ts`. `StoredResultSummary` gains `truncated`, `matchedCount` and `matchedCountExact`, and `describeStoredResult` uses them.
- Edit: `apps/api/src/tools/sql-query.tool.ts`, `display-entity-records.tool.ts`, `visualize-d3.tool.ts` and `visualize-map.tool.ts`. Each description gains the spec's sentence.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts`, the mirrors.
- Edit: `apps/api/src/__tests__/services/agent-prefix.budgets.ts`. Raise the four tools' budgets; the commit message says why.
- Edit: `apps/api/src/__tests__/services/stored-result.util.test.ts`.

**Steps**

1. **Tests** (spec → API unit, `stored-result` (≈ 3) and the existing budget/parity tests):
   - a truncated result's summary reads "the first 100,000 of 1,234,567 rows (capped; compute figures in SQL over the whole result)", with "of at least" when inexact;
   - an untruncated summary is unchanged;
   - each description contains the sentence.

   Run them; they fail.
2. **Implement.** The tests go green, including the budgets and parity.
3. Lint and type-check (api, core).

**Done when:** acceptance row 6 holds in tests (deterministic, no model evals; `feedback_agent_behavior_prompt_config_no_token_tests`).

**Risk:** the prefix budget. The sentence is shared and short; measure it with `npm run measure:agent-prefix` if `ANTHROPIC_API_KEY` is available.

---

## Slice 9 — Docs

**Files**

- Edit: `packages/core/src/content/faq.util.ts:439` and `glossary.util.ts:428`. Remove the "every row" claims, and say what's true now.
- Edit: `packages/core/src/content/troubleshooting.util.ts`. A new entry, "I only see some of my rows"; plus `help-search.util.ts` aliases ("missing rows", "only 100,000").
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` rows 1.1.1, 1.3.1 and 4.1.3, with the date; and `docs/A11Y_AUDIT.md` KB-09.
- Edit: `release-notes/unreleased/1267-capped-results.md`, only if the shipped behaviour changed its sentence.

**Steps**

1. **Tests** (spec → Docs (≈ 3)): `help-findability.test.ts` finds the entry by "missing rows"; the glossary and FAQ pins and the permission-copy guards pass. Run them; they fail (the findability case).
2. **Implement.** The tests go green.
3. Lint (core), and `npm run lint:doc-pointers` if any durable doc links changed.

**Done when:** acceptance row 7 holds, and every surface in the root CLAUDE.md "What changed → what to check" table has been checked for a changed user-visible failure mode, a changed tool, an accessibility row and the release note.

**Risk:** the glossary is also rendered on the marketing site. The copy must be true for every tier.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `partialDataNote`, `PartialDataNotice`, release note | core unit + axe, `lint:release-notes` |
| 2 | `sampled` / `SAMPLING_THRESHOLD` removed | root build, api handle tests |
| 3 | order / keyset / cursor util | api unit (≈ 20) |
| 4 | stable-order staging, `_order` | api integration (staged order) |
| 5 | `getPage`, route contract, `handle-pages` bucket, env, Helm | api integration (seam, concurrency, access), `lint:helm` |
| 6 | `DataTableBlock` paging props, TableWidget pager | core + web unit |
| 7 | notice on chart / map / Show data; `data-cap-note` deleted | web unit |
| 8 | agent stored summary, descriptions, mirrors, budgets | api unit, budgets, parity |
| 9 | FAQ, glossary, troubleshooting, ACR, A11Y audit | core content tests |

## Cross-slice notes

- **Core changes ripple.** Slices 1, 2, 5 and 6 touch core. Run the root `npm run build` before each push, since stale `dist` breaks web and api type-checks (`project_stale_core_dist_after_branch_switch`). The API dev server keeps stale core until restarted (`project_api_dev_server_stale_core`), which matters for the smoke walk.
- **The 120k-row integration table** is seeded once per file. Slices 4 and 5 add cases to the same `portal-sql-handle.integration.test.ts`, so keep them in one `describe` with a shared `beforeAll`.
- **`HandleSnapshotPayload` → `QueryHandleSnapshotResponse`** (slice 6) changes the D3 progressive reader's type too. It only reads `rows` and `total`, which are unchanged.
- **Doc sync is split on purpose:** tool copy in slice 8, help and ACR in slice 9, Helm and `.env.example` in slice 5 with the env var they document.
- **Smoke and adversarial** come after slice 9. The smoke needs a station with a large entity: `seed` a 120k-row entity through the Sandbox connector, or an e2e fixture script.

## Next step

Implementation begins on `feat/1267-capped-results` with slice 1, tests first, one commit per slice, once this plan is confirmed.
