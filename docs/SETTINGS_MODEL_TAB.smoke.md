# settings-model-tab — Smoke Suite

Manual smoke test for [#1180](https://github.com/EnterpriseBT/portal-ai/issues/1180): Settings → Organization → **AI models** lets a member with permission choose the model each AI feature uses, and every AI result names the model and account that produced it, linking back to that section. **Branch under test:** `feat/1180-settings-model-tab` (PR [#1270](https://github.com/EnterpriseBT/portal-ai/pull/1270), base `epic/ai-model-control`).

Sections are independent after preflight. Steps tagged `— manual` need a human; the rest are `/smoke-walk`-eligible. Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, linking the section (template at the bottom).

**API probe** (used only to read or reset state) = in the browser console on `http://localhost:3000`, signed in:

```js
const tok = JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.startsWith("@@auth0spajs@@") && !k.includes("@@user@@")))).body.access_token;
const api = (path, init = {}) => fetch(`http://localhost:3001/api${path}`, { ...init, headers: { Authorization: `Bearer ${tok}`, "Content-Type": "application/json", ...init.headers } }).then(async r => ({ status: r.status, body: await r.json() }));
```

`GET` = `await api("/organization/ai-models")`.

---

## Preflight

### Environment

- [ ] `git checkout feat/1180-settings-model-tab && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`: core gained `FooterCard`, the attribution fields on the discover-columns result and on `turn_cancelled`, and Help entries. No migration (#1179's `0151` is already on the epic; run `cd apps/api && npm run db:migrate` if your DB predates it).
- [ ] `npm run dev` boots cleanly (API :3001, web :3000), with no `AI_MODEL_*` override in `apps/api/.env`.
- [ ] `ANTHROPIC_API_KEY` is set in `apps/api/.env`: §5 makes real model calls.
- [ ] `apps/web/public/config.js` reads `"DEPLOY_MODE":"saas"` and `"AI_PLATFORM_ACCOUNT_NAME":""` (§6 changes it temporarily).

### Fixtures

- [ ] The `e2e-fixture` org with owner and member users (`npm run --workspace @portalai/e2e e2e:seed`, sessions from `e2e:auth:all`). Note its id (`portalai org list --env local --json`).
- [ ] The fixture org has no live Stripe subscription, so `portalai org set-tier` can move it.
- [ ] Start it on **plus**: `portalai org set-tier <fixtureOrgId> plus --env local --yes`. Plus offers Claude Haiku 4.5 for the portal agent besides the default Claude Sonnet 4.6; Pro also adds Claude Opus 4.8.
- [ ] A station in the fixture org you can open a portal on, and a small CSV (Help → the file upload's sample files work) for §5.

### Reset between runs

- [ ] As the owner, in the console: `await api("/organization/ai-models", { method: "PATCH", body: JSON.stringify({ selections: { agent: null, chart_codegen: null, spreadsheet_interpret: null, api_field_classifier: null, api_transform_suggester: null, view_filter_suggester: null } }) })` → `200`.
- [ ] `portalai org set-tier <fixtureOrgId> plus --env local --yes`.
- [ ] `git checkout apps/web/public/config.js` (undoes §6).

---

## §1 — The section and its layout

- [ ] As the owner, open `http://localhost:3000/settings?tab=organization`. Between **Subscription & Usage** and **Danger zone** there is a section headed **AI models**.
- [ ] Its intro contains, once only, "A feature on its default model follows it, so it changes when Portals AI changes the default." No card repeats a "Follows the default" line.
- [ ] Two groups, each with an icon before its heading: **Portal** (Portal agent, Chart building) and **Connector & view setup** (the other four features).
- [ ] Each feature is a card: title, description, "Sends: …", and at the bottom its picker and "Runs on <model> · Portals AI".
- [ ] At a window ≥ 900px wide, cards sit two per row and the two pickers in each row start at the same height. — manual (visual alignment; the walk can only compare picker `top` values)
- [ ] At 420px wide, the cards stack in one column with no horizontal scroll.
- [ ] Opening `http://localhost:3000/settings#ai-models` (no `?tab=`) lands on the Organization tab with the AI models section scrolled into view.

## §2 — Pickers and saving

- [ ] Open the **Portal agent model** picker. Options in order: "Claude Sonnet 4.6 (default)", "Claude Haiku 4.5", then "Claude Opus 4.8 (not on your plan)" disabled.
- [ ] The Portal agent card shows the upgrade link "View plans" (plus excludes Opus). On plus every feature excludes at least one model, so every card shows it; the member in §4 sees none.
- [ ] Pick "Claude Haiku 4.5". A **Save** button appears. Click it: a dialog "Save AI model changes" reads "This changes the model one feature uses:" and lists "Portal agent: Default (Claude Sonnet 4.6) → Claude Haiku 4.5".
- [ ] The dialog shows no "Earlier turns stay; the new model may not pick up every detail from them." warning (Sonnet → Haiku stays on the same provider and account).
- [ ] Confirm. The toast "AI models saved" appears; the card reads "Runs on Claude Haiku 4.5 · Portals AI"; `GET` shows `agent.selected.modelId: "claude-haiku-4-5-20251001"`.
- [ ] Reload the page: the picker still reads "Claude Haiku 4.5".
- [ ] Pick "Claude Sonnet 4.6 (default)" and save. The dialog lists "Portal agent: Claude Haiku 4.5 → Default (Claude Sonnet 4.6)". After saving, `GET` shows `agent.selected: null` (following the default), and there is no separate "Use default" button anywhere in the section.
- [ ] Cancel instead of confirming on a pending change: the dialog closes and nothing is saved (`GET` unchanged).
- [ ] The lost-context warning on a provider change can't be reached here: every offered model is on the platform's Anthropic account until own-account keys ship (#1181). Check it in Storybook instead: web Storybook (`npm run storybook`, :7007) → AiModelsSaveDialog → **AgentProviderChange** shows the warning, **Default** doesn't. — manual

## §3 — A feature saved on its default

- [ ] Save the agent onto its default model by id: `await api("/organization/ai-models", { method: "PATCH", body: JSON.stringify({ selections: { agent: { modelId: "claude-sonnet-4-6", account: "platform" } } }) })` → `200`. Reload Settings.
- [ ] The picker reads "Claude Sonnet 4.6 (saved, won't follow the default)". Opened, it lists "Claude Sonnet 4.6 (default)" then "Claude Sonnet 4.6 (saved, won't follow the default)" then the rest.
- [ ] Pick "Claude Sonnet 4.6 (default)": Save appears; the dialog lists the agent change; after saving, `GET` shows `agent.selected: null`.

## §4 — Permissions and downgrade

- [ ] Sign in as the **member** (the member identity from `e2e:auth:member`) and open Settings → Organization. The section shows "You can see these settings. Changing them needs permission to change the organization's AI models." Pickers don't open; no Save; no upgrade link.
- [ ] On a cold load (reload with the network throttled), the member never sees a live picker: the section shows "Loading AI model settings" until it renders read-only. — manual (throttling)
- [ ] As the owner, save the agent on "Claude Haiku 4.5". Then `portalai org set-tier <fixtureOrgId> standard --env local --yes` (standard offers only the default). Reload Settings.
- [ ] The Portal agent card reads "Runs on Claude Sonnet 4.6, default (your plan changed) · Portals AI", and its picker shows the saved model by name: "Claude Haiku 4.5 (your plan changed)", disabled in the list.
- [ ] `portalai org set-tier <fixtureOrgId> plus --env local --yes`; reload: the card runs on Claude Haiku 4.5 again.

## §5 — Labels on AI results

Each label reads "<verb> <model> · Portals AI" (the portal turn has no verb) and is a link; following it opens Settings → Organization scrolled to AI models.

- [ ] Open a portal on your station and send "How many entities do I have?". When the answer finishes, under it: "Claude Sonnet 4.6 · Portals AI" (or the agent's saved model).
- [ ] Reload the portal: the same message still shows the label.
- [ ] Send "Using the help tool for each one, explain in detail how connectors, entities, views, stations, tags, toolpacks and roles work in Portals, one long section each." and press the composer's **Cancel** mid-answer. The cancelled answer shows the model label immediately, and still after a reload.
- [ ] Charts need the Visualize pack, which plus doesn't include: run `portalai org set-tier <fixtureOrgId> enterprise --env local --yes` (back to plus afterwards). In a Playground portal ask "Draw a bar chart of these values: North 12, South 7, East 9, West 4.". Under the chart: "Written by Claude Opus 4.8 · Portals AI".
- [ ] Click any label above: the app lands on `/settings?tab=organization#ai-models`, scrolled to the section.
- [ ] Connectors → Catalog → File Upload → Connect, upload a small CSV with a header row, type the range (e.g. `A1:D4`) and **Add region**, create a target entity, click **+ Add row axis** (a region with no header axis runs no model, so it shows no label), then **Interpret**. Discard the import afterwards. On the review step: "Suggested by Claude Haiku 4.5 · Portals AI".
- [ ] Connectors → add a **REST API** connector with base URL `https://jsonplaceholder.typicode.com`, endpoint `/users`. On column review after the scan: "Suggested by Claude Haiku 4.5 · Portals AI" beside the field matches.
- [ ] In that endpoint's form, Preview, choose **Advanced — JSONata transform**, enter a hint "just the names and emails", click **Suggest**: the expression fills and "Suggested by Claude Haiku 4.5 · Portals AI" shows. Edit the expression by hand: the label goes. Suggest again, then switch to **Records path** and back to **Advanced — JSONata transform**: the label is gone.
- [ ] Views → create a view on an entity, switch the filter to SQL, describe "rows created this year", click **Suggest**: the filter fills with "Suggested by Claude Haiku 4.5 · Portals AI". Type in the filter: the label goes.
- [ ] An older portal message from before #1179 (one with `portal_messages.model` NULL in `db:studio`) shows no label. — backend (needs a pre-#1179 row, or set one message's `model` to NULL in `db:studio`)

## §6 — Residency account name

- [ ] Edit `apps/web/public/config.js`: set `"DEPLOY_MODE":"residency"` and `"AI_PLATFORM_ACCOUNT_NAME":"Acme AI"`. Reload Settings: every card reads "Runs on … · Acme AI", and a portal answer's label reads "… · Acme AI". — manual (edits a served file)
- [ ] Set `"AI_PLATFORM_ACCOUNT_NAME":""` and reload: the account reads "your organization's install". — manual
- [ ] `git checkout apps/web/public/config.js`, reload: back to "Portals AI".

## §7 — Help

- [ ] Help → search "change ai model": the FAQ "How do I choose the AI model a feature uses?" is the top result, and its answer names the model marked "(default)".
- [ ] Search "using the default model": troubleshooting "Settings says a feature is using the default model" appears.
- [ ] Search "ai model picker is read only": troubleshooting "I can't change the AI models" appears, naming the permission, no role.
- [ ] Help → Glossary → **AI Model**: its "Found on" line reads `/settings?tab=organization#ai-models`.
- [ ] Search "football scores tonight": no results.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
