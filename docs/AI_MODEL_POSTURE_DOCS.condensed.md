# AI model posture docs — Condensed design (#1182)

**Issue:** [EnterpriseBT/portal-ai#1182](https://github.com/EnterpriseBT/portal-ai/issues/1182) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc). Epic #1175; branch `docs/1182-ai-model-posture-docs` off `epic/ai-model-control`, PR into the epic.

**Why.** Each epic child updated the docs its own change touched. This ticket reads the buyer-facing posture end to end and fixes what no single child owned: the security review (`docs/DEPLOYMENT_SECURITY_REVIEW.md`), the public subprocessor list (`packages/core/src/content/subprocessors.util.ts`, rendered by `apps/site`), and the Helm chart's README and values. Touches docs, core content, one site page and one API test.

## Current shape

| Piece | Location | State after #1176–#1181 |
|---|---|---|
| §1 model-call rows | `DEPLOYMENT_SECURITY_REVIEW.md` §1 | All six roles listed with control, data and providers, matching the call sites (`portal.service.ts:1491`, `visualize-d3.tool.ts:153`, `spreadsheet-parsing-llm.service.ts:89`, `classifier.ai.ts:137`, `jsonata-suggest.ai.ts:81`, `curated-view-filter-suggest.ai.ts:152`). The own-account row mentions the save-time test call but doesn't cite `ai-credential-test.service.ts` |
| §2 subprocessor table | same, §2 | Rows for Anthropic and "the operator's AI providers"; **no row for an organization's own provider account** |
| SaaS baseline §1/§2 | same, completed record | Own-account row present; §2 doesn't say the platform account stays Anthropic-only, so whether a subprocessor notice is owed isn't recorded |
| Platform AI config (SaaS) | `infra/cloudformation/backend.yml:765–800` | No `AI_CONNECTIONS` / `AI_MODEL_CATALOG`: built-in Anthropic catalog. `AI_BYO_POLICY` Anthropic only |
| Anthropic's public line | `subprocessors.util.ts` `SUBPROCESSORS[anthropic].purpose` | "behind portal answers": stale, it also serves charts, spreadsheet and API reading and filter suggestions |
| Own-account note | `ORG_PROVIDER_NOT_SUBPROCESSOR_NOTE` | Rendered on `/privacy/` only (`privacy.astro:60`), **not** under the `/security/#subprocessors` list (`security.astro:70–80`). Comment: PENDING LEGAL REVIEW |
| Helm AI example | `deploy/helm/portalai/README.md` → AI providers | One mixed example (in-cluster vLLM + Bedrock). **No in-cluster-only configuration** documented, so the acceptance criterion has nothing to boot |
| Helm install defaults bullet | same, "Organizations use each role's default" | Says every org on an install uses the defaults; with `ai.byoPolicy` on, an org on a plan with own accounts can move roles onto its own account |
| Helm Egress → LLM | same, `## Egress` | Covers the catalog's connections; silent on own-account egress (the provider's public host, no org-entered endpoint) |
| Boot validation | `resolveAiConfig(env)` (`apps/api/src/config/ai-catalog.config.ts:472`) | No test reads a README example |

## Decision — subprocessor notice

The hosted platform account stays on the built-in Anthropic catalog: `backend.yml` sets no `AI_CONNECTIONS` or `AI_MODEL_CATALOG`, and #1273 (other providers on the hosted service) is for organizations' own accounts only. **No new platform subprocessor, so no DPA or advance notice is owed by this epic.** The SaaS baseline records this, and says a hosted catalog entry on another provider's platform account would need both first.

## Decision — proving the in-cluster-only install

Options: (a) prose only; (b) a README example walked by hand; (c) a README example plus a test that feeds it to the boot validator. **Decision: (c).** A new "In-cluster only" example (one `openai-compatible` connection on a `*.svc.cluster.local` Service, all six roles, `ai.byoPolicy` off) and an API unit test that extracts that fenced block, renders it to env the way `_env.tpl` does, runs `resolveAiConfig`, and asserts no problems, all six roles resolved, and every connection is `openai-compatible` on a cluster-local host. The example can then never drift from what boots. "No third-party model call" follows: each role calls only its model's connection.

## Decision — the own-account note

Redraft the note as working legal text and show it on `/security/#subprocessors` beside `RESIDENCY_SUBPROCESSOR_NOTE`. Add a §2 row: "An organization's own provider: not our subprocessor, processed on the organization's instruction under its own agreement". The draft says what actually happens: our servers send the inputs, on the organization's instruction. The code comment marks it as a draft the owner updates after counsel's review. **Not a release blocker** (owner's call, 2026-12-12): the baseline lists counsel's review as an open item, not a gate.

## Plan — one slice

**Files**
- `docs/DEPLOYMENT_SECURITY_REVIEW.md`:
  - §1 own-account row: cite `ai-credential-test.service.ts`.
  - §1 note: point at the README's in-cluster-only example.
  - §2: a row for an organization's own provider.
  - SaaS baseline §1/§2: platform account Anthropic only, no notice owed, legal review open.
- `packages/core/src/content/subprocessors.util.ts`: Anthropic's `purpose` names every AI feature, not just portal answers.
- `apps/site/src/pages/security.astro`: render `ORG_PROVIDER_NOT_SUBPROCESSOR_NOTE` under the list.
- `deploy/helm/portalai/README.md`:
  - an "In-cluster only" example;
  - the install-defaults bullet amended for own accounts;
  - the Egress LLM bullet gets own-account egress.
- `deploy/helm/portalai/values.yaml`: the `ai:` comment points at the in-cluster-only example.
- `release-notes/unreleased/1182-ai-model-posture-docs.md`: `kind: none`.

**Tests**
- New: `apps/api/src/__tests__/helm-readme-ai-example.test.ts` (README in-cluster-only block → `resolveAiConfig`).
- `npm run test:unit -- --testPathPattern='helm-readme-ai-example|subprocessor-egress-parity'` (api).
- `subprocessor-browser-egress` (web).
- core's subprocessor/content tests.
- `npm run lint:helm` if the values comment moves; site `build`; `lint:release-notes`.

## Smoke (manual, against your dev stack)

1. `npm run --workspace @portalai/site dev`, open `/security/#subprocessors`. Anthropic's line names the AI features. The own-account note shows under the list, beside the residency note.
2. Open `/privacy/`. The subprocessor list shows the same Anthropic line, the redrafted own-account note follows the webhook note, and the page is dated December 12, 2026.
3. Copy the README's in-cluster-only `ai:` block into the env it renders (`AI_CONNECTIONS`, `AI_MODEL_CATALOG`, `AI_MODEL_<ROLE>`) in `apps/api/.env`, and restart the API. The boot log ("AI model roles resolved") puts all six roles on the in-cluster model, with no `AI_MODEL_CONFIG_INVALID`. Its connections are the `openai-compatible` one plus the built-in `anthropic` one, which no role uses. One warning names what the server can't take (prompt-cache markers, chart codegen's reasoning). Revert `.env` and restart.
4. Read `DEPLOYMENT_SECURITY_REVIEW.md` §1–2 and the SaaS baseline against `backend.yml`. Every model call appears with role, providers, data and switch. The baseline says the platform account is Anthropic only, no notice is owed, and the own-account note is a draft awaiting counsel.
5. Read the Helm README's AI providers and Egress sections. The in-cluster example, the own-account egress and the install-defaults bullet agree with `values.yaml`.

## Out of scope

- Counsel's review of the own-account note (the owner updates the draft wording afterwards; not a release gate).
- Marketing copy about model choice (#1183).
- Live verification on temporary infrastructure, including network evidence of zero third-party model connections (#1223).
- Other providers as own accounts on the hosted service (#1273).
