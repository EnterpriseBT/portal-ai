# provider-adapters — Smoke Suite

Manual smoke test for [#1176](https://github.com/EnterpriseBT/portal-ai/issues/1176): an install's AI roles can run on models from several providers, chosen in its config (`AI_CONNECTIONS`, `AI_MODEL_CATALOG`, `AI_MODEL_<ROLE>`; Helm `ai.*`), and boot refuses a bad config with every problem listed. **Branch under test:** `feat/1176-provider-adapters` (PR [#1242](https://github.com/EnterpriseBT/portal-ai/pull/1242)).

Run **§Preflight** once. After it, each section stands alone. Steps tagged `— backend` are an `.env` edit, a command or a log read; `— manual` needs an account or server you hold; the rest a browser can drive (`/smoke-walk`).

The wire behaviour per provider (hosts, auth, reasoning, cache markers, streamed tools, structured output) is pinned by `provider-wire.test.ts` against a stub per type; §6 is the optional check against real accounts.

---

## Preflight

### Environment

- [ ] `git checkout feat/1176-provider-adapters && git pull --ff-only`
- [ ] `npm install` (new: `@ai-sdk/amazon-bedrock`, `@ai-sdk/google-vertex`, `@aws-sdk/credential-provider-node`) and `npm run build --workspace=packages/core` (`ai-model-roles.ts` gained the connection types). No migration.
- [ ] `apps/api/.env` has a working `ANTHROPIC_API_KEY` and none of `AI_CONNECTIONS`, `AI_MODEL_CATALOG`, `AI_BYO_POLICY`, `AI_MODEL_*`.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).

### Fixtures

- [ ] The e2e fixture org (`npm run --workspace @portalai/e2e e2e:seed`) with a station on the `data_query` toolpack and one entity with a few numeric rows.
- [ ] A small CSV to upload, e.g. `name,email,amount` with three rows.

### Reset between runs

- [ ] Each backend section edits `apps/api/.env`: restore it to the Preflight state and restart `npm run dev` afterwards. Nothing is written to the database.

---

## §1 — An install that sets nothing behaves as before

- [ ] Boot log (`/tmp/api.log`, or the dev terminal) has `AI model roles resolved` with `aiModels` = agent `claude-sonnet-4-6`, chart_codegen `claude-opus-4-8`, the other four `claude-haiku-4-5-20251001`; `connections: {"anthropic":"anthropic"}`; `catalog: 3`; `promptCaching: "on"` — backend
- [ ] Exactly one AI warning above it: `Model "claude-haiku-4-5-20251001" (anthropic connection "anthropic") drops: chart_codegen reasoning (high).` — backend
- [ ] In a portal on the fixture station, ask **"How many rows does <entity> have?"**: the agent answers with the count.
- [ ] The same turn's `ai.usage` log line has `role: "agent"`, `modelId: "claude-sonnet-4-6"`, `displayName: "Claude Sonnet 4.6"`, `provider: "anthropic"`, and nonzero cache-write or cache-read tokens (the prefix is cached) — backend
- [ ] Ask **"Chart <numeric column> by <name column> as a bar chart"**: a D3 chart renders. Its `ai.usage` line has `role: "chart_codegen"`, `modelId: "claude-opus-4-8"` — backend for the log read
- [ ] Upload the CSV through the file-upload connector: the region review reaches **"Review interpretation"** and proposes columns (the spreadsheet_interpret role, on the portable schema with a nullable rationale).
- [ ] Set `AI_MODEL_AGENT=claude-opus-4-8` in `.env` and restart: the boot log's `aiModels.agent` is `claude-opus-4-8`, and the next agent turn's `ai.usage` names it — backend

## §2 — Boot refuses a bad config, listing every problem

- [ ] Put this in `.env` and restart — backend:

  ```
  AI_CONNECTIONS=[{"id":"oai","type":"openai","apiKeyEnv":"SMOKE_OPENAI_KEY"},{"id":"gcp","type":"vertex","project":"p","location":"us-east5","credentialsJsonEnv":"SMOKE_VERTEX_JSON"}]
  SMOKE_VERTEX_JSON=/path/to/key.json
  AI_MODEL_CATALOG=[{"id":"gpt","connection":"oai","model":"gpt-4o","displayName":"GPT","roles":["agent"],"capabilities":{"tools":true,"streaming":true,"structuredOutput":"native","contextTokens":32768}},{"id":"old","connection":"anthropic","model":"claude-sonnet-4-6","displayName":"Old","roles":["chart_codegen"],"capabilities":{"tools":true,"streaming":true,"structuredOutput":"native","contextTokens":200000},"deprecated":{"retiresOn":"2026-01-01"}},{"id":"nowhere","connection":"vllm","model":"x","displayName":"X","roles":["spreadsheet_interpret"],"capabilities":{"tools":true,"streaming":true,"structuredOutput":"native","contextTokens":200000}}]
  AI_MODEL_AGENT=gpt
  AI_MODEL_CHART_CODEGEN=old
  ```

- [ ] The API exits with `AI model config is invalid — refusing to start` (`AI_MODEL_CONFIG_INVALID`), and one error lists all of these, not just the first — backend:
  - `Connection "oai" names SMOKE_OPENAI_KEY for its credential, but SMOKE_OPENAI_KEY is not set.`
  - `Connection "gcp" names SMOKE_VERTEX_JSON for its credential, but it isn't a Google credentials JSON …`
  - `Model "gpt" can't serve agent: it needs a context of at least 65,536 tokens (declares 32,768).`
  - `Model "gpt": "gpt-4o" is a moving alias; name a dated snapshot, e.g. gpt-4o-2024-08-06.`
  - `Model "nowhere" names connection "vllm", which AI_CONNECTIONS doesn't define.`
  - `AI_MODEL_CHART_CODEGEN is "old", which is deprecated; a role default can't be.`
  - one `The <role> default (claude-haiku-4-5-20251001) is not a known model …` line for each of the four Haiku roles
- [ ] Neither the log nor the error contains `/path/to/key.json` (a credential variable's value is never echoed) — backend
- [ ] Replace `AI_CONNECTIONS` with `[{"id":"x","type":"bedrock","region":"us-east-1","apiKey":"sk-inline"}]` and restart: refused with `AI_CONNECTIONS is invalid at 0 …` (an inlined secret is an unknown key), no `sk-inline` in the output, and no `doesn't define` line per entry — backend

## §3 — Several entries per role

- [ ] Restore `.env`, then add and restart — backend:

  ```
  AI_MODEL_CATALOG=[{"id":"claude-sonnet-4-6","connection":"anthropic","model":"claude-sonnet-4-6","displayName":"Claude Sonnet 4.6","roles":["agent","chart_codegen","spreadsheet_interpret","api_field_classifier","api_transform_suggester","view_filter_suggester"],"capabilities":{"tools":true,"streaming":true,"structuredOutput":"native","contextTokens":200000,"reasoning":true}},{"id":"claude-opus-4-8","connection":"anthropic","model":"claude-opus-4-8","displayName":"Claude Opus 4.8","roles":["agent","chart_codegen"],"capabilities":{"tools":true,"streaming":true,"structuredOutput":"native","contextTokens":200000,"reasoning":true}}]
  AI_MODEL_SPREADSHEET_INTERPRET=claude-sonnet-4-6
  AI_MODEL_API_FIELD_CLASSIFIER=claude-sonnet-4-6
  AI_MODEL_API_TRANSFORM_SUGGESTER=claude-sonnet-4-6
  AI_MODEL_VIEW_FILTER_SUGGESTER=claude-sonnet-4-6
  ```

- [ ] It boots: `catalog: 2`, no AI warnings — backend
- [ ] `cd apps/api && npx dotenv -e .env -- tsx -e 'import("./src/config/ai-catalog.config.js").then(m => { m.initAiConfig(); console.log(m.entriesForRole("agent").map(e => e.id)) })'` prints `[ 'claude-sonnet-4-6', 'claude-opus-4-8' ]` (with the Preflight `.env` it prints all three built-in ids) — backend
- [ ] An agent turn still answers (the agent's default, `claude-sonnet-4-6`).

## §4 — Every role on an OpenAI-compatible server, nothing sent elsewhere — manual

Needs an OpenAI-compatible server you run, e.g. `ollama serve` (port 11434) with a tool-calling model pulled (`ollama pull qwen3:8b`), or vLLM.

- [ ] Restore `.env`, set `ANTHROPIC_API_KEY=` (empty, so any Anthropic call would fail), then add and restart:

  ```
  AI_CONNECTIONS=[{"id":"local","type":"openai-compatible","baseURL":"http://localhost:11434/v1"}]
  AI_MODEL_CATALOG=[{"id":"qwen3-8b","connection":"local","model":"qwen3:8b","displayName":"Qwen3 8B","roles":["agent","chart_codegen","spreadsheet_interpret","api_field_classifier","api_transform_suggester","view_filter_suggester"],"capabilities":{"tools":true,"streaming":true,"structuredOutput":"json","contextTokens":65536}}]
  AI_MODEL_AGENT=qwen3-8b
  AI_MODEL_CHART_CODEGEN=qwen3-8b
  AI_MODEL_SPREADSHEET_INTERPRET=qwen3-8b
  AI_MODEL_API_FIELD_CLASSIFIER=qwen3-8b
  AI_MODEL_API_TRANSFORM_SUGGESTER=qwen3-8b
  AI_MODEL_VIEW_FILTER_SUGGESTER=qwen3-8b
  ```

- [ ] Boot logs one drop warning naming `qwen3-8b (openai-compatible connection "local")` with the agent's and chart codegen's prompt-cache markers and chart_codegen reasoning, then `AI model roles resolved` with every role on `qwen3-8b`.
- [ ] An agent turn answers, and its `ai.usage` line has `provider: "openai-compatible"`, `modelId: "qwen3-8b"`.
- [ ] Uploading the CSV reaches "Review interpretation" (JSON-mode structured output).
- [ ] No `ai.error` line in the session, and no request reached Anthropic: with an empty key, one would have logged `kind: "auth"`.

## §5 — A misconfigured key shows the fixed message

- [ ] Restore `.env`, set `ANTHROPIC_API_KEY=sk-ant-invalid` and restart — backend
- [ ] An agent turn shows **"The AI service isn't set up correctly. Contact your administrator."**, with no provider text.
- [ ] Its `ai.error` log line has `kind: "auth"`, `modelId: "claude-sonnet-4-6"` and `provider: "anthropic"` — backend

## §6 — Real cloud providers (optional) — manual

Walk each provider you hold an account for; the stub wire tests cover the rest. Each one: add the connection and one catalog entry for the agent role (`AI_MODEL_AGENT`), restart, run an agent turn, and read its `ai.usage` line.

- [ ] **Bedrock** (`{"id":"aws","type":"bedrock","region":"us-east-1"}`, model e.g. `us.anthropic.claude-sonnet-4-6`, with AWS credentials in the shell or named via `accessKeyIdEnv`/`secretAccessKeyEnv`): the turn answers; boot warns `agent 1h cache TTL (sent at Bedrock's default)`; the second turn's `ai.usage` shows cache-read tokens.
- [ ] **Vertex** (`{"id":"gcp","type":"vertex","project":"<project>","location":"us-east5"}`, model `claude-sonnet-4-6`, ADC via `gcloud auth application-default login`): the turn answers; `provider: "vertex"`.
- [ ] **Azure OpenAI** (`{"id":"az","type":"azure","resourceName":"<resource>","apiKeyEnv":"AZURE_API_KEY"}`, model = your deployment name): the turn answers; `provider: "azure"`.
- [ ] **OpenAI** (`{"id":"oai","type":"openai","apiKeyEnv":"OPENAI_API_KEY"}`, a dated model, e.g. `gpt-4.1-2025-04-14`): the turn answers; `provider: "openai"`.

## §7 — Helm — backend

- [ ] `helm lint deploy/helm/portalai -f <values with image.api/web set and the README's "AI providers" example>` passes.
- [ ] `helm template` of the same renders `AI_CONNECTIONS` and `AI_MODEL_CATALOG` as JSON strings and six `AI_MODEL_<ROLE>` keys in the `<release>-portalai` ConfigMap, and nothing AI-related in the Secret.
- [ ] `helm template` with only the image values renders no `AI_*` key.
- [ ] `--set ai.roleDefaults.bogus=x` is refused by the schema (`additional properties 'bogus' not allowed`).

## Sign-off

- [ ] Every section above verified (§4 and §6 as far as servers and accounts allow; say which in the PR)
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids, `ai.usage` / `ai.error` log line):
