# Org- and operator-controlled AI models — Discovery

**Issue:** [EnterpriseBT/portal-ai#1170](https://github.com/EnterpriseBT/portal-ai/issues/1170) · epic [#1175](https://github.com/EnterpriseBT/portal-ai/issues/1175)

**Why this exists.** A prospective enterprise customer won't send its data to AI vendors, even from a Helm install in its own cluster. Today every model call goes to Anthropic on model ids fixed in code, and the only control is the install-wide `ANTHROPIC_BASE_URL`. Stations, views and RBAC already decide what a model *sees*; nothing lets the install, the tier or the org decide *which model, run by whom*, receives it.

This is the decision record the epic's ten implementation children build on. Several shapes were settled while the epic was filed (six roles, an explicit account per selection, fail-closed own credentials, generous caps); they are recorded here as decided. The open ones get a lean.

## The current shape

### Model call sites (all six; `packages/spreadsheet-parsing` builds prompts only, `prompt.ts:49`)

| Role | Call | Model today | Sends to the model |
|---|---|---|---|
| `agent` | `streamText`, `portal.service.ts:1181` | `claude-sonnet-4-6`, `ai.service.ts:45` | System prompt (station, caller identity, schemas of the caller's granted views, packs, `system.prompt.ts:1106`, `portal.service.ts:1642`); tool results capped at 100 KB (`model-output.util.ts:24`); SQL results as a 10-row `samplePeek` (`portal-sql-handle.service.ts:51`). No credentials (`portal.service.ts:1592`) |
| `chart_codegen` | `generateText`, `ai.service.ts:112` | `claude-opus-4-8`, `:50`; `providerOptions.anthropic` thinking + effort `:116` | Instruction, column schema and **up to 10 real rows** (`visualize-d3.prompt.ts:107`) |
| `spreadsheet_interpret` | `generateObject` ×2, `spreadsheet-parsing-llm.service.ts:113,170` | `INTERPRET_*_MODEL` env, Haiku 4.5 (`environment.ts:91`) | Candidate headers with up to 8 sample values each, the org's column catalog; up to 30 axis labels (`prompt.ts:20-28,87`) |
| `api_field_classifier` | `generateObject`, `classifier.haiku.ts:149` | Haiku 4.5, `:67` | Field names, heuristic type, 5 samples × 80 chars, the catalog (`classifier.prompt.ts:25`) |
| `api_transform_suggester` | `generateObject`, `jsonata-suggest.haiku.ts:121` | Haiku 4.5, `:71` | A sample API response, arrays cut to 5 (`jsonata-suggest.prompt.ts:25,92`); keys and strings uncapped |
| `view_filter_suggester` | `generateObject`, `curated-view-filter-suggest.haiku.ts:162` | Haiku 4.5, `:125` | The user's prompt, column keys/types, JSON key names, current SQL; **no row values** |

Gaps the epic inherits:
- **The agent logs no token usage.** Only codegen (`ai.service.ts:126`) and the four Haiku callers do, so the turn cost in `docs/TIER_PRICING_MODEL.md` is still modelled, not measured.
- **The pricing model assumes prompt caching** (about 12K cached input per turn, `TIER_PRICING_MODEL.md:78`), but no call sets `cacheControl`.
- **No call has a timeout.** The agent sets `maxRetries: 3`; the Haiku callers use the SDK's default retries.

### Portal history (what survives a model change)

`portal_messages.blocks` is untyped jsonb (`portal-messages.table.ts:27`). A turn persists text, `tool-call` `{toolCallId, toolName, input}` and row-free tool results (`portal.service.ts:370,406`). Reasoning parts and provider metadata are never stored (`:1200-1229`). `reconstructModelMessages` (`:1453`) replays text and tool-call/result pairs, replaying the last two turns' results in full and summarizing older ones (`RECENT_TURNS_FULL_RESULTS = 2`, `:1391`). The replay is provider-neutral AI SDK parts, except for two things: the stored ids are Anthropic's (`toolu_…`), and the replay pairs each batch of tool calls with its results immediately after, following Anthropic's rule (`:1487`).

### Tiers, permissions, audit, secrets, egress, deletion

| Piece | Location | Note |
|---|---|---|
| Tier entitlements | `tier-catalog.ts:39-67`, `tier.model.ts:70` | Booleans and a pack list; caps 9/13/26/unlimited per day |
| Tier resolution | `tier.service.ts:83` | 60 s in-process cache; `EntitlementService` fails closed (`entitlement.service.ts:81`) |
| `tier apply` | `devops-cli/src/commands/tier.ts:315` | Converges only `CONVERGED_POLICY_FIELDS` (`:62`); #701 drifted by missing one. The CLI mirrors the table (`devops-cli/src/tables.ts:33`) |
| Default grants | `seed.service.ts:733-748` | owner `* *`; admin `* *` minus billing manage and org delete; member own data only |
| Capabilities to web | `permission.model.ts:160`, `Settings.view.tsx:152` | `can()` and `decideActionGate` (hide / disable / upsell) |
| Audit | `audit-log.model.ts:23`, `audit.service.ts:45` | Closed action enum, no DB constraint on action; writes fail open |
| Secrets | `crypto.util.ts:11-79` | AES-256-GCM, one key, `v: 1` stored but ignored on decrypt, no AAD |
| Secret display | `toolpacks.router.ts:79` | Presence only (`{has}`), never the value |
| Outbound guard | `guarded-fetch.util.ts:153,314,83` | Connect-time IP check (no DNS-rebinding window), ports 80/443 only, redirects refused or bounded |
| Egress parity | `subprocessor-egress-parity.test.ts:54` | Every env var classified; `ANTHROPIC_*` and `INTERPRET_*` map to `anthropic` |
| Deploy mode | `config/deploy-mode.ts:51` | `saas` / `residency`; nothing AI-related reads it yet |
| Org delete | `organization-delete.service.ts:145-302` | Explicit `tx.delete` per table; the org row is tombstoned, so FK cascades never fire. #802's guard test forces every `organization_id` table into PURGED or RETAINED (`organization-delete.service.integration.test.ts:182`) |

## The design space

Decisions already made while filing the epic, not reopened here:
- **Six roles**, one per AI feature.
- **Each selection is a model plus an explicit account**, platform or an org credential.
- **Adding a key moves no role by itself.**
- **Own credentials fail closed.** A retired model falls back to the default only on the same credential.
- **Only non-default selections are stored.** Fallback is computed at resolve time (`selected` / `effective`).
- **Model changes go in the Activity log.**
- **Caps are sized for the most expensive agent model a tier allows** and stay generous on every tier.
- **The role default is always allowed on every tier.**
- **Placement:** an "AI models" section of Settings → Organization.
- **Catalog entries pin exact versions** and can carry a deprecation date.

### Decision 1 — Provider verdicts

| Target | Verdict | Gaps against the agent loop | Sources |
|---|---|---|---|
| Anthropic direct, org's own key | **Supported** | None; today's path | [retention](https://privacy.claude.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data), [ZDR](https://privacy.claude.com/en/articles/8956058-i-have-a-zero-data-retention-agreement-with-anthropic-what-products-does-it-apply-to) |
| Amazon Bedrock | **Supported** | Calls need an inference-profile prefix (`us.anthropic.…`); models ≤ 4.6 need an older API version pinned; adaptive thinking/effort pass-through via the AI SDK is unverified | [AI SDK](https://ai-sdk.dev/providers/ai-sdk-providers/amazon-bedrock), [Bedrock ids](https://platform.claude.com/docs/en/build-with-claude/claude-on-amazon-bedrock-legacy), [retention](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| OpenAI direct | **Supported** | Strict JSON schema: optional fields must be `.nullable()`; prompts tuned for Claude | [AI SDK](https://ai-sdk.dev/providers/ai-sdk-providers/openai), [data](https://developers.openai.com/api/docs/guides/your-data) |
| In-cluster, OpenAI-compatible (vLLM) | **Supported with caveats** | Tool calling depends on the model family's parser; small models emit malformed calls; operator declares capabilities; quality verdict comes from #1223's live run | [vLLM tools](https://docs.vllm.ai/en/latest/features/tool_calling.html), [structured outputs](https://docs.vllm.ai/en/latest/features/structured_outputs.html) |
| Azure OpenAI | **Supported with caveats** | Stub-tested only (no subscription); Responses API by default; Modified Abuse Monitoring unavailable for models released from Nov 2026 | [AI SDK](https://ai-sdk.dev/providers/ai-sdk-providers/azure), [data](https://learn.microsoft.com/en-us/azure/ai-foundry/responsible-ai/openai/data-privacy) |
| Google Vertex (Gemini, Claude) | **Supported with caveats** | Stub-tested only; Gemini rejects `z.union`/`z.record` in schemas; newer Claude needs the global endpoint | [AI SDK](https://ai-sdk.dev/providers/ai-sdk-providers/google-vertex), [data](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/data-governance) |
| Ollama | **Evaluation only** | `tool_choice` unsupported | [Ollama](https://docs.ollama.com/api/openai-compatibility) |
| LiteLLM | **Not a target** | Not needed: the AI SDK speaks OpenAI-compatible directly | — |

**Lean: as tabled.** Every target has an AI SDK package that accepts a custom `fetch`, so #1176 is configuration over one seam. For #1223's in-cluster candidates, use **gpt-oss-120b** (one 80 GB GPU) and **Qwen3.6-27B FP8** (one 48 GB L40S, about $1.86/hr on g6e.xlarge, [vantage](https://instances.vantage.sh/aws/ec2/g6e.xlarge)), not Llama 3.3 70B, which has no parallel tool calls on vLLM.

### Decision 2 — Role fallback and mixed setups

A. Each role falls back only to its own default. B. A role may fall back to another role's model (setup roles to `agent`).

**Lean: A.** Roles are independent by design. Mixed setups (a small in-cluster model for the setup roles, `agent` on Bedrock) and one model for everything are both just catalog assignments.

### Decision 3 — Capability floor and how it's checked

| Role | Required | Checked by |
|---|---|---|
| `agent` | Tool calling with streaming; accepts a system prompt that changes per step (`narrationStepPrep`, `portal.service.ts:276`); context ≥ 64K tokens | Declared capability at boot; one tiny tool-call round-trip in the save-time test |
| `chart_codegen` | Text generation, ≥ 16K context; reasoning optional | Declared; one short generation |
| Setup roles | Structured output. Native JSON schema where offered, else JSON mode plus zod validation (`supportsStructuredOutputs` per entry) | Declared; one tiny `generateObject` |

**Lean: declare, check at boot, and verify at save.** Operators declare capabilities in the catalog because the platform can't probe an arbitrary model cheaply at boot. The save-time test (#1181) makes a call of at most about 50 output tokens per role it will serve, so it costs fractions of a cent.

### Decision 4 — Layer precedence and permissions

Precedence: **install catalog → (platform account: tier `allowedModels` ∪ role default) or (org account: bring-your-own policy ∧ tier `byoModelCredentials` ∧ reach rule) → the org's saved selection**. A selection that stops passing falls back as decided.

| Option | Shape |
|---|---|
| A | New `org` verbs (`org.write` already exists) |
| B | New resource types `ai_model` (verb `write`) and `ai_credential` (verb `manage`) |

**Decided: B.** Two resource types keep "pick a model" and "hold the company's key" separately grantable, which is what a custom-RBAC buyer asks for. Neither needs a migration (`permission.model.ts:43`) or a backfill: admin and owner already hold `* *` (`seed.service.ts:739`), and member gets neither. Both are added to `CALLER_CAPABILITY_ACTIONS`. Members see the section read-only (the transparency goal); the credentials subsection is hidden without `ai_credential.manage`.

### Decision 5 — Reach of org credentials

A. Any model id the org types, if it passes the floor. B. Catalog entries only, the tier's list applied. C. Catalog entries only, with entries flagged `byoOnly` (offered only under org credentials), and no tier list on org-account selections.

**Decided: C** (confirmed by the user). We curate and test what we list, which keeps labels and capability claims true. `byoOnly` lets SaaS offer models we don't pay for (for example Opus to a Plus org on its own key) without widening platform spend. The tier list governs our cost, so it doesn't apply when the org pays; only `byoModelCredentials` gates. A (free-text ids) stays out: unpriced, untested, unlabelled.

### Decision 6 — Org-entered endpoints on SaaS

A. Refuse on SaaS; endpoints are operator-declared catalog entries only. B. Allow, through `guardedFetch` (public addresses, 80/443, redirects refused).

**Decided: A.** `guardedFetch` would refuse exactly what an org-run model usually is: private, on port 8000 or 11434 (`guarded-fetch.util.ts:83,314`). B therefore serves only publicly exposed model servers, for a new server-side request forgery surface. Residency operators declare endpoints in the catalog, and those bypass the guard by design. Revisit on real demand.

### Decision 7 — The AI models section

- **Grouping:** *Portal* (Portal agent, Chart builder) and *Connector & view setup* (the four setup roles). Each row shows its name, where it appears, what it sends (from the call-site table), model, account, and default marker.
- **Credentials:** a *Provider accounts* subsection in the same section, gated separately.
- **What carries over after a change:** history carries over within a provider. Across providers, turns stay visible and the new model sees their text and summarized tool results; risk sits in the `toolu_` ids and the call/result pairing, which #1223 window 1 verifies.
  - The warning shows only when `agent` changes provider or account.
  - Its wording: "Earlier turns stay; the new model may not pick up every detail from them."
- **Fallback:** a notice in the section, and the role's label reads "default (your plan changed)".

**Lean: as listed.** #1178's review confirms the grouping and the wording.

**Decided (#1178, design approved 2026-12-10):** the grouping and wording above stand, with these settled in Storybook:
- **Picks are explicit.** Each picker lists every offered model once, the current default marked "(default)", then the plan's excluded models disabled with the upgrade link. Picking any model stores it, the default included, and it stays when the operator changes the default. Only **Use default** (`null`) follows the default, and a following role says so. This reverses #1179's "a pick equal to the default stores nothing", which left a pick that later became the default indistinguishable from following it; the API change landed on #1178's branch.
- **Saving** is one Save/Discard for the section, through a confirmation that lists each change as "role: old → new". The lost-context line shows only when `agent` changes provider or account, judged against what it runs on now (not a retired saved model). After a save, focus moves to the first changed picker.
- **Fallback:** the section notice names each role and its reason ("your plan changed", "model retired", "model unavailable"), and the row reads "Runs on <model>, default (<reason>) · <account>". A saved model no longer offered still shows in its picker, disabled.
- **Read-only:** pickers show their value but don't open, described by the permission needed; no Save, Use default or upgrade link.
- **Provider accounts:** each account shows its provider's logo, name, masked key and the features on it. A rejected key reads "AI is paused for …" (fail closed, not a fallback). Adding an account tests the key before saving; Replace keeps the provider and name. After a save, "Use this key for" lists that provider's features, ticked. Provider logos are bundled (no third-party request); OpenAI, AWS and Microsoft show a neutral icon until their official brand files are added.
- **For #1180's GET:** each role's excluded models, each model's provider, what the role sends, and a retired saved model's display name. **For #1181:** widen `account` beyond `"platform"` and move the key form's schema into a core request contract.

### Decision 8 — Billing

Decided: caps are sized for the costliest allowed agent model, with no weighting.

Open:
- **Which tiers get `byoModelCredentials`.** **Decided: `plus`, `pro` and `enterprise`**, not free `standard`. Own keys are a low-cost reason to move from free to paid, and free orgs keep generous caps on the platform's account. The flag lives on the tier, so this is revisited with `tier apply` once client data supports a change.
- **What a bring-your-own org gets:** `agent` caps are lifted (the per-minute rate stays) while `agent` is on its own account, and `visualize_d3` drops from 80 units to the expensive-tool baseline while `chart_codegen` is.
- **Residency:** a customer-run model removes our LLM cost from the deal floor.
- **The pricing re-run needs:**
  - agent usage logging (#1172);
  - each catalog model's rates in §1;
  - a decision on prompt caching.

  **Decided: #1176 turns on caching for providers that support it,** so the model's caching assumption becomes true rather than the model being re-based without it.

### Decision 9 — Secrets

**Decided:**
- Reuse AES-256-GCM.
- Add AAD binding each ciphertext to `organization_id` and credential id, so a row copied to another org fails to decrypt.
- Make decrypt honour `v` with a key ring, so `ENCRYPTION_KEY` can rotate.
- Return presence and a masked suffix only, following the toolpack pattern (`toolpacks.router.ts:79`).
- Customers rotate their provider keys with Replace.

The AAD and key-ring changes are small and also benefit connector and toolpack secrets.

### Decision 10 — Subprocessor status of an org-connected provider

A. Not our subprocessor: the org directs the processing under its own contract. A note like `WEBHOOK_NOT_SUBPROCESSOR_NOTE` (`subprocessors.util.ts:130`). B. Listed as a conditional subprocessor.

**Lean: A, pending legal review.** Unlike a webhook, our servers send the data, which is the part counsel must confirm. Separately, any provider on the *platform* account other than Anthropic is a new subprocessor, which needs a DPA and advance notice (#1182).

### Competitor comparison (verified 2026-12-06; unverified claims dropped)

| Platform | AI on a self-hosted edition | Bring your own model | Model choice | Billing |
|---|---|---|---|---|
| Tableau | Yes: Server 2025.3+ with own OpenAI/Azure/gateway ([server](https://docs.salesforce.com/tableau/current/en-us/server/sites_gai_server.md)) | Server only | Per task (small, reasoning, embedding) | Cloud unmetered on Cloud+/Tableau+; Server tokens paid to the provider ([usage](https://docs.salesforce.com/tableau/current/en-us/tableau/tableau_gai_usage.md)) |
| Power BI Copilot | Not documented for Report Server ([compare](https://learn.microsoft.com/en-us/power-bi/report-server/compare-report-server-service)) | No | Provider toggle only | Fabric CUs per token ([consumption](https://learn.microsoft.com/en-us/fabric/fundamentals/copilot-fabric-consumption)) |
| Snowflake Cortex | N/A (cloud) | Not documented | Per call, role grants per model ([access](https://docs.snowflake.com/en/user-guide/snowflake-cortex/governance-and-availability/model-access-control)) | AI Credits per M tokens by model ([pricing](https://docs.snowflake.com/en/user-guide/snowflake-cortex/pricing)) |
| Databricks | N/A (cloud) | Yes, external models incl. OpenAI-compatible ([external](https://docs.databricks.com/aws/en/machine-learning/foundation-models/external-models/)) | Per endpoint | DBUs per M tokens |
| Sigma | Not verified | Required ([models](https://help.sigmacomputing.com/docs/supported-ai-models)) | Fixed by Sigma | Customer pays provider |
| ThoughtSpot | Customer Hosted, Spotter on GCP only ([blog](https://www.thoughtspot.com/blog/customer-hosted-agentic-analytics-in-your-own-cloud)) | Yes, via support, public endpoint only ([BYOLLM](https://docs.thoughtspot.com/cloud/latest/spotter-byollmk)) | Fixed mapping | Tokens unmetered on usage plans ([pricing](https://www.thoughtspot.com/pricing)) |
| Looker | No ([admin](https://docs.cloud.google.com/looker/docs/looker-core-admin-gemini)) | No | Gemini only | Over-allocation billed from Feb 2027 |
| Hex | No: managed only ([enterprise](https://hex.tech/enterprise/)) | Enterprise only, workspace-wide | Per-user picker within admin list | Credits; none consumed on own key ([credits](https://learn.hex.tech/docs/administration/credits)) |

**Positioning (decided):**
- **Drop the claim that incumbents' on-prem editions lack AI.** Tableau Server has it.
- **The defensible differentiators:**
  - (i) a model running **inside the customer's own cluster**, with network-level proof of zero third-party egress (no vendor documents this; Tableau's gateway is closest);
  - (ii) per-feature model choice with an **explicit account per feature and a label on every output**;
  - (iii) own credentials from Plus, not only enterprise (Hex limits them to Enterprise);
  - (iv) station, view and RBAC scoping of what each model sees.

## Tradeoff comparison

| | D1 verdicts | D4 two resources | D5 catalog + `byoOnly` | D6 no org endpoints | D8 BYO on Plus+ | D9 AAD + key ring |
|---|---|---|---|---|---|---|
| Spreads to | #1176, #1223 | #1179, #1181 | #1176, #1179, #1181 | #1181 | #1177, #1181, #1183 | #1181 |
| New risk | Prompt tuning per model | None | Catalog upkeep | Lost demand (small) | None to margin (they pay); revisit with client data | Crypto change touches existing secrets |

## Recommendation

1. **Providers:**
   - Supported: Anthropic (own key), Bedrock and OpenAI.
   - Supported with caveats: in-cluster OpenAI-compatible, Azure OpenAI and Vertex. Azure and Vertex are stub-tested only.
   - Ollama is for evaluation only. LiteLLM is not a target.
2. **Fallback:** each role falls back only to its own default.
3. **Capability floor:** per Decision 3; declared in the catalog, checked at boot, verified by a save-time test call.
4. **Permissions:** two resource types, `ai_model.write` and `ai_credential.manage`. No migration or backfill needed. Members see the section read-only.
5. **Reach:** org credentials reach catalog entries only, including `byoOnly` entries; tier lists don't apply to org-account selections.
6. **Endpoints:** org-entered endpoints are refused on SaaS; operator-declared endpoints bypass `guardedFetch`.
7. **The AI models section:** groups *Portal* and *Connector & view setup*, with *Provider accounts* gated separately. The lost-context warning shows only on an `agent` provider or account change.
8. **Billing:**
   - `byoModelCredentials` on `plus`, `pro` and `enterprise`.
   - Per role, `agent` caps lift and `visualize_d3` drops to the baseline while that role runs on the org's own account.
   - #1176 enables prompt caching where supported.
9. **Secrets:** add AAD (org and credential id) and a key ring that honours `v`; return presence and a masked suffix only.
10. **Subprocessors:** an org-connected provider is not our subprocessor, pending legal review. Any new platform-account provider triggers DPA notice.
11. **Children changes:**
    - **#1172:** agent usage logging and timeouts.
    - **#1176:** inference-profile prefixes, caching, Bedrock/Vertex effort pass-through or drop, and the in-cluster candidates above.
    - **#1177:** add `allowedModels` and `byoModelCredentials` to `CONVERGED_POLICY_FIELDS` and the CLI table mirror (#701's lesson).
    - **#1179:** no backfill; an explicit delete in `OrganizationDeleteService` plus #802's guard.
    - **#1181:** AAD and key ring; operator endpoints exempt from the guard.
    - **#1183:** the corrected positioning.

## Open questions

1. Is a 64K-token context the right `agent` floor, given a 100 KB tool-result cap and a growing history? **Lean:** yes for now; #1223 measures real turn sizes once #1172 logs them.
2. Should the save-time test re-run when an operator changes a catalog entry an org-account selection uses? **Lean:** no; the boot check covers operator changes, and the first failing call fails closed with its cause.
3. Do OpenAI and vLLM accept replayed `toolu_` ids? **Lean:** expected yes, since ids are opaque strings. #1223 window 1 checks it. If not, remap ids on replay rather than store new ones.
4. Prompts are tuned for Claude: do non-Claude models need per-provider prompt variants? **Lean:** no variants in this epic; record quality per model from #1223 and let labels make the difference visible.

## Enterprise-scale considerations

- **Concurrency & correctness.** The tier cache is 60 s (`tier.service.ts:22`), so an entitlement change takes up to a minute to apply. **Lean:** acceptable, same as toolpacks. Selection reads go through a short cache keyed by org, invalidated on save.
- **Accuracy & auditability.**
  - Audit writes fail open (`audit.service.ts:45`). **Lean:** keep that for model changes, consistent with other org settings.
  - Per-call usage logs carry role, model and account as the pricing record of truth. **Lean:** log lines now; a ledger only if billing ever meters tokens, which it won't.
- **Failure modes.**
  - Platform-account calls fall back to the default.
  - Org-account calls fail closed.
  - The turn ceiling stays fail-open on Redis loss (`agent-turn-ceiling.service.ts:30`).
  - **Lean:** add a timeout to every call (#1172) so a hung in-cluster model can't pin a request.
- **Scale & unbounded growth.** Provider clients are cached per credential id and version. **Lean:** a bounded LRU (for example 500 entries) so many-org installs can't grow it without limit.
- **Multi-tenancy.** Never cache a client by provider alone, and test cross-org isolation (#1181). Per-org rate limits stay on `agentTurnsPerMin`.
- **Contract stability.** `resolveModel({ role, organizationId })` from #1172 onward; tier, org and credential layers add no call-site changes.
- **Data lifecycle.**
  - Selections and credentials are PURGED on org delete; the audit trail is RETAINED (`organization-delete.service.ts:280`).
  - Usage logs follow log retention.
  - Deprecation dates follow providers' retirement calendars.

## What this doesn't decide

- **Prompt re-tuning for non-Claude models.** Measured first by #1223; a later ticket if quality demands it.
- **Token metering or credits for AI.** Ruled out: agent turns aren't an upsell lever.
- **Azure and Vertex live testing.** No subscriptions; revisit when a customer asks.
- **Per-user or per-session model choice, redaction, and fine-tuning.** Out of the epic's scope.

## Next step

This ticket's deliverable is this doc plus the confirmed changes to its sibling tickets. It has no spec or plan of its own.

Once this is confirmed:
1. Recommendation item 11 is applied to the children's issue bodies.
2. Each child runs its own cycle on its own branch, citing the decisions here: #1172 and #1178 now, then #1176 and #1177.
3. #1176's spec carries the catalog and Helm values schema. #1179's spec carries `resolveModel`'s precedence, the selection table and the permission vocabulary. #1181's spec carries the credential table, the save-time test and the crypto changes.
