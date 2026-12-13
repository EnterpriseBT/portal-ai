# SITE_AI_MODEL_CONTROL — Smoke Suite

Manual smoke test for [#1183](https://github.com/EnterpriseBT/portal-ai/issues/1183): the public site-config payload carries each plan's seats, agent turns, AI models and own-account providers. The pricing page and Settings → Billing render them through shared wording, with a "View plan details" dialog. Features and Security advertise model choice, and the prod site builds after Deploy Prod. **Branch under test:** `feat/1183-site-ai-model-control` (PR [#1300](https://github.com/EnterpriseBT/portal-ai/pull/1300)).

Steps tagged `— manual` need a human. Steps tagged `— backend` are API, CLI or CI checks outside a browser. Every other step is `/smoke-walk`-eligible.

Two acceptance criteria changed during review, and the steps below test the shipped behaviour:
- the spec's "Show models for every AI feature" disclosure became a **View plan details** dialog, at the user's request;
- the prod site builds **the tag prod's API runs**, not the latest release (code-review finding).

## Preflight

### Environment

- [ ] `git checkout feat/1183-site-ai-model-control && git pull --ff-only`
- [ ] `npm install`. There is no migration.
- [ ] `npm run build -w @portalai/core`. The API and web read core's new helpers, and the API dev server doesn't pick up a core rebuild, so restart it.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).
- [ ] Build and preview the site against the local API:
  `SITE_CONFIG_URL=http://localhost:3001/api/public/site-config npm run build -w @portalai/site && npm run preview -w @portalai/site -- --port 3002`.
  The build ends with `verify-pages — 12 pages OK`.

### Fixtures

- [ ] The local DB is seeded with the catalog tiers (`npm run dev` seeds). The e2e fixture org is signed in for the Billing steps (`npm run --workspace @portalai/e2e e2e:auth`).

### Reset between runs

- [ ] No reset needed: every step is read-only. The one exception is §6's broken-payload build, which uses a temporary file and changes no DB data.

## §1 — The public payload

- [ ] `curl -s localhost:3001/api/public/site-config | jq '.tiers[] | {slug, seats, agentTurns, ownProviderAccounts, roles: (.models | keys)}'` — backend
- [ ] Expected: every public tier has:
  - `seats` (a number, or `null` for unlimited);
  - `agentTurns` with its daily and per-turn caps;
  - `ownProviderAccounts` (an array, empty unless the plan and the install both allow your own provider account);
  - a `models` entry for every AI feature. — backend
- [ ] `curl -s localhost:3001/api/public/site-config | jq '[.. | objects | keys[]] | unique'` contains no `retiresOn`, `byoPolicy`, `credentials` or endpoint field. Each model holds only `modelId`, `displayName` and `provider`. — backend
- [ ] For the Standard plan, the payload's seats, turns and portal-agent models match what Settings → Billing shows on the Standard card (§4). — backend

## §2 — Pricing cards (`http://localhost:3002/pricing/`)

- [ ] Each self-serve card shows four rows:
  - seats ("Up to N seats" or "Unlimited seats");
  - agent turns, matching `formatAgentTurns` (e.g. "N agent turns a day");
  - the portal agent's model(s);
  - the own-provider-account row, or its absence.
- [ ] Every value matches §1's payload for that slug. No plan fact on the page is hand-written: change nothing, but compare with `site-config.fixture.json` to confirm the values come from the live API, not the fixture.
- [ ] Where a plan allows your own provider account, each provider name has its logo beside it (the Anthropic "A\" mark for Anthropic). Each logo is sized like the text and doesn't stretch. — manual (visual)
- [ ] The Enterprise / contact card shows the generic models line ("every model we offer…") and a link to `/features/#self-hosted`. Following it lands on the Features page's self-hosted section.
- [ ] The cards no longer show a plain "Toolpacks:" text list or a "Show models" expander.

## §3 — Pricing "View plan details" dialog

- [ ] On the Standard card, select **View plan details**. A dialog opens with the heading "Standard plan details".
- [ ] The dialog shows:
  - **Toolpacks** as chips, each with an icon and the pack's name (Data Query, Web Search, …), or "Core workspace only" for a plan without any;
  - **AI models**: every AI feature with its model(s), the default marked;
  - the plan's own-account providers with their logos.
- [ ] Press Escape. The dialog closes and focus returns to that card's **View plan details** button. Open it again and select the close (×) button: it closes the same way.
- [ ] On the Enterprise card's dialog, AI models show the generic contact line instead of a model list.
- [ ] Toggle the site theme to dark and reopen a dialog. The chips, icons, logos and backdrop are all legible, and no logo disappears against the dark background. — manual (visual)
- [ ] View the page source (`curl -s localhost:3002/pricing/ | grep -c '<script'`). The site still ships no script beyond the theme toggle: the dialog opens as a modal through `command="show-modal"`.

## §4 — Settings → Billing (`http://localhost:3000/settings?tab=billing`)

- [ ] Each plan card shows the same strings as before for seats and agent turns ("Up to N seats", "N agent turns a day"), and each matches the pricing card for the same plan.
- [ ] Each card has a **View plan details** link-button and no "Show toolpacks and AI models" expander.
- [ ] Select **View plan details** on the Standard card. A dialog titled "Standard plan details" shows:
  - Toolpacks as icon chips;
  - AI providers with their logos (Anthropic);
  - AI models per feature (Portal agent, Chart builder, Spreadsheet reader, API field matcher, API transform suggester, View filter suggester), each with "(default)" on its default model.
- [ ] Press Escape. The dialog closes and focus returns to the button.
- [ ] Open a plan with no toolpacks, if one is listed. Its Toolpacks section reads "None" and it shows no providers list.

## §5 — Features, Security and FAQ copy

- [ ] `http://localhost:3002/features/` shows the AI-models pillar: choosing each AI feature's model in Settings → Organization → AI models, and your own provider account on plans that include it.
- [ ] The self-hosted section (`/features/#self-hosted`) carries the in-cluster AI point.
- [ ] `http://localhost:3002/security/` lists the own-provider-account control.
- [ ] The plan-models FAQ answer (site FAQ, and in the app under Help → FAQ) names no model. It points to the Pricing page and to Settings → Billing's "View plan details".

## §6 — Build guard and rebuild after deploy

- [ ] Remove one tier's `agentTurns` from a copy of the payload, serve it, and build against it:
  `curl -s localhost:3001/api/public/site-config | jq 'del(.tiers[0].agentTurns)' > /tmp/broken.json && (cd /tmp && npx --yes http-server -p 3009 -s &) && SITE_CONFIG_URL=http://localhost:3009/broken.json npm run build -w @portalai/site`.
  The build fails, naming the missing field. Stop the server afterwards. — backend
- [ ] The CLI warns when it can't request a rebuild. With `GITHUB_TOKEN` unset (`env -u GITHUB_TOKEN`), make a change that requests one. Either:
  - re-apply a `siteConfig` key with its current value: `npx portalops vars get <key> --env app-dev`, then `npx portalops vars set <key> <same value> --env app-dev --yes`, after `npm run build -w @portalai/devops-cli`;
  - or wait for the next `tier apply` that changes a row.

  Stderr shows `warning: site rebuild not requested (GITHUB_TOKEN unset)`, followed by the manual `gh workflow run "Deploy Site (prod)"` command, and the command exits 0. — manual (writes to app-dev config)
- [ ] After merge and the next release:
  - once **Deploy Prod** succeeds, **Deploy Site (prod)** starts on its own, waits for the `prod` reviewers, and its "Resolve the ref to build" step logs the tag Deploy Prod deployed;
  - a failed or cancelled Deploy Prod starts no site build (its `resolve` job is skipped). — manual (post-release)
- [ ] `gh run list --workflow deploy-prod.yml --status success --limit 30 --json headBranch,updatedAt --jq 'sort_by(.updatedAt) | last | .headBranch'` prints the version prod runs (today `v1.7.0`). This is the value both resolve steps build. — backend

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (plan slug, payload excerpt, run id):
