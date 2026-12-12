# org-provider-credentials — Smoke Suite

Manual smoke test for [#1181](https://github.com/EnterpriseBT/portal-ai/issues/1181): organizations on Plus and above save their own AI provider account (an encrypted key, tested at save) and choose, feature by feature, whether each AI feature runs on it or on the platform's account. **Branch under test:** `feat/1181-org-provider-credentials` (PR [#1272](https://github.com/EnterpriseBT/portal-ai/pull/1272), into `epic/ai-model-control`).

Run **§Preflight** once. After it, each section stands on its own except where a step says it needs §2's saved account.

Step tags: untagged = agent-walkable (`/smoke-walk`); `— manual` = the human walks it (a real provider key, an env change and restart, visual judgment); `— backend` = checked in the API log, `db:studio` or a command, not the browser.

**Keys stay out of agent sessions.** Every step that types a real provider key is `— manual`: the human pastes it. The agent walks what follows.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, link this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1181-org-provider-credentials && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core` (new contracts, models and registries in core).
- [ ] `cd apps/api && npm run db:migrate && cd ../..`: migration `0152_organization-ai-credentials.sql` creates `organization_ai_credentials`, adds `organization_ai_models.credential_id` with its FK and the `organization_ai_models_org_account_credential_check` constraint. It applies cleanly. (`npm run dev` seeds but doesn't migrate.)
- [ ] In `apps/api/.env`: `ENCRYPTION_KEY` is set (it already is for connector credentials), and add `AI_BYO_POLICY={"enabled":true,"connectionTypes":["anthropic"]}` (the hosted service's value from `infra/cloudformation/backend.yml`). — manual
- [ ] `npm run dev` boots cleanly (API :3001, web :3000). The API log has no `AI model config is invalid` line. — backend
- [ ] Auth0 dev login lands on `/dashboard` as the org owner (the e2e fixture's owner, or `bbgrabbag@gmail.com`).

### Fixtures

- [ ] The org under test is on **Plus**: `npx portalai org set-tier <orgId> plus --env local --yes` (find the id with `npx portalai org list --env local --json`). Rebuild the CLI first if its `dist/` is stale (`npm run build --workspace=packages/admin-cli`).
- [ ] A **valid Anthropic API key** for an account you control and are willing to spend a few cents on (the local `ANTHROPIC_API_KEY` works). Call it **KEY_A**. — manual
- [ ] An **invalid key** of the right shape, e.g. `sk-ant-api03-not-a-real-key-000000000000`. Call it **KEY_BAD**.
- [ ] A station with the agent available and the **visualize** toolpack on (the Playground station works), with an entity that has a few numeric rows (the Sandbox demo data works).
- [ ] A second user in the org without `ai_credential.manage` (the e2e fixture's **member**).

### Reset between runs

- [ ] In Settings → Organization → AI models, move every feature back to the platform's account and remove every provider account. Or in `db:studio`: delete the org's `organization_ai_credentials` rows after soft-deleting the `organization_ai_models` rows with `account = 'org'`.
- [ ] `npx portalai org set-tier <orgId> <original tier> --env local --yes` once finished.

---

## §1 — Who sees Provider accounts

- [ ] As the owner on Plus, open `http://localhost:3000/settings?tab=organization#ai-models`. Under AI models there's a **Provider accounts** subsection with an empty state and an **Add provider account** action.
- [ ] Switch the org to **Standard** (`portalai org set-tier <orgId> standard --env local --yes`) and reload. Provider accounts shows the plan isn't eligible, with an upgrade action to Settings → Billing, and no add action. Switch back to **plus**.
- [ ] Sign in as the **member** and open the same page. The Provider accounts subsection isn't shown, and no feature row offers an account selector. Sign back in as the owner.
- [ ] As the member, in the browser console: `fetch("/api/organization/ai-credentials")` with the auth0 token (see `project_walk_api_probes_in_page`) answers **403** `PERMISSION_DENIED`, message naming "manage the organization's AI provider accounts", no role named.

## §2 — Save an account (key test, masking, nothing moves on its own)

- [ ] Click **Add provider account**. The dialog has a provider select, a name field and an API key field; the first field takes focus.
- [ ] Submit with every field empty: inline errors "Choose a provider" / the name's required error / "Enter the key", each field `aria-invalid="true"`, and no request leaves (Network tab).
- [ ] Choose **Anthropic**, name **"Acme Anthropic"**, paste **KEY_BAD**, Save. The dialog stays open with a `FormAlert` saying the provider didn't accept the key. The key isn't echoed anywhere on screen. `db:studio` → `organization_ai_credentials` has **no** row.
- [ ] Replace the key with **KEY_A** and Save. — manual
- [ ] The dialog closes, a toast says **"Provider account saved"**, and a **"Use this key for"** step opens listing the AI features. Close it **without choosing any** feature.
- [ ] The account card reads "Acme Anthropic", Anthropic, and a masked key (`…` plus the key's last four characters). No longer prefix of the key appears anywhere on the page or in the `GET /api/organization/ai-credentials` response (Network tab).
- [ ] Every feature row still says **Runs on** the platform's account: saving changed no feature. `db:studio` → `organization_ai_models` has no row with `account = 'org'`. — backend
- [ ] `db:studio` → `organization_ai_credentials`: the row's secret column is ciphertext (no `sk-ant` in it), `key_hint` is the masked tail, `status = 'active'`, `version = 1`. — backend
- [ ] `db:studio` → `audit_log`: an `ai_credential.create` entry with the id, name and provider, and no key. — backend
- [ ] Add a second account with the name **"Acme Anthropic"** again (any key). It's refused: the name is already used (409), no row added.

## §3 — Move features onto the account

Needs §2's saved account.

- [ ] On the **Portal agent** row, the account selector offers the platform's account and "Acme Anthropic". Pick **"Acme Anthropic"**. The model picker now lists only Anthropic models that account can run, with no "(default)" entry.
- [ ] Do the same for the **Chart builder** row. Save. The save dialog lists both changes, naming the account. Confirm.
- [ ] A toast says **"AI models saved"**. Both rows read **Runs on … · Acme Anthropic**. `db:studio` → `organization_ai_models`: two rows with `account = 'org'` and `credential_id` = the account's id. — backend
- [ ] Leave the other features on the platform. This is the mixed setup the next section checks.

## §4 — Each call runs on the account its feature names

Needs §3.

- [ ] In the station, prompt: **"How many rows does the <entity> entity have?"** The agent answers. Its model attribution label names **Acme Anthropic** as the account.
- [ ] The API log's `ai.usage` line for that turn has `account: "org"` and the credential's id; no line carries the key. — backend
- [ ] Prompt: **"Chart the <numeric column> by <category column> as a bar chart."** The chart renders, attributed to Acme Anthropic. Settings → Usage shows the visualize call charged **1 unit**, not 80.
- [ ] Run an AI feature still on the platform (the REST API connector's field classifier, or a file upload's interpret). Its `ai.usage` line has `account: "platform"`. — backend
- [ ] Usage on the org's Anthropic console (the provider's dashboard) shows the agent and chart calls. — manual

## §5 — Turn caps follow the account

Needs §3. Plus allows 13 agent turns a day and 5 a minute.

- [ ] With the **Portal agent** on Acme Anthropic, send more than 13 agent turns in the day (pace them at most 5 a minute). None is refused for the daily limit. — manual
- [ ] Send 6 turns inside one minute. The sixth is refused with the per-minute limit message. — manual
- [ ] Move the agent back to the platform's account. The next turn past 13 today is refused with the daily limit message. — manual

## §6 — A key that stops working

Needs §3.

- [ ] Replace the account's key: on its card choose **Replace key**. The dialog has no name field. Paste **KEY_BAD** and Save. It's refused (the provider didn't accept the key), and the stored row keeps `version = 1`. — backend
- [ ] Simulate a revoked key: in `db:studio`, set the row's `status = 'rejected'` and `rejection_reason = 'invalid_key'` (or revoke KEY_A in the Anthropic console and send one agent turn — manual). — backend
- [ ] Reload Settings. The account card says **"This key can't be used."** with the reason, and "AI is paused for …" naming the Portal agent and Chart builder. Each of those rows shows **"AI is paused for {feature}: Acme Anthropic can't be used. Replace its key, or move this feature to another account."** and **"Paused · Acme Anthropic"**.
- [ ] Prompt the agent. The turn fails with the paused message naming the provider. The API log shows no platform call for that turn: **nothing retried on the platform's account**. — backend
- [ ] The paused rows aren't counted in the fallback notice at the top of the section.
- [ ] Replace the key with **KEY_A**. — manual
- [ ] The toast says **"Key replaced"**, the row goes back to `status = 'active'`, `version = 2`, and the agent answers again.

## §7 — Removing an account

Needs §3.

- [ ] On the account card choose **Remove**. The confirm dialog names the features using it (Portal agent, Chart builder) and the API refuses: the account is in use (409). Nothing is deleted.
- [ ] Move both features back to the platform's account and save.
- [ ] Remove again and confirm. A toast says **"Provider account removed"**, the card is gone, and `db:studio` → `organization_ai_credentials` has no row for it (hard delete). `audit_log` has an `ai_credential.delete` entry. — backend

## §8 — Plan and policy boundaries

Re-save Acme Anthropic with KEY_A (manual) and put the **Portal agent** on it for this section.

- [ ] Downgrade to Standard (`set-tier … standard`). Reload Settings: the Portal agent row shows it's paused because the plan doesn't include own accounts, and Add provider account is gone. Prompt the agent: the turn fails closed with that notice; no platform call. — backend
- [ ] As the owner on Standard, `POST /api/organization/ai-credentials` (in-page fetch) is refused **403** with the plan message, while `GET` still lists and `DELETE` of an unused account still works.
- [ ] Upgrade back to **plus**. The agent runs on Acme Anthropic again with no other change.
- [ ] Set `AI_BYO_POLICY={"enabled":true,"connectionTypes":["openai"]}` and restart the API. It refuses to start: `AI_BYO_POLICY allows "openai", but no model in the catalog runs on an openai connection…`. — manual
- [ ] Set `AI_BYO_POLICY={"enabled":false,"connectionTypes":[]}` and restart. The Portal agent fails closed (the install no longer allows the provider), Add provider account is gone, and a save is refused. Restore the Anthropic policy and restart. — manual

## §9 — Help copy matches what the user sees

- [ ] Help → Troubleshooting: search **"AI is paused"**. The top entry's symptom matches §6's paused text and names the permission "manage the organization's AI provider accounts".
- [ ] Search **"my api key test failed"**. The entry for the provider not accepting the key is in the top three and quotes §2's refusal.
- [ ] Help → FAQ: **"Can we use our own AI provider account?"** says Plus and above, an Anthropic account on the hosted service, the other four on self-hosted installs, and no fallback to our account.
- [ ] Help → Glossary: **Provider Account** links to Settings → Organization → AI models and lands on the section.
- [ ] `http://localhost:3002/privacy/` shows the note that an organization's own provider account isn't our subprocessor, after the webhook note. **Pending legal review** before the epic merges. — manual

## §10 — Deleting the org and rotating the encryption key

Both are destructive: use a throwaway org.

- [ ] Create a throwaway org (`npx portalai org create --name "Smoke 1181 throwaway" --owner-email <you> --env local --yes`, then `org set-tier <id> plus`), switch to it, save an account in it (manual key paste), then delete the org (`portalai org delete <id> --env local --yes`). `db:studio`: no `organization_ai_credentials` row for that org. — backend
- [ ] Key rotation: with an account saved, set `ENCRYPTION_KEYS_PREVIOUS=1:<current ENCRYPTION_KEY>`, a new `ENCRYPTION_KEY` (`openssl rand -base64 32`) and `ENCRYPTION_KEY_VERSION=2`; restart. The account still lists as active and the agent still runs on it. Restore the original key afterwards. — manual
- [ ] Remove the previous key from `ENCRYPTION_KEYS_PREVIOUS` and restart: the account lists as unreadable ("its saved key can't be read"), its features fail closed, and nothing crashes. Restore. — manual

## §11 — Error and edge cases

- [ ] Paste a 10-character key such as `abcdefghij` with a reachable provider stub, or check the hint rule in `db:studio` on any key under 16 characters: the card shows `…` with no characters of the key. — backend
- [ ] Two tabs: in tab A start moving the Chart builder onto Acme Anthropic; in tab B remove the account before A's save lands (or use the integration test's race as evidence). A answers 404 "That provider account was removed while its key was being checked.", not a 500. — manual
- [ ] Request a PATCH naming another org's credential id (in-page fetch with an id from another org's row): **404** `AI_CREDENTIAL_NOT_FOUND`, no row written.
- [ ] The dialog can't be closed while a save is pending (Escape, Cancel, the close button) and Enter in the key field submits exactly when Save could.

---

## Acceptance criteria → sections

| Spec criterion | Section |
|---|---|
| A saved key never appears in any response, log, audit entry or error | §2, §4, §6 |
| Two orgs each call with their own key; no shared client | §10 (throwaway org) + the isolation integration test — backend |
| A failed key test, or a role below its floor, stores nothing | §2, §6 |
| A rejected key fails with `org_credential_rejected`, marks the credential, never retries on the platform | §6 |
| A retired org-account model runs the role default on the same credential, else fails closed | Integration tests only (no retired org model in the local catalog) — backend |
| No `byoModelCredentials`: can't save; org roles fail closed with a notice | §1, §8 |
| BYO policy disallowing a provider refuses it on save and at call time | §8 |
| Deleting the org purges its credentials | §10 |
| Agent on the org's account has no daily cap, keeps the per-minute cap; visualize charges 1 unit | §4, §5 |
| Saving changes no role until confirmed; an account in use can't be deleted | §2, §7 |
| Mixed setups: each call runs on its role's account | §3, §4 |
| Each troubleshooting entry matches the error the org sees | §9 |
| Rotating `ENCRYPTION_KEY` keeps stored secrets readable | §10 |

## Sign-off

- [ ] Every section above verified
- [ ] <date + name>: confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / credential / role ids):
