# ENTITY_LABEL_AND_SHEET_KEYS — Smoke Suite

Manual smoke test for [#1480](https://github.com/EnterpriseBT/portal-ai/issues/1480): a new entity keeps the label typed for it, an entity keeps its name through a recommit or sync, every sheet entity key an import proposes is valid and free in the organization, and a key another connector holds is refused before anything is written, naming that connector. **Branch under test:** `fix/1480-entity-label-and-sheet-keys` (PR [#1485](https://github.com/EnterpriseBT/portal-ai/pull/1485)).

Run **§Preflight** once before any section. §1–§2 create the connectors later sections reuse, so walk §1 and §2 first; after that each section stands alone. Steps tagged `— manual` need a human (real Google or Microsoft account, Storybook sign-off, visual judgment); steps tagged `— backend` are API or DB checks outside a browser walk; every other step is `/smoke-walk`-eligible.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking this file's section (template at the bottom).

---

## Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `080c98a7`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness #1480: keeps the stored label when the same connector upserts the same key | caught |
| `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness throws CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR when another connector in the same org owns the key | caught |
| `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness findKeysInUse (#1480) returns exact matches with the owning connector's name | errored on old source |
| `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness findKeysInUse (#1480) returns numbered variants only when asked, and only <key>_<digits> | errored on old source |
| `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness findKeysInUse (#1480) matches a stem holding `_` or `%` literally | errored on old source |
| `apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness findKeysInUse (#1480) ignores soft-deleted entities and other organizations | errored on old source |
| `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities/keys-in-use (#1480) returns the keys in use in the caller's organization, with their connector's name | caught |
| `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities/keys-in-use (#1480) refuses a caller who may not create connectors | caught |
| `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities/keys-in-use (#1480) answers a malformed body with 400 | caught |
| `apps/api/src/__tests__/__integration__/routes/connector-entity.router.integration.test.ts` › Connector Entity Router POST /api/connector-entities/keys-in-use (#1480) returns no entity id, label or record | caught |
| `apps/api/src/__tests__/__integration__/routes/connector-instance-layout-plans.router.integration.test.ts` › Connector Instance Layout Plans Router POST /api/connector-instances/:id/layout-plan/:planId/commit #1480: a re-commit's entity keys refuses a key another connector holds before enqueueing, naming that connector | caught |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: entity labels a draft commit creates the entity with the label the user typed | caught |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: entity labels a key another connector uses is refused before anything is written, naming that connector | caught |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: entity labels a recommit keeps a label the user renamed, and the key | caught |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: a recommit's entity labels creates a new entity with the label the user typed | caught |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: a recommit's entity labels never relabels an entity the connector already has | caught |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: a recommit's entity labels refuses a label for a key no region of the stored plan targets | caught |
| `apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit — connectorInstanceId path #1480: is not refused for keys its own entities hold, and keeps their labels | caught |
| `apps/api/src/__tests__/__integration__/services/google-sheets-sync.integration.test.ts` › googleSheetsAdapter.syncInstance syncs a sheet that shrank under its region, and reports the overhang | caught |
| `apps/api/src/__tests__/__integration__/services/google-sheets-sync.integration.test.ts` › googleSheetsAdapter.syncInstance removes every record when the sheet has been emptied | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — an entity renamed since import (#1480) keeps the entity's name in the picker when a tab's name gives its key | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — an entity renamed since import (#1480) looks up the tab keys under the connector's name | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — the tab options wait for the key lookup (#1480) shows no entity options until the lookup resolves | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — the tab options wait for the key lookup (#1480) a failed connector query shows an error with Retry, not options built without the lookup | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — a failed refresh keeps the editor (#1480) keeps the editor when the edit context's background refetch fails | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — a failed refresh keeps the editor (#1480) an edit context that failed with no data shows the error with Retry | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — a failed refresh keeps the editor (#1480) Retry refetches only the query that failed to load | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) shows the loading screen during a Retry, then the editor | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) moves focus to Retry when the Retry fails again | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) puts focus back on Retry when a refetch the user didn't start fails again | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) puts focus back on Retry when it had focus, unpressed, and a refetch fails | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) leaves focus alone when a refetch fails and Retry didn't have it | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) doesn't take focus from a link the user moved to while a Retry loaded | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) when both loads fail, and both Retries fail one after the other moves focus to Retry when the edit context's Retry fails first | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) when both loads fail, and both Retries fail one after the other moves focus to Retry when the connector's Retry fails first | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — the recommit's entity labels (#1480) names an entity the recommit creates with its tab's label | caught |
| `apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — the recommit's entity labels (#1480) sends no label for an entity the connector already has | caught |
| `apps/web/src/__tests__/EditLayoutPlanView.test.tsx` › EditLayoutPlanViewUI a load error offers Retry when the container can re-run the queries (#1480) | caught |
| `apps/web/src/__tests__/EditLayoutPlanView.test.tsx` › EditLayoutPlanViewUI a Retry that fails again puts focus back on Retry (#1480) | caught |
| `apps/web/src/workflows/FileUploadConnector/__tests__/sheet-entity-keys.util.test.ts` › entityOptionsFromWorkbook — sheet entity keys (#1480) gives a tab with punctuation a valid key, not its sheet id, labelled with the tab's name | caught |
| `apps/web/src/workflows/FileUploadConnector/__tests__/sheet-entity-keys.util.test.ts` › entityOptionsFromWorkbook — sheet entity keys (#1480) gives a tab named with a leading digit, or with nothing usable, a valid key | caught |

_Trimmed:_ 119 further rows read **could not load on old source**: every case left in `layout-plan-mapping.util.test.ts` (it imports the new `entityLabelsForRegions` and `sheetEntityKeyCandidates`; W1 and W2 now live in `sheet-entity-keys.util.test.ts`, which loads there and is caught), `use-entity-key-availability.util.test.ts` (new module), and the two core contract test files (they import the new `entityLabelTargetIssues` / `keys-in-use` schemas). Labelled, not proof. The 4 **errored on old source** rows above call `findKeysInUse`, which the old repository lacks; also labelled, not proof.

193 other cases in these files passed on both sources.

On the old source (excerpts; the full output names every case):

`apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness #1480: keeps the stored label when the same connector upserts the same key, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "v1"
Received: "v2"
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts:335:28)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts` › ConnectorEntitiesRepository Integration Tests upsertByKey — C2 org-wide uniqueness throws CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR when another connector in the same org owns the key, on the old source:

```text
Error: expect(received).toMatchObject(expected)

- Expected  - 1
+ Received  + 1

  Object {
    "code": "CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR",
    "details": Object {
      "conflictingConnectorInstanceId": "f3d0ffc2-b591-4b18-8180-34fb588b2243",
    },
-   "status": 409,
+   "status": 400,
  }
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/db/repositories/connector-entities.repository.integration.test.ts:355:19)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/connector-instance-layout-plans.router.integration.test.ts` › Connector Instance Layout Plans Router POST /api/connector-instances/:id/layout-plan/:planId/commit #1480: a re-commit's entity keys refuses a key another connector holds before enqueueing, naming that connector, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 409
Received: 202
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/connector-instance-layout-plans.router.integration.test.ts:1161:28)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: entity labels a draft commit creates the entity with the label the user typed, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 202
Received: 400
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts:1968:28)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: entity labels a key another connector uses is refused before anything is written, naming that connector, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 409
Received: 202
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts:2032:28)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: entity labels a recommit keeps a label the user renamed, and the key, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Renamed contacts"
Received: "contacts"
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts:2173:31)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts` › Layout Plans Draft Router POST /api/layout-plans/commit #1480: a recommit's entity labels creates a new entity with the label the user typed, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: 202
Received: 400
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/routes/layout-plans.router.integration.test.ts:2294:28)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/api/src/__tests__/__integration__/services/google-sheets-sync.integration.test.ts` › googleSheetsAdapter.syncInstance syncs a sheet that shrank under its region, and reports the overhang, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 1

@@ -11,8 +11,8 @@
      "regionId": "r1",
      "sheet": "Sheet1",
      "sheetLastCol": 2,
      "sheetLastRow": 2,
      "targetEntityDefinitionId": "people",
-     "targetEntityLabel": "People",
+     "targetEntityLabel": "people",
    },
  ]
    at Object.<anonymous> (apps/api/src/__tests__/__integration__/services/google-sheets-sync.integration.test.ts:523:35)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — an entity renamed since import (#1480) keeps the entity's name in the picker when a tab's name gives its key, on the old source:

```text
Error: expect(element).not.toHaveTextContent()

Expected element not to have text content:
  new
Received:
  Renamed contacts — new
    at Object.<anonymous> (apps/web/src/__tests__/EditLayoutPlan.container.test.tsx:270:24)
    at runNextTicks (node:internal/process/task_queues:64:5)
    at listOnTimeout (node:internal/timers:547:9)
    at processTimers (node:internal/timers:521:7)
```

`apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — Retry through React Query (#1480) moves focus to Retry when the Retry fails again, on the old source:

```text
Error: Unable to find role="button" and name "Retry"

Ignored nodes: comments, script, style
<body
  style=""
>
  <section
    aria-label="Notifications"
    id="notifications"
    style="outline: none;"
    tabindex="-1"
  />
  <div>
    <div
      class="MuiBox-root css-0"
    >
      <div
        class="MuiStack-root css-8mcjw0-MuiStack-root"
      >
        <div
… (153 more lines)
```

`apps/web/src/__tests__/EditLayoutPlan.container.test.tsx` › EditLayoutPlanView (container) — the recommit's entity labels (#1480) names an entity the recommit creates with its tab's label, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 3
+ Received  + 0

  Object {
    "connectorInstanceId": "ci_1",
-   "entityLabels": Object {
-     "contacts": "Contacts",
-   },
  }
    at Object.<anonymous> (apps/web/src/__tests__/EditLayoutPlan.container.test.tsx:684:41)
```

`apps/web/src/workflows/FileUploadConnector/__tests__/layout-plan-mapping.util.test.ts` › regionDraftsToHints returns [] for empty input, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../utils/layout-plan-mapping.util' does not provide an export named 'entityLabelsForRegions'
```

`apps/web/src/workflows/FileUploadConnector/__tests__/sheet-entity-keys.util.test.ts` › entityOptionsFromWorkbook — sheet entity keys (#1480) gives a tab with punctuation a valid key, not its sheet id, labelled with the tab's name, on the old source:

```text
Error: expect(received).toMatch(expected)

Expected pattern: /^[a-z][a-z0-9_]*$/
Received string:  "sheet_0_q3-sales"
    at Object.<anonymous> (apps/web/src/workflows/FileUploadConnector/__tests__/sheet-entity-keys.util.test.ts:21:27)
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

`apps/web/src/workflows/FileUploadConnector/__tests__/sheet-entity-keys.util.test.ts` › entityOptionsFromWorkbook — sheet entity keys (#1480) gives a tab named with a leading digit, or with nothing usable, a valid key, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 2
+ Received  + 2

  Array [
-   "f_2024",
-   "field",
+   "sheet_0_2024",
+   "sheet_1_!!!",
  ]
    at Object.<anonymous> (apps/web/src/workflows/FileUploadConnector/__tests__/sheet-entity-keys.util.test.ts:31:41)
    at new Promise (<anonymous>)
    at processTicksAndRejections (node:internal/process/task_queues:103:5)
```

---

## Preflight

### Environment

This worktree is slot 2: web `:3020`, API `:3021`, Storybook `:7027`, databases `portal_ai_w2` / `portal_ai_test_w2`.

- [ ] `cd /workspace/.claude/worktrees/1480-entity-label-and-sheet-keys && git checkout fix/1480-entity-label-and-sheet-keys && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`: core's contracts (`entityLabels`, the `keys-in-use` schemas), `job.model.ts` and `troubleshooting.util.ts` changed, and `npm run dev` has no core watcher. **No migration** on this branch.
- [ ] `npm run worktree:up -- --e2e` (if the slot isn't already up), then `npm run dev`; web answers on `http://localhost:3020`, `curl -s localhost:3021/api/health` → 200.
- [ ] §8's second step needs a snapshot taken on a database that already held connectors **before** this branch's code ran against it; see §8. A fresh slot DB has none, so skip that step there. — manual

### Fixtures

- [ ] Signed in as the e2e **owner** (`e2e:auth`, then `e2e:seed`, whose `--all-toolpacks` gives every fixture station the Tags pack §1a's portal step uses), in the `e2e-fixture` org. A **member** identity (`e2e:auth:all`) is needed only for §5's last step.
- [ ] **A Google Sheets or Microsoft Excel connector** (the "sheets connector") in `e2e-fixture`, for §3 and §6: Edit Layout Plan exists only for these two connector types, and a file-upload connector can't be recommitted (its draft commit deletes the uploaded file, so a later recommit job fails with `FILE_UPLOAD_S3_NOT_PRESENT`). Make it from a spreadsheet with two tabs, **Leads** and **Pipeline** (header row `name, city, amount` and two data rows each), one region per tab, each bound to its tab's option; note its connector id, plan id and the two entity keys from the commit request (`leads` and `pipeline` when nothing else holds them). — manual (needs a real Google or Microsoft account connected to the local stack)
- [ ] Build the two workbooks the walk uploads, in the scratch dir, with exceljs from the repo root:
  ```bash
  node -e '
  const ExcelJS = require("exceljs");
  const make = async (file, tabs) => { const wb = new ExcelJS.Workbook();
    for (const t of tabs) { const ws = wb.addWorksheet(t); ws.addRow(["name","city","amount"]); ws.addRow(["Ada","London",120]); ws.addRow(["Grace","Arlington",85]); }
    await wb.xlsx.writeFile(file); };
  (async () => {
    await make("/tmp/smoke-1480/q3_forecast.xlsx", ["Sheet1","Q3-Sales","2024","!!!"]);
    await make("/tmp/smoke-1480/annual_budget.xlsx", ["Sheet1"]);
  })();'
  ```
  (`mkdir -p /tmp/smoke-1480` first.) Also have `packages/e2e/src/fixtures/core-loop.csv` at hand for §1.
- [ ] No connector in the org already holds the keys `q3_forecast_sheet1`, `q3_sales`, `f_2024`, `field`, `annual_budget_sheet1` or `smoke_1458_header_only` (`SELECT key FROM connector_entities WHERE organization_id = '<org>' AND deleted IS NULL AND key IN (…)` returns nothing). If one does, delete its connector first.

### Reset between runs

- [ ] Delete the connectors this walk created (`q3_forecast`, its second copy, `annual_budget`, `rerun`, `core-loop`) from Connectors; their entities, and so their keys, go with them. Re-check the key query above returns nothing. Keep the sheets connector for another run, or delete it too (a new one needs the vendor account again).

---

## §1 — A new entity keeps the label typed for it (draft commit)

### §1a — "+ Create new entity" in the region editor

- [ ] Connectors → **File Upload** → upload `core-loop.csv` → reach **Draw regions**.
- [ ] On the region, open the entity picker → **+ Create new entity**; label **"Header only contacts"**, key **`smoke_1458_header_only`** → Create. The dialog closes and the region shows "Header only contacts".
- [ ] Review → **Commit**. In the commit request (`POST /api/layout-plans/commit`, network panel) the body carries `entityLabels: { "smoke_1458_header_only": "Header only contacts" }`.
- [ ] After the job completes, the entities list shows **Header only contacts** (not `smoke_1458_header_only`), and the entity's page title reads **Header only contacts** with key `smoke_1458_header_only`.
- [ ] In a portal on a fixture station that has the **Tags** pack (`e2e:seed` enables every pack on the fixture stations), ask **"Which entities can I tag whose name contains 'header'?"** The agent calls `tag_target_list` (type `entity`, search `header`), and the answer names **Header only contacts**, not `smoke_1458_header_only`. (`station_context` and the station's entity roster name a station's curated views by the view's label, so they can't show this.)
- [ ] `connector_entities` (db:studio): the row with `key = 'smoke_1458_header_only'` has `label = 'Header only contacts'`. — backend

### §1b — A sheet entity is labelled with its tab's name

- [ ] File Upload → `q3_forecast.xlsx` → Draw regions. Draw one region on each of the four tabs. A new region's **Target entity** starts empty ("Select entity…"); on each, pick that tab's own option. The options read **Sheet1 — new**, **Q3-Sales — new**, **2024 — new** and **!!! — new**, labelled with the tab names.
- [ ] The commit request's `entityLabels` maps each region's target key to its tab name: `"Sheet1"`, `"Q3-Sales"`, `"2024"`, `"!!!"`.
- [ ] After commit, the entities list shows four entities labelled **Sheet1**, **Q3-Sales**, **2024** and **!!!**.

---

## §2 — Sheet entity keys are valid and unique in the organization

Uses the `q3_forecast` connector §1b created. The commit request's targets are the options picked in §1b.

- [ ] In §1b's commit request, `plan.regions[].targetEntityDefinitionId` are exactly: `q3_forecast_sheet1` (Sheet1 is a generic tab name, so it goes straight to workbook + tab), `q3_sales`, `f_2024` (leading digit), `field` (nothing usable). Each matches `^[a-z][a-z0-9_]*$` and is at most 58 characters. None is a sheet id (`sheet_0_sheet1`…).
- [ ] Before the workbook appears in Draw regions, the network panel shows one `POST /api/connector-entities/keys-in-use` with `includeNumbered: true` whose `keys` include each tab key and each workbook + tab key (`q3_sales`, `q3_forecast_q3_sales`, `sheet1`, `q3_forecast_sheet1`, …). Its response carries only `key`, `connectorInstanceId` and `connectorName` per row.
- [ ] Upload `q3_forecast.xlsx` **again** (a second connector, same file name), one region per tab, each bound to its tab's option. The proposed keys differ from the first connector's: `Sheet1` → `q3_forecast_sheet1_2` (workbook + tab taken, so it steps to `_2`); `Q3-Sales` → `q3_forecast_q3_sales` (tab key taken, so workbook + tab); `2024` → `q3_forecast_2024`; `!!!` → a valid key other than `field`. Commit succeeds with no clash.
- [ ] Upload `annual_budget.xlsx` (first tab **Sheet1**). Its key is `annual_budget_sheet1`, valid and different from both `q3_forecast` connectors'; Commit succeeds.
- [ ] After these commits, `SELECT key, count(*) FROM connector_entities WHERE organization_id = '<org>' AND deleted IS NULL GROUP BY key HAVING count(*) > 1` returns no rows. — backend

---

## §3 — An entity keeps its name through every recommit and sync

Google Sheets, Excel and REST API connectors have writes off for their type, so their entities can't be renamed (Edit is disabled: "Writes are disabled on this connector"), and a file-upload connector, which can rename, never syncs or recommits. So the check is that the name an entity was created with survives: before this change a recommit or sync reset it to the entity's key ("People" became "people").

### §3a — Names survive a recommit (Google Sheets or Excel)

Uses the sheets connector from Preflight (entities **Leads** and **Pipeline**).

- [ ] Connector page → **Edit layout plan** → **Commit** (move a region by a cell if Commit needs a change). The recommit request (`POST /api/connector-instances/<id>/layout-plan/<planId>/commit`) carries an empty or absent `entityLabels`: both entities already exist. — manual (the editor and the recommit job read the spreadsheet through the vendor account)
- [ ] After the job, the entities still read **Leads** and **Pipeline**, not `leads` / `pipeline`, with their keys unchanged, on the entities list and their pages. — manual
- [ ] `connector_entities`: `label` unchanged for both, keys unchanged. — backend

### §3b — Names survive a sync (Google Sheets or Excel)

- [ ] Change a data cell in the Pipeline tab, then **Sync now** on the sheets connector. After the sync the entities still read **Leads** and **Pipeline** with their keys unchanged; any sync report names them by those labels. — manual (needs a real Google or Microsoft account)

---

## §4 — "+ Create new entity" refuses another connector's key, before Commit

- [ ] File Upload → `core-loop.csv` → Draw regions → **+ Create new entity**, label "Clash probe", key **`q3_sales`** → Create.
- [ ] The dialog stays open with **"Key is already used by q3_forecast in this org."** on the key field. The network panel shows `POST /api/connector-entities/keys-in-use` with `keys: ["q3_sales"]`.
- [ ] Change the key to **`clash_probe_free`** → Create succeeds; the region shows "Clash probe". Cancel the import afterwards.
- [ ] Same check in the Google Sheets workflow, and in the Excel workflow: "+ Create new entity" with key `q3_sales` shows the same copy. — manual (each needs a real vendor account to load a workbook)

---

## §5 — A clash still at Commit is refused before anything is written, naming the connector

The import pre-check makes this hard to reach from one tab; two tabs racing reproduce it.

- [ ] In **tab A** and **tab B**, start a File Upload of `annual_budget.xlsx`, renamed on disk to `rerun.xlsx` (copy it), and reach Draw regions in both before committing either; bind the region to the **Sheet1** option in each. Both propose `rerun_sheet1`.
- [ ] Commit tab A. It succeeds and creates connector **rerun**.
- [ ] Commit tab B. The Review step shows a `FormAlert`: **The key "rerun_sheet1" is already used by the connector "rerun". Pick another entity for this region, or create a new one. (CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR)** The message names the connector, never its id; the alert appends the error code in parentheses.
- [ ] The response was a synchronous **409** `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR` (network panel), with `details.conflictingConnectorName = "rerun"`. No job was enqueued.
- [ ] `connector_instances` has exactly one `rerun` row; no second instance, plan or entity was created by tab B's attempt (compare counts before and after). — backend
- [ ] Help → search **"key already used"**: the troubleshooting entry **"Commit says an entity key is already used by another connector"** appears, with its cause (entity keys are unique in the organization; the message names the connector) and fix (go back to Draw regions, pick another entity or + Create new entity with a different key). No role name appears in it.
- [ ] Google Sheets / Excel: an import whose target key another connector holds is refused at Commit with the same message, and the dialog stays on Review (it does not navigate away into a failed job). — manual

---

## §6 — Edit Layout Plan: keys, labels and load states

Edit Layout Plan exists only for Google Sheets and Microsoft Excel connectors; a file-upload connector shows "This layout plan can't be edited. Connector "file-upload" does not support layout-plan editing." So §6a, §6b and §6d use the **sheets connector** from Preflight: open `http://localhost:3020/connectors/<sheets connector id>/layout-plan/edit`. Opening the editor and running a recommit job read the spreadsheet through the vendor account, so those steps are `— manual`. §6c's error states render before the editor loads, so they can run on any connector, the file-upload `q3_forecast` included.

### §6a — Keys resolve before the editor opens

- [ ] On open, the loading screen shows until a `POST /api/connector-entities/keys-in-use` completes; only then does the region editor render with options. (Throttle the network in DevTools or delay the route to make the order visible.) — manual
- [ ] The picker's options for existing entities show their stored labels (**Leads** and **Pipeline**, not their keys); the lookup treats this connector's own keys as free (its own tabs are not stepped to `_2`). — manual

### §6b — A recommit names the entities it creates

Edit Layout Plan locks each region's entity: the Target entity picker is disabled and "+ Create new entity" is not offered, so a recommit only creates an entity when the stored plan targets a key that has no entity yet. The API steps below run against the sheets connector's plan (`PATCH /api/connector-instances/<id>/layout-plan/<planId>`, then `POST /api/connector-instances/<id>/layout-plan/<planId>/commit`). The 400 and 409 are answered before anything is enqueued, so they don't depend on the connector type; the agent walk saw both on the file-upload connector's plan.

- [ ] In Edit Layout Plan, select a region: the Target entity picker is disabled and there is no **+ Create new entity**. — manual
- [ ] PATCH the plan so one region targets a new key **`recommit_made`**, then recommit with `entityLabels: { "recommit_made": "Recommit-made" }`. After the job, entity **Recommit-made** (`recommit_made`) exists, and every existing entity kept its label (**Leads** and **Pipeline** included). PATCH the plan back afterwards. — manual (the recommit job reads the spreadsheet through the vendor account)
- [ ] The same recommit with `entityLabels` naming a key the stored plan doesn't target (`{ "not_a_target": "x" }`) is refused with **400** `LAYOUT_PLAN_INVALID_PAYLOAD` ("Label given for "not_a_target", which no region targets"), and nothing is enqueued (the org's `layout_plan_commit` job count is unchanged). — backend
- [ ] PATCH the plan so a region targets **`rerun_sheet1`** (§5's other connector holds it), then recommit: refused with **409** `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR`, `details.key = "rerun_sheet1"` and `details.conflictingConnectorName = "rerun"`; nothing is enqueued and no entity is created. PATCH the plan back afterwards. — backend
- [ ] With the plan still targeting `rerun_sheet1`, open Edit Layout Plan and press **Commit**: the editor shows a `FormAlert`: **The key "rerun_sheet1" is already used by the connector "rerun", so this layout plan can't be committed. Free the key on that connector, or re-import this spreadsheet as a new connector. (CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR)** It doesn't say "Pick another entity", which this view can't do. — manual

### §6c — Load error, Retry and focus

Any connector works for the first three steps and the last (the walk used the file-upload `q3_forecast`, failing the requests with Playwright `page.route` 500s).

- [ ] Make `GET /api/connector-instances/<id>` fail (Playwright `page.route` returning 500, or DevTools request blocking) and reload the page. The view shows an error alert with **Retry** and **Back**; no editor and no options appear. Focus is **not** moved onto Retry on this first error.
- [ ] Tab to **Retry** and press Enter while the route still fails. The loading screen shows, then the error again, and **focus is back on Retry** (`document.activeElement` is the Retry button).
- [ ] With focus on Retry, fail again, but this time move focus to the **Back** button (or a link) while the reload is in flight. When the error returns, focus stays where you moved it; Retry does not take it.
- [ ] Repeat the first step blocking `GET …/layout-plan/edit-context` instead: same error + Retry, and Retry sends only `GET …/edit-context`.
- [ ] On the sheets connector, block `…/edit-context`, then unblock it and press Retry: the loading screen shows, then the editor opens. — manual
- [ ] Only the failed query is refetched on Retry: with only the connector query failing, Retry sends `GET /api/connector-instances/<id>` and not `…/edit-context` again.

### §6d — A failed background refresh keeps the editor open

- [ ] On the sheets connector, with the editor open, make both `GET /api/connector-instances/<id>` and `…/edit-context` start failing, then trigger a background refetch (switch tab away and back: `visibilityState` hidden → visible). The editor **stays open** with its regions; no error screen replaces it. — manual

---

## §7 — The other import workflows

- [ ] **Google Sheets:** a new connector from a spreadsheet whose first tab is **Sheet1**, made after §2's `q3_forecast` exists: the picker loads only after `keys-in-use` resolves; the commit request's target key is `<spreadsheet_title>_sheet1` (or its `_2` step), valid and unlike any other connector's; Commit succeeds; the entity is labelled **Sheet1**. — manual
- [ ] **Microsoft Excel:** the same with a workbook whose first tab is **Sheet1**. — manual
- [ ] In either, re-pick a different spreadsheet before the first one's options appear: the options that show are the second spreadsheet's tabs, with keys derived against its name. — manual

---

## §8 — Existing data is unchanged by the deploy

The branch has no migration and no seed change, so nothing rewrites stored keys, labels or plans when it boots; the label change applies only to writes made after it. A row-by-row comparison needs a snapshot taken before the branch's code first ran against the database, which a fresh slot DB can't give (it holds no connectors before the walk).

- [ ] `git diff --stat origin/main...HEAD -- apps/api/drizzle apps/api/src/services/seed.service.ts` prints nothing: no migration and no seed change on the branch. — backend
- [ ] On a database that already holds connectors (your main checkout's dev DB, say), **before** switching it to this branch: check out `main`, stop its dev stack, and record `psql "$DATABASE_URL" -Atc "SELECT id, key, label FROM connector_entities WHERE deleted IS NULL ORDER BY id" > /tmp/smoke-1480/before-entities.txt` and `psql "$DATABASE_URL" -Atc "SELECT id, md5(plan::text) FROM connector_instance_layout_plans ORDER BY id" > /tmp/smoke-1480/before-plans.txt`. Then check out this branch, rebuild core, boot `npm run dev` (its `db:seed` runs; no migration), touch no connector, and run the same two queries into `after-*.txt`. `diff` of each pair prints nothing. — manual

---

## §9 — Storybook stories (product sign-off)

Web Storybook for this slot: `http://localhost:7027` (`npm run storybook` from `apps/web`; the slot's `.env` sets `STORYBOOK_PORT`).

- [ ] `workflows-fileuploadconnector-fileuploadreviewstepui--key-in-use-by-other-connector` renders the Review step's alert naming "Sales 2024", with no id.
- [ ] `modules-regioneditor-newentitydialogui--key-in-use-by-other-connector` plays to "Key is already used by Sales 2024 in this org."
- [ ] `workflows-fileuploadconnector-fileuploadregiondrawingstepui--sheet-entity-options` lists tabs "Sheet1" (key `q3_forecast_sheet1`) and "Q3-Sales" (key `q3_sales`), labelled with the tab names, and the keys match what §2 observed the derivation produce.
- [ ] Product's sign-off of the three stories is on record (the plan records it on 2026-12-30); confirm nothing in them has changed since. — manual

---

## §10 — Release note

- [ ] `release-notes/unreleased/1480-entity-label-and-sheet-keys.md` is `kind: fix` and reads, in the user's terms: a new entity created while importing keeps the name typed, a spreadsheet connector's entities keep their names through every sync and layout change, and a second spreadsheet whose tab names match an earlier one imports without a key clash. No issue number, path, URL or role. — backend
- [ ] `npm run lint:release-notes` passes on the branch. — backend
- [ ] Each claim in the note holds per this walk: §1 (name kept), §3 (names kept through sync and recommit), §2 (second spreadsheet, no clash). — manual

---

## Agent walk record

Evidence only, not a confirmation: the boxes above stay for the human. `/smoke-walk` walked the first version of this checklist on 2026-12-30 against slot 2 at head `0991fa1f` (owner, admin and member sessions; `e2e-fixture`). Report and screenshots: `packages/e2e/test-results/smoke-walk-1480/smoke-walk-ENTITY_LABEL_AND_SHEET_KEYS.md` (git-ignored).

**32 verified · 18 could-not-automate · 4 mismatch.** None of the mismatches is a defect in this change; each was the checklist's own assumption, and the steps above are corrected.

| # | Step (first version) | Observed | Disposition |
|---|---|---|---|
| M1 | §1a: ask a portal "What entities does this station have?"; `station_context` names **Header only contacts** | The station's roster and `station_context` name a station's curated views by the **view's** label, so an entity's own label never reaches the agent there | checklist assumption, corrected: the step now asks through `tag_target_list` (Tags pack), which names entities by their own label |
| M2 | §1b: each region "bound to its own tab's entity (the picker's default)" | A new region's Target entity starts empty ("Select entity…"); once picked, labels and keys were right | checklist assumption, corrected: §1b picks each tab's option |
| M3 | §3a: Edit layout plan → Commit on the file-upload `q3_forecast` | "Connector "file-upload" does not support layout-plan editing"; a recommit through the API was accepted, then its job failed with `FILE_UPLOAD_S3_NOT_PRESENT` (the draft commit deletes the upload) | checklist assumption, corrected: §3a and §6 use a Google Sheets or Excel connector, `— manual` where they need the vendor account |
| M4 | §6a: loading screen until `keys-in-use` completes, on the file-upload connector | Same as M3: no editor, no `keys-in-use` request | checklist assumption, corrected (as M3) |

Also corrected from the walk: §5's quoted alert now includes the error code in parentheses (the step itself verified), and §8 no longer assumes a pre-branch snapshot exists (the slot DB held no connectors before the walk).


## Manual walk record

Evidence only, not a confirmation: the boxes above stay for the human. Walked by the human with the agent on 2026-12-30 and 2026-12-31 against slot 2 (web :3020, API :3021), e2e-fixture org, a real Google account; each result checked against slot 2's database (connector, entities, jobs). Steps first walked before 01:40 UTC on 2026-12-31 left no trace in the database, so §5 and adversarial §7 were walked again and checked.

| Step | Observed | Result |
|---|---|---|
| §7 Google Sheets | Sheet1 tab: label **Sheet1**, key `smoke_sheet1`, commit succeeded | verified |
| §7 Microsoft Excel | not walked | waived by the human (no Microsoft account walk) |
| §7 re-pick | spreadsheet B's tabs and B-based keys, nothing from A | verified |
| Preflight sheets connector | tabs Leads, Pipeline → keys `leads`, `pipeline`, commit succeeded (connector `2c5a7963`, 01:42 UTC) | verified |
| §3a | recommit sent empty `entityLabels`; Leads and Pipeline kept | verified |
| §3b | after Sync now, Leads and Pipeline kept | verified |
| §4 | "+ Create new entity" with key `q3_sales` named `q3_forecast` | verified |
| §5 two-tab race | tab B stayed on Review with the 409 naming tab A's connector; one commit, nothing from tab B in the database | verified |
| §6a / §6b UI | loading held until keys-in-use finished; the picker showed Leads, disabled | verified |
| §6b editor 409 | plan pointed at `q3_sales`; Commit showed the 409 naming `q3_forecast`; no job, entities unchanged; plan restored | verified. Found: the import's advice ("Pick another entity…") can't be followed in Edit Layout Plan; fixed in `292a1c4b` (the view's own wording). A drawn region there can't be deleted: filed #1488, predates this branch |
| §6b backend (`recommit_made`, 400, 409 via API) | not walked: superseded by the editor 409 above and the integration tests | — |
| §6c / §6d | first error doesn't take focus; a failed Retry returns focus to Retry; focus moved to Back stays; unblock + Retry opens the editor; a failed background refresh keeps the editor open | verified |
| §8 | not walked | waived by the human: the branch has no migration or seed change |
| §9 | product sign-off on the stories stands; no story file changed since | verified |
| §10 | wording confirmed. The rename-then-sync claim had no in-app path (no syncing connector type allows writes; a REST walk confirmed Edit is disabled), so the note and §3 now say names are kept through sync and layout change (`b61f5fe2`) | verified after correction |

---

## Sign-off

- [ ] §1 — a typed label and a tab name become the new entity's label, everywhere it's shown.
- [ ] §2 — proposed keys are valid, stepped against the organization's keys, unique.
- [ ] §3 — names survive a recommit and a sync.
- [ ] §4 — "+ Create new entity" names the connector holding a key.
- [ ] §5 — a clash at Commit is a 409 naming the connector, nothing written; troubleshooting entry found.
- [ ] §6 — Edit Layout Plan waits for keys, labels recommit-made entities, refuses a clash, and its load error / Retry / focus / background refresh behave.
- [ ] §7 — Google Sheets and Excel (manual).
- [ ] §8 — existing keys and plans unchanged.
- [ ] §9 — stories render and match; sign-off on record.
- [ ] §10 — release note.
- [ ] Regression proof reviewed.
- [ ] <date + name> — confirmed against my own running stack

---

## Bug-filing template

```
**Section:** §<X> — <name>
**Step:** <which step>
**Expected:** <what this doc says should happen>
**Got:** <screenshot, network request/response, db rows>
**Repro:** <file uploaded, clicks, preconditions>
**Identifiers:** org / connector instance / entity ids / plan id / job id
```
