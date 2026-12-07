# AI_SERVICE_MODEL_ROLES — Smoke Suite

Manual smoke test for [#1172](https://github.com/EnterpriseBT/portal-ai/issues/1172): every model call goes through `AiService` on one of six model roles. Today's models are the role defaults, `AI_MODEL_<ROLE>` overrides one, and a bad value refuses boot. Each call logs `ai.usage`, and a provider failure reaches the user only as fixed copy.

**Branch under test:** `feat/1172-ai-service-model-roles` (PR [#1225](https://github.com/EnterpriseBT/portal-ai/pull/1225), into `epic/ai-model-control`).

Run **§Preflight** once. After that each section stands alone. Most of the truth is in the **API log** (the `npm run dev` terminal), so the steps are mostly `— backend`: walked by watching the log while driving the app. Steps a browser can drive and read are untagged, and `/smoke-walk` can attempt them.

Tags: untagged = agent-walkable in the browser · `— backend` = read the API log, the process exit or a curl · `— manual` = needs a human (restarting the API with different env, visual judgment).

---

## Preflight

### Environment

- [ ] `git checkout feat/1172-ai-service-model-roles && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`: core gained `registries/ai-model-roles.ts`, and the API reads its dist. **No migration.**
- [ ] `apps/api/.env`: remove any `INTERPRET_CLASSIFIER_MODEL` / `INTERPRET_AXIS_NAME_MODEL` lines (they are read nowhere now), and make sure no `AI_MODEL_*` line is set yet. Set `LOG_FORMAT=json` while walking, so the `ai.usage` lines are easy to grep (e.g. `npm run dev 2>&1 | tee /tmp/api.log`).
- [ ] `npm run dev` boots cleanly (API :3001, web :3000), and you can sign in at http://localhost:3000.

### Fixtures

- [ ] A station with the **`visualize`** toolpack enabled (for `visualize_d3`) and an entity with a few numeric columns (the Sandbox demo entities are fine).
- [ ] A small CSV or XLSX for a file-upload connector (`SampleFiles` in the upload workflow works).
- [ ] A REST API connector draft, or any public JSON endpoint you can probe (e.g. `https://jsonplaceholder.typicode.com/users`).
- [ ] An org whose tier has **`advancedViewFilters`** (the e2e org does), with an entity you can open in the curated view editor.

### Reset between runs

- [ ] No data reset needed: the change writes nothing new. Between §4 and §6, restore `apps/api/.env` (no `AI_MODEL_*`, the real `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` unset or back to your value) and restart the API.

---

## §1 — Boot: the role defaults are logged (slice 2)

- [ ] With no `AI_MODEL_*` set, the API's boot log carries **`AI model roles resolved`** with `aiModels` = `{ agent: "claude-sonnet-4-6", chart_codegen: "claude-opus-4-8", spreadsheet_interpret: "claude-haiku-4-5-20251001", api_field_classifier: "claude-haiku-4-5-20251001", api_transform_suggester: "claude-haiku-4-5-20251001", view_filter_suggester: "claude-haiku-4-5-20251001" }`. — backend

## §2 — Every call site logs `ai.usage` on its role, with today's models (slices 3–6)

Each step: do the action, then find the matching `"event":"ai.usage"` line. It must carry `role`, `modelId`, `provider: "anthropic"`, `account: "platform"`, your `organizationId` (not null), `inputTokens` / `outputTokens` as numbers, and `durationMs`.

- [ ] **Agent.** In a portal session, send **"What entities are in this station?"** The answer streams as before. — browser
- [ ] …the log shows **one `ai.usage` line for the turn**: `role: "agent"`, `modelId: "claude-sonnet-4-6"`, a `steps` count ≥ 1, plus an earlier **`Agent turn started`** line with the same role and model. — backend
- [ ] **Chart codegen.** In the same session: **"Chart the average of a numeric column by category as a bar chart."** A chart renders. — browser
- [ ] …an `ai.usage` line with `role: "chart_codegen"`, `modelId: "claude-opus-4-8"`, nonzero `outputTokens`; the old `codegen usage` log line no longer appears. — backend
- [ ] **Spreadsheet interpret.** Start a file-upload connector with the CSV/XLSX and go through to the region review. The suggested regions and field names appear as before. — browser
- [ ] …one or more `ai.usage` lines with `role: "spreadsheet_interpret"`, `modelId: "claude-haiku-4-5-20251001"`. — backend
- [ ] **API field classifier.** In a REST API connector, probe the endpoint. The column types are suggested as before. — browser
- [ ] …`ai.usage` with `role: "api_field_classifier"`, Haiku 4.5. — backend
- [ ] **API transform suggester.** In the same connector, use **Suggest transform** (prompt hint: **"one record per user"**). An expression such as `$` or `$.*` fills the editor. — browser
- [ ] …`ai.usage` with `role: "api_transform_suggester"`, Haiku 4.5. — backend
- [ ] **View filter suggester.** In a curated view's advanced filter, ask **"rows where the first numeric column is above 10"**. A SQL filter fills the editor and previews. — browser
- [ ] …`ai.usage` with `role: "view_filter_suggester"`, Haiku 4.5. — backend

## §3 — One override changes only its role (slice 2–3)

- [ ] Set `AI_MODEL_API_TRANSFORM_SUGGESTER=claude-sonnet-4-6` in `apps/api/.env` and restart the API. — manual
- [ ] Boot log `aiModels.api_transform_suggester` is `claude-sonnet-4-6`; the other five are unchanged. — backend
- [ ] Repeat §2's **Suggest transform**: its `ai.usage` shows `modelId: "claude-sonnet-4-6"`. Repeat the agent prompt: its line still shows `claude-sonnet-4-6` for `agent`, and a REST probe's classifier line still shows Haiku. — backend
- [ ] Remove the override and restart. — manual

## §4 — A bad override refuses boot (slice 2)

Restart the API after each `.env` change; read the fatal line and the exit.

- [ ] `AI_MODEL_AGENT=nope` → fatal **`AI model config is invalid — refusing to start`** with `code: "AI_MODEL_CONFIG_INVALID"`, message `AI_MODEL_AGENT is "nope", which is not a known model. Expected one of: claude-sonnet-4-6, claude-opus-4-8, claude-haiku-4-5-20251001.`, and the API process exits (nodemon reports a crash, `:3001` refuses connections). — backend
- [ ] `AI_MODEL_CHART_CODEGEN=` (empty) → the same fatal line, message `AI_MODEL_CHART_CODEGEN is set but empty. Unset it to use the default (claude-opus-4-8), or set one of: …`. — backend
- [ ] `AI_MODEL_VIEW_FILTER_SUGGESTER="   "` (whitespace only) → the "set but empty" message for that variable. — backend
- [ ] Remove the line; the API boots again with §1's log. — manual

## §5 — Provider failures reach users only as fixed copy (slices 3–6)

Set `ANTHROPIC_API_KEY=sk-ant-invalid-smoke` and restart. Every call now gets a 401 from Anthropic.

- [ ] **Agent:** send any prompt. The session shows **"The AI service isn't set up correctly. Contact your administrator."**, and nothing like `invalid x-api-key` or `authentication_error`. — browser
- [ ] **Chart:** (same session, if the agent can't run, skip to the next) — n/a under a bad key; covered by the unit suite. Note it and move on.
- [ ] **Suggest transform:** the editor shows an error with that same sentence; in devtools, the `POST /api/connector-instances/suggest-transform` response is `502` `REST_API_TRANSFORM_SUGGEST_FAILED` with exactly that `message`, and the body contains no `x-api-key` / `authentication_error` / `sk-ant`. — browser
- [ ] **View filter suggest:** `POST /api/curated-views/filter-sql/suggest` answers `502 CURATED_VIEW_FILTER_SUGGEST_FAILED`, and its body carries no provider text. — browser
- [ ] **Assistant handling failure** isn't an AI error: not walkable by hand, covered by `portal.service.test.ts` ("doesn't blame the AI service when handling a chunk fails"). — backend
- [ ] **REST probe:** the probe still completes, with heuristic column types; nothing in the UI quotes the provider. — browser
- [ ] **API log:** each failure logged one `"event":"ai.error"` at **warn** with `role`, `modelId`, `kind: "auth"`, `organizationId`, and an `err` whose `status` is `401`. The `err` carries **no** `requestBodyValues`, `responseHeaders`, `responseBody`, or the key itself (`grep sk-ant-invalid /tmp/api.log` finds nothing). — backend
- [ ] Restore the real key and restart. — manual

## §6 — A hung model call times out with the timeout copy (slice 3)

- [ ] In a spare terminal, start a listener that accepts and never answers: `node -e "require('net').createServer(()=>{}).listen(9999)"`. Set `ANTHROPIC_BASE_URL=http://localhost:9999/v1` and restart the API. — manual
- [ ] **Suggest transform:** after **about 30 s** (the setup roles' timeout), the editor shows **"The AI model took too long to respond. Try again."**; the 502's `message` is exactly that. — browser
- [ ] …the log shows `ai.error` with `role: "api_transform_suggester"`, `kind: "timeout"`, `durationMs` ≈ 30000. — backend
- [ ] **Agent:** the agent turn has no time limit of its own (a tool may legitimately run for minutes), so a hung provider keeps the turn waiting. Confirm only that the setup role above timed out; skip the agent here. — backend
- [ ] Stop the listener, unset `ANTHROPIC_BASE_URL` (or restore yours) and restart. — manual

## §6b — A slow tool doesn't end the turn (code review fix)

- [ ] With the real key and no `ANTHROPIC_BASE_URL` override, ask for a chart that takes a while: **"Chart every numeric column against every other as a scatterplot matrix, with a regression line and a tooltip on each point."** Even if codegen takes over a minute, the chart (or the data-table fallback) arrives, and the session never shows "The AI model took too long to respond." — browser
- [ ] …the log shows the `chart_codegen` `ai.usage` line with its `durationMs`, then the agent's `ai.usage` for the turn. — backend

## §7 — The proxy setting still routes every role (slice 3)

- [ ] With `ANTHROPIC_BASE_URL` set to your proxy/gateway (or the default unset), §2's agent and suggest-transform still answer. §6 already showed that a set `ANTHROPIC_BASE_URL` routes the setup roles and the agent through it. — backend

## §8 — Docs and config surfaces (slice 7)

- [ ] `grep -rn "INTERPRET_CLASSIFIER_MODEL\|INTERPRET_AXIS_NAME_MODEL" apps packages deploy docs --include=*.ts --include=*.md --include=*.yaml --include=.env.example` finds nothing outside the AI_SERVICE_MODEL_ROLES phase docs. — backend
- [ ] `apps/api/.env.example` lists the six `AI_MODEL_*` with their defaults; `deploy/helm/portalai/values.yaml` shows them as commented `config` examples; the Helm README's `config` row and "LLM" egress bullet mention them. — backend
- [ ] `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 names each LLM row's role and override variable. — backend
- [ ] `cd apps/api && npm run test:unit -- --testPathPattern ai-provider-boundary` passes (the boundary guard). — backend
- [ ] `docker-compose.yml` no longer defines an `ollama` service or `ollama_data` volume, and `docker compose config -q` is clean. — backend
- [ ] In the app, **Help → Troubleshooting**, search **"AI took too long"**: the entry "An AI feature says the model took too long or is busy" ranks first. Searching **"ai service isn't set up correctly"** finds its own entry. — browser

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro (prompt/click, `.env` lines set): · Identifiers (org id, the `ai.usage` / `ai.error` log line):
