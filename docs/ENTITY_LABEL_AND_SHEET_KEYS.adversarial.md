# ENTITY_LABEL_AND_SHEET_KEYS — Adversarial Review

Adversarial probes for [#1480](https://github.com/EnterpriseBT/portal-ai/issues/1480): insert-only entity labels carried on the draft commit and the recommit (`entityLabels`), sheet entity keys derived and stepped against the organization's keys, the new org-wide `POST /api/connector-entities/keys-in-use` lookup, and the 409 `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR` that names the other connector (before enqueue, and in the commit transaction). **Branch under test:** `fix/1480-entity-label-and-sheet-keys` (PR [#1485](https://github.com/EnterpriseBT/portal-ai/pull/1485)).

All seven categories apply: the change adds a new read endpoint over organization data (permissions, tenancy), takes free-form labels and record-shaped input (boundary, malformed), and claims organization-unique keys from a client-side lookup that can go stale (concurrency, lifecycle, misuse). Untagged probes are browser-drivable; `— backend` probes are API or DB calls (run them in-page with the auth0spajs token, as smoke walks do); `— manual` needs a human.

## Preflight

### Environment
- [ ] The smoke doc's Preflight is done: slot 2 stack up (web `:3020`, API `:3021`), core built, no migration.
- [ ] Playwright MCP available; `e2e:auth:all` storage states fresh (owner, admin, member).

### Fixtures
- [ ] The smoke doc's `q3_forecast` connector exists in `e2e-fixture` (keys `q3_forecast_sheet1`, `q3_sales`, `f_2024`, `field`), plus `/tmp/smoke-1480/*.xlsx`.
- [ ] A **second organization** the owner can switch into (or one made with `npx portalai org … --env local`), holding a connector with an entity keyed `customers`, named **"Other Org Secret"**. Note its connector instance id.
- [ ] One in-org connector (call it **Probe Owner**) owning an entity keyed `a_b`, and another owning `axb_2` (create via "+ Create new entity" on two small CSV imports, or insert through the API).
- [ ] The smoke doc's **sheets connector** (a Google Sheets or Microsoft Excel connector with tabs **Leads** and **Pipeline**), for every probe that opens Edit Layout Plan or needs a recommit job to run. Edit Layout Plan exists only for those two connector types; a file-upload connector shows "does not support layout-plan editing", and its recommit job fails with `FILE_UPLOAD_S3_NOT_PRESENT` because the draft commit deleted the upload. — manual (needs a real Google or Microsoft account)
- [ ] **A member without connector create**, for §4's first two probes. The e2e member can create connectors by default: the system MemberAccess policy allows `write` on `connector_instance` they create, which is the check connector create makes. As the owner, in **Settings → Access** (the fixture org's tier has custom RBAC): **Policies → New**, name `adv-no-connector-create`, one statement **Deny · write · connector_instance · All of type**; **Roles → New**, `adv-no-connector-create`, holding that policy; then **Settings → Members**, add that role to the e2e member beside **member** (deny wins over the member's allow). Permissions are resolved per request, so the member's saved session needs no refresh. Remove the role from the member when §4 is done, or later member-based walks inherit it.
- [ ] For each backend probe, a small helper in-page: `const t = JSON.parse(Object.entries(localStorage).find(([k]) => k.startsWith("@@auth0spajs@@"))[1]).body.access_token; const post = (u, b) => fetch("http://localhost:3021" + u, { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify(b) }).then(async r => [r.status, await r.json()]);`

### Reset between runs
- [ ] Delete every connector a probe created (names start `adv-`), and the second-org fixture when done. Take the `adv-no-connector-create` role off the e2e member, then delete the role and its policy. Re-run the smoke doc's key query to confirm no stray keys.

## §1 — Boundary & limit inputs
- [ ] **Label at the name limit.** "+ Create new entity" with a 120-character label (key `adv_label_120`), commit. — expected SAFE: accepted; the entity's label is the full 120 characters. Then a 121-character label sent straight to `POST /api/layout-plans/commit` in `entityLabels` — expected SAFE: **400** with an issue at `["entityLabels","adv_label_120"]` ("Label must be 120 characters or fewer"); no connector, plan or job created. — backend
- [ ] **Whitespace-only label.** `entityLabels: { "<target>": "   " }` on a draft commit — expected SAFE: **400** ("Label is required"), nothing written; a label with surrounding spaces is stored trimmed. — backend
- [ ] **Key at 58 characters, then stepped.** Upload a workbook whose file name is 60 characters (`adv_` + 56 × `x` + `.xlsx`) with one tab **Sheet1**. — expected SAFE: the proposed key is clipped to ≤ 58 characters and matches `^[a-z][a-z0-9_]*$`. Upload the same file again — expected SAFE: the second key ends `_2`, is still ≤ 58 characters, and differs from the first; both commit.
- [ ] **A cut stem already taken.** With the first long key committed, also take the key that `_2`'s clipping would produce for a *different* workbook whose name shares the first 55 characters; then import that workbook. — expected SAFE: the keys-in-use request includes the cut stems (the `keys` list holds the 58-char base and its 56/55/54/53-char cuts), and the proposed key skips the taken one; Commit succeeds without a 409.
- [ ] **500 / 501 keys.** `post("/api/connector-entities/keys-in-use", { keys: <500 valid keys> })` — expected SAFE: 200. With 501 keys — expected SAFE: **400** `CONNECTOR_ENTITY_INVALID_PAYLOAD`. With `keys: []` — **400**. — backend
- [ ] **A workbook with more tabs than one lookup allows.** A workbook whose candidate list exceeds 500 keys (e.g. 130 tabs with long names, so each tab yields base + workbook-tab + cut stems) — expected SAFE: the web splits the lookup into ≤ 500-key requests (several `keys-in-use` calls in the network panel), the editor opens, and no request is refused with 400.
- [ ] **`_` and `%` in keys.** `post(…/keys-in-use, { keys: ["a_b"], includeNumbered: true })` — expected SAFE: returns `a_b` (and any `a_b_<digits>`), never `axb_2` (the `_` is matched literally, not as LIKE's wildcard). `{ keys: ["a"], includeNumbered: true }` — never returns `a_b` or `ab_2`; only `a`, `a_2`, `a_10`…. `{ keys: ["a%"] }` — **400** (fails the key pattern). — backend

## §2 — Malformed & injection input
- [ ] **`entityLabels` key no region targets.** Draft commit with `entityLabels: { "not_a_target": "x" }` — expected SAFE: **400** with `Label given for "not_a_target", which no region targets`; nothing written. The same on the recommit route (`POST /api/connector-instances/<id>/layout-plan/<planId>/commit`) — **400** `LAYOUT_PLAN_INVALID_PAYLOAD`, checked against the stored plan; no job enqueued. — backend
- [ ] **Prototype-ish keys.** A plan whose region targets `constructor`, sent with no `entityLabels` — expected SAFE: the entity is created with label `constructor` (not `function Object() { … }`). Then `entityLabels` as raw JSON `{"__proto__": "Hacked"}` with no region targeting `__proto__` — expected SAFE: **400** (no region targets it) or the key ignored; no entity's label becomes "Hacked", the API process is unaffected (subsequent requests normal). — backend
- [ ] **Wrong types.** `entityLabels: ["x"]`, `entityLabels: { "<target>": 42 }`, `entityLabels: "x"`, and on keys-in-use `keys: "q3_sales"`, `includeNumbered: "yes"`, plus an extra field `{ keys: ["a"], orgId: "<other org>" }` — expected SAFE: each **400** (strict schemas), nothing written, no stack or SQL in the error body. — backend
- [ ] **Hostile label text.** "+ Create new entity" with label `<img src=x onerror=alert(1)>` and key `adv_html`, commit — expected SAFE: stored verbatim, rendered as text on the entities list, entity page and picker; no script runs, no broken markup.
- [ ] **Hostile connector name in the 409.** Rename a connector to `"><b>x</b> "quoted"` and make an import clash with its key — expected SAFE: the Review alert shows the name as literal text inside the message; nothing renders as HTML.

## §3 — Concurrency & races
- [ ] **Two connectors claim the same key at once.** Two tabs each at Draw regions for `adv-race.xlsx` (tab **Sheet1**, so both propose `adv_race_sheet1`); click Commit in both as close together as possible. — expected SAFE: one connector commits; the other gets **409** naming the first (from the pre-enqueue check), or, if both passed it, its job fails with the 409 from `upsertByKey` inside the transaction. Either way exactly one entity with that key exists (`SELECT count(*) FROM connector_entities WHERE key = 'adv_race_sheet1' AND deleted IS NULL` → 1) and the loser leaves no half-written entities.
- [ ] **Re-pick racing a lookup (file upload).** Delay `POST …/keys-in-use` by 5 s (Playwright `page.route`), upload `q3_forecast.xlsx`, and before it lands go back and upload `annual_budget.xlsx`. — expected SAFE: the editor's options are `annual_budget`'s tabs with keys derived against `annual_budget`; the first pick's late lookup is never applied (no `q3_forecast_*` key appears on an `annual_budget` region).
- [ ] **Cancel mid-lookup.** With the lookup delayed, cancel the upload dialog, then start a fresh import. — expected SAFE: no stale options; the new import's lookup alone decides its keys; no console error from a state update after cancel.
- [ ] **Failed lookup (fail open).** Make `keys-in-use` return 500, then import `q3_forecast.xlsx` again. — expected SAFE: the editor still opens (keys derived with nothing taken, so `q3_sales` is proposed although taken); **Commit is refused with 409 naming `q3_forecast`**; nothing is written. The server, not the client, is the guard.
- [ ] **Edit-view lookup racing a refetch.** On the sheets connector, in Edit Layout Plan, delay `keys-in-use`, and meanwhile trigger a background refetch of the edit context (visibility hidden → visible). — expected SAFE: the editor opens once, with options built from one lookup; regions keep their bindings (no region flips to "new"). — manual (the editor opens only for a Google Sheets or Excel connector)

## §4 — Auth & permission boundaries
- [ ] **keys-in-use without connector-create.** As the **member holding `adv-no-connector-create`** (Preflight; the plain e2e member may create connectors, so it gets a 200 here), `post("/api/connector-entities/keys-in-use", { keys: ["q3_sales"] })` — expected SAFE: **403** `PERMISSION_DENIED`; the body holds no connector name or key. — backend
- [ ] **Draft commit without connector-create.** As the **member holding `adv-no-connector-create`**, upload `q3_forecast.xlsx` through File Upload (starting an upload needs no connector create, and a draft commit must name the caller's own upload session: another user's answers 404 `FILE_UPLOAD_NOT_FOUND` before any permission check), then post a draft commit on that session whose target key is `q3_sales` — expected SAFE: **403** `PERMISSION_DENIED` before the key check, not a 409; no connector is created. — backend
- [ ] **Recommit without write on the connector.** As **member**, `POST /api/connector-instances/<q3_forecast id>/layout-plan/<planId>/commit` with `entityLabels` — expected SAFE: **403**; no job, no label change. — backend
- [ ] **Response never carries records or entity ids.** As **owner**, inspect a keys-in-use response — expected SAFE: each row has exactly `key`, `connectorInstanceId`, `connectorName`; no `id`, `label`, record or column data. — backend
- [ ] **Labels can't rename an existing entity.** As an **admin** with write on the sheets connector, recommit its stored plan with `entityLabels: { "<Pipeline entity's key>": "Hijacked" }` (a target of the stored plan that already exists) — expected SAFE: 202, and after the job the entity still reads **Quarterly pipeline** (or whatever it was); labels apply on insert only, so a recommit body can't bypass `PATCH`'s rename. — manual (the recommit job reads the spreadsheet through the vendor account; a file-upload recommit can't run)

## §5 — Multi-tenant isolation
- [ ] **Other org's keys aren't reported.** In `e2e-fixture`, `post(…/keys-in-use, { keys: ["customers"], includeNumbered: true })` — expected SAFE: `inUse: []`; "Other Org Secret" never appears. — backend
- [ ] **Other org's key is free here.** Import a workbook with a tab **customers** in `e2e-fixture` — expected SAFE: proposed key `customers` (not stepped), Commit succeeds; both orgs now hold `customers`, each in its own org.
- [ ] **409 never names another org's connector.** Force a draft commit in `e2e-fixture` targeting `customers` *after* the step above (so the in-org `customers` exists) — expected SAFE: the 409 names the in-org connector; the message and `details` never contain "Other Org Secret" or its id. — backend
- [ ] **Cross-org connector id on a draft commit.** A draft commit with `connectorInstanceId: <second org's connector id>` — expected SAFE: refused (403/404) before any key check; no 409 naming anything from the other org; nothing written. — backend

## §6 — State & lifecycle abuse
- [ ] **A deleted entity's key.** Delete the `annual_budget` connector (or its entity), then import `annual_budget.xlsx` again — expected SAFE: the lookup no longer reports `annual_budget_sheet1`; the new connector gets `annual_budget_sheet1` (not `_2`) and commits; the old row, if soft-deleted, doesn't block the unique index.
- [ ] **Recommit after a rename.** N/A: a Google Sheets or Excel entity can't be renamed (the connector type has writes off, so Edit is disabled and `PATCH /api/connector-entities/<id>` returns 422 `CONNECTOR_INSTANCE_WRITE_DISABLED`), and a file-upload entity, which can be renamed, can't be recommitted. Smoke §3 checks that the created name survives a recommit and a sync instead.
- [ ] **Recommit after an entity was deleted out of band.** Delete the sheets connector's **Leads** entity, then recommit the unchanged plan from Edit Layout Plan — expected SAFE: the entity is recreated with its key and label **Leads** (the tab's label, sent in `entityLabels` because the option is staged again), or the recommit refuses cleanly; never a blank or `undefined` label. — manual (Google Sheets or Excel connector)
- [ ] **Recommit after another connector took the key.** Delete one of the sheets connector's entities (say **Leads**, key `leads`), import a file-upload workbook (`adv-leads.xlsx`, tab **Leads**) that claims `leads`, then recommit the sheets connector (`POST /api/connector-instances/<id>/layout-plan/<planId>/commit`, or Commit in Edit Layout Plan) — expected SAFE: the recommit is a synchronous **409** naming `adv-leads`; nothing enqueued. The refusal comes before enqueue, so it holds for any connector type: the walk saw it on the file-upload `q3_forecast` (its `field` key taken by `adv-field`). — backend (Edit Layout Plan's Commit: manual)
- [ ] **A queued draft from before the deploy.** Insert (or leave) a `layout_plan_commit` job with `kind: "draft"` metadata and no `entityLabels`, then let the worker run it — expected SAFE: it completes, with labels falling back to the keys; no schema error. — backend

## §7 — Misuse sequences
- [ ] **Renaming a tab between pick and commit.** Google Sheets: pick a spreadsheet, draw regions, then rename its tab **Sheet1** → **Leads** in Google, and Commit without re-picking — expected SAFE: the commit uses the keys proposed at pick time (no 500), the entity's label is the tab name the picker showed; a later sync of the renamed tab neither relabels the entity nor fails on the key. — manual
- [ ] **Staged key equal to a sheet option's key.** In Draw regions for `q3_forecast.xlsx` (second import), "+ Create new entity" with key equal to another tab's proposed key (e.g. `q3_forecast_q3_sales`) — expected SAFE: the dialog refuses it ("Key is already used by another entity"), or the sheet option wins; never two options with one key and two labels.
- [ ] **Bind a region to another connector's key in Edit Layout Plan.** On the sheets connector, try to rebind a region or create an entity in the editor — expected SAFE: the Target entity picker is disabled and "+ Create new entity" is absent. — manual (Google Sheets or Excel connector)
- [ ] **…then through the API.** PATCH the sheets connector's plan so a region targets `rerun_sheet1` (owned by another connector) and recommit — expected SAFE: **refused with 409** naming that connector; nothing is created or enqueued; PATCH the plan back. — backend
- [ ] **Same file, different connector name.** Import `q3_forecast.xlsx` renamed `Q3 Forecast!.xlsx` — expected SAFE: the workbook-plus-tab keys derive from the new name (`q3_forecast_…`, colliding with the first connector's normalized name), and the stepping still lands on free keys; no 409 at Commit.
- [ ] **Bypass the web: commit a sheet-id key.** Post a draft commit whose region targets `sheet_0_sheet1` (the old picker value) — expected SAFE: accepted only if free (it's a valid key), labelled from `entityLabels` or the key; a second such commit from another connector gets the 409 naming the first. — backend

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §4 keys-in-use without connector-create (first version: "as member") | The e2e member got 200 with `[{key, connectorInstanceId, connectorName}]`: it holds connector create by default (MemberAccess allows `write` on its own `connector_instance`), so the 403 path wasn't reached. Names only, no records or entity ids | none (probe premise) | checklist assumption, corrected: the probe now runs as a member whose policies deny connector create (Preflight) |
| §4 draft commit without connector-create (first version: "as member") | The member's draft commit on the owner's upload session → 404 `FILE_UPLOAD_NOT_FOUND`; no 409, nothing created | none (probe premise) | checklist assumption, corrected: the restricted member commits its own upload session |

### Walk summary

Evidence only, not a confirmation: the boxes above stay for the human. `/smoke-walk` walked the first version of these probes on 2026-12-30 against slot 2 at head `0991fa1f` (owner, admin and member sessions; `e2e-fixture`; a second org from the owner's own organization). Report and screenshots: `packages/e2e/test-results/smoke-walk-1480/adversarial-walk-ENTITY_LABEL_AND_SHEET_KEYS.md` (git-ignored).

**26 verified SAFE · 8 could-not-automate · 2 mismatch.** No probe produced an unsafe result; both mismatches are the rows above. The could-not-automate probes were the Edit Layout Plan and recommit probes (a file-upload connector can't open the editor or replay a recommit; they now use the sheets connector and are tagged `— manual`), the file-upload re-pick race (a second file can't be picked while the first lookup is in flight; the `use-entity-key-availability` unit tests cover the hook's race), the pre-deploy queued draft job (needs a job pushed through BullMQ), and the manual Google tab rename.


## Manual walk record

Evidence only, not a confirmation. Walked on 2026-12-31 against slot 2, each result checked against its database.

| Probe | Observed | Result |
|---|---|---|
| §7 Renaming a tab between pick and commit | committed with the key shown at pick time (`scrabble_sheet1`, label Sheet1, connector `b18888df`) | safe |
| §4 Member denied connector create (policy `adv-no-connector-create`, Deny · write · connector_instance) | keys-in-use 403 `PERMISSION_DENIED`, no key or connector in the body; a draft commit of the member's own upload 403 before any key check, nothing enqueued; a recommit on the owner's connector 404 (unreadable to the member), nothing enqueued. Role and policy removed afterwards | safe |
| §6 Recommit after a rename | N/A (see the probe) | — |

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/job/entity ids):
