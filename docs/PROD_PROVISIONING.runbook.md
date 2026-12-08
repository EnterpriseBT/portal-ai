# Environment provisioning — Runbook

**Issue:** [EnterpriseBT/portal-ai#384](https://github.com/EnterpriseBT/portal-ai/issues/384) (epic [#83](https://github.com/EnterpriseBT/portal-ai/issues/83))

The half of #384 that cannot be code. Creating an Auth0 tenant, a Google OAuth client or a Mapbox token needs a console and a human — the charter classifies these as **out-of-band, runbook-driven** (`docs/CLI_OPERATIONS_CHARTER.md`), and this is the executable artifact behind that classification.

**This is written for any environment, not just prod.** Every command takes `$ENV`; prod is simply the first environment that has needed it end to end. Set it once:

```bash
export ENV=prod
export GUARD="--yes --confirm-prod"   # prod only; "--yes" for staging, "" for local
export CONNECT="--confirm-prod"       # prod only; "" everywhere else
export PREFIX=PROD                    # the GitHub Actions secret prefix (DEV for app-dev)
```

**Run it in order.** The ordering is not stylistic — several steps cannot physically happen before the one above them, and two of them wait on the AWS stacks from #383.

---

## Read this first

**Values are written one at a time, from stdin.** Not with `vars template` / `vars apply`:

```bash
printf '%s' 'the-value' | portalops vars set SOME_KEY - --env $ENV $GUARD
```

The `-` argument makes `vars set` read stdin, so the value never appears in your shell history or in `ps` output. `vars template` writes **every** value of an environment to a plaintext file — a real convenience on app-dev, and for a production environment it is a file containing every production secret on a laptop. It also cannot round-trip a fresh environment: `vars apply` rejects empty values, so a template of an unprovisioned env has to be hand-edited before it will apply at all. Per-key writes are also **resumable**, which matters because this runbook spans however long your vendor approvals take.

**Nothing here is reversible by re-running it.** `SYSTEM_ID` in particular is write-once — see step 7.

**The guards are real.** Against a production environment every mutation needs `--yes --confirm-prod` (exit 5 without) and destructive operations are refused outright (exit 6). You cannot work around this with a `~/.portalai/environments.json` override; the registry refuses to shadow a built-in.

## Prerequisites

- [ ] `aws sts get-caller-identity` succeeds, with access to Secrets Manager, SSM, CloudFormation and RDS in `us-east-1`.
- [ ] `portalops vars describe --env $ENV` resolves — proves the environment is in the registry (`packages/cli-env/src/registry.ts`).
- [ ] Check what is already set, so a re-run doesn't clobber anything: `portalops vars list --env $ENV`.

---

## 0 — Start the long-lead vendor items *now*

These have external review queues. Everything else in this runbook is same-day.

- [ ] **Stripe business verification** — owned by [#385](https://github.com/EnterpriseBT/portal-ai/issues/385), but *start it today*. Live mode needs a legal entity, a representative, a bank account and a statement descriptor, and Stripe's review expects a public site describing the product and pricing (that is [#386](https://github.com/EnterpriseBT/portal-ai/issues/386)).
- [ ] **Google OAuth consent screen** — check whether the client you are about to create needs verification for external users. An unverified app is capped and shows a warning interstitial. Find out now, not at go-live.

## 1 — Generated secrets

Two values are generated, not obtained. Each must be **fresh per environment** — never copy dev's.

```bash
for KEY in ENCRYPTION_KEY OAUTH_STATE_SECRET; do
  openssl rand -base64 32 | portalops vars set $KEY - --env $ENV $GUARD
done
```

- [ ] Both written.

`ENCRYPTION_KEY` encrypts `connector_instances.credentials` and toolpack auth headers at rest. Rotating it later strands existing rows, so treat it as write-once in practice.

## 2 — Auth0 tenant

Each environment has its own tenant; `app-dev` is `portalsai-staging.us.auth0.com`.

- [ ] Create the tenant.
- [ ] **SPA application.** Allowed Callback URLs, Logout URLs, Web Origins and CORS Origins all `https://app.portalsai.io`.
- [ ] **API** with identifier (audience) `https://api.portalsai.io`. **No trailing slash** — Auth0 treats `…/io` and `…/io/` as different resource servers, and the mismatch reports as `Service not found`, not as a typo.
- [ ] ⚠️ **Authorize the SPA against the API.** Applications → the SPA → **APIs** tab → enable the API you just created. **Creating both halves is not enough — they must be linked**, and nothing else in this runbook or in the app will tell you otherwise.

  Without it, `/authorize` rejects the request and **302s straight back to the app** with `?error=invalid_request&error_description=Client "…" is not authorized to access resource server "…"`. No Auth0 page ever renders, so it presents as a **Sign-in button that does nothing** — which points at the frontend, where nothing is wrong. The only visible evidence is the query string in the address bar.

  If the APIs toggle already looks enabled, the same error is produced by an application registered as **third-party**: first-party apps get implicit access to first-party APIs, third-party ones require an explicit grant.
- [ ] **Connections** mirroring whatever dev has today — Google, Microsoft, username-password. ([#199](https://github.com/EnterpriseBT/portal-ai/issues/199) is independent; don't wait for it.)

  **Only Google is reachable from the app today.** `apps/web/src/api/auth.api.ts` exposes a single login method, hardcoding `connection: "google-oauth2"` — there is no universal-login page and no email/password path in the UI. Enabling the other connections here is harmless and forward-looking, but do not read this line as "three ways to sign in work"; until #199 lands, Google is the only one a user can actually reach. It is therefore the only connection whose credentials matter for launch.
- [ ] ⚠️ **Give each social connection its own OAuth credentials — never Auth0's developer keys.** A connection left on the shared dev keys still *works*, which is why this is easy to miss: it is rate-limited, it can be throttled by the provider without notice, and it shows your customers an **Auth0-branded** consent screen.

  **How to tell, without guessing:** the probe below returns `redirect_uri=https://login.us.auth0.com/login/callback` on dev keys, versus `https://<your-tenant>/login/callback` on real ones. **The redirect host is the reliable signal — not the client id**, which looks equally plausible either way.

  For Google, the login client needs `https://<tenant>/login/callback` as an authorized redirect URI, and its **consent screen must be published to "In production"** — Testing mode admits only listed test users and expires refresh tokens after 7 days. Login-only scopes (`openid email profile`) are non-sensitive and publish without Google review, so keep the login client in a **separate GCP project** from the Sheets/Drive connector — otherwise login availability inherits that project's verification queue (see [#408](https://github.com/EnterpriseBT/portal-ai/issues/408)).
- [ ] ⚠️ **Create no post-login Action that calls the API.** Users are provisioned on their first authenticated request (`metadata.middleware` → `ensureProvisioned`, #577), so the tenant needs no Action at all. There is no webhook route any more: `POST /api/webhooks/auth0/sync` was removed in #577. An Action that calls it fails, Auth0 then fails the whole login, and every user is bounced back to the sign-in page. That is how prod's login broke after v1.1.0, until the leftover Action was removed (#873). If a tenant has one, see `docs/ENTERPRISE_SSO.runbook.md` → Auth0 vendor teardown.
- [ ] **Machine-to-machine app for the device flow** ([#194](https://github.com/EnterpriseBT/portal-ai/issues/194)) — this is what `portalai login --env $ENV` uses.
  - [ ] **Enable the `device_code` grant type on this app.** Dashboard → the app → Settings → Advanced Settings → **Grant Types** → check ☑ **Device Code** → Save (or `auth0 apps update <client-id> --grants <existing…>,device_code` — `--grants` *replaces* the list, so include what's already there). Creating the app does **not** enable it by default. Without it, `portalai login --env $ENV` fails with *"Grant type 'urn:ietf:params:oauth:grant-type:device_code' not allowed for the client."* — a `portalai …--env $ENV` mutation then returns `ENV_NOT_AUTHORIZED` because no session can be established. (Prod hit exactly this: the app existed with its ids in SSM, but the grant was off.)
  - [ ] **Authorize this app against the API** (resource server `https://api.portalsai.io`) — the device-flow app requests that audience, so it needs the grant just like the SPA (line above). Dashboard → **APIs** → the API → **Machine To Machine Applications** tab → toggle this app **Authorized** → Update (or `auth0 api post client-grants --data '{"client_id":"<id>","audience":"https://api.portalsai.io","scope":[]}'`). Without it the device flow is rejected with *"Client '…' is not authorized to access resource server 'https://api.portalsai.io'."* — a distinct failure from the `device_code` grant above, and it appears only **after** that one is fixed. (Prod hit this second.)

```bash
printf '%s' 'your-tenant.us.auth0.com'   | portalops vars set AUTH0_DOMAIN - --env $ENV $GUARD
printf '%s' 'https://api.portalsai.io'   | portalops vars set AUTH0_AUDIENCE - --env $ENV $GUARD
printf '%s' '<m2m client id>'            | portalops vars set AUTH0_CLI_CLIENT_ID - --env $ENV $GUARD
printf '%s' 'none'                       | portalops vars set SSO_ENTERPRISE_CONNECTIONS - --env $ENV $GUARD
printf '%s' 'admin@portalsai.io'         | portalops vars set SIGNUP_ALERT_EMAIL - --env $ENV $GUARD
```

- [ ] ⚠️ **`SIGNUP_ALERT_EMAIL` must exist before the first deploy that reads it (#1230)**, for the same reason. It is the one inbox the API emails when a self-serve sign-up creates a new organization (owner name and email, organization, time, tier); `none` turns the alert off.

- [ ] ⚠️ **`SSO_ENTERPRISE_CONNECTIONS` must exist before the first deploy that reads it (#916).** The API task definition injects it from SSM, and **ECS won't start a task whose parameter is missing**. `none` means no enterprise connection is set up. The value is otherwise a JSON list of connections and their email domains. Invite-gating needs no Auth0 Action: the app reads the connection from the token's `sub`. To gate a customer's connection later, see `docs/ENTERPRISE_SSO.runbook.md` → SaaS enterprise connections.

- [ ] The **SPA** client id, domain and audience also go into GitHub Actions secrets — `${PREFIX}_VITE_AUTH0_CLIENT_ID`, `${PREFIX}_VITE_AUTH0_DOMAIN`, `${PREFIX}_VITE_AUTH0_AUDIENCE` — plus `${PREFIX}_VITE_AUTH0_QA_CONNECTION`, the QA sign-in's Database connection name (#489, `docs/E2E_DEPLOYED_QA.runbook.md`). They are build-time inputs to the web bundle, not runtime config, which is why they are repo secrets rather than catalog keys.

### Verify §2 from a terminal, before anything is deployed

**Do this before you build or deploy anything.** Every fault above is visible from a single `curl`, and each has a distinct signature — so a failure names itself instead of presenting as a dead button in a browser hours later.

```bash
TENANT=your-tenant.us.auth0.com
CLIENT=<spa client id>
ORIGIN=https://app.portalsai.io
AUD=https://api.portalsai.io

probe () {  # $1 = label, rest = extra query string
  L=$(curl -s -o /dev/null -D - \
    "https://$TENANT/authorize?client_id=$CLIENT&redirect_uri=$ORIGIN\
&response_type=code&scope=openid%20profile%20email\
&state=p&nonce=p&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM\
&code_challenge_method=S256$2" | grep -i '^location:')
  printf '%-22s %s\n' "$1" "$L"
}

probe "with audience"   "&audience=$AUD&connection=google-oauth2"
probe "no audience"     "&connection=google-oauth2"
probe "trailing slash"  "&audience=$AUD/&connection=google-oauth2"
```

Read the `location:` header — that is the whole test:

| Probe | `location:` says | Meaning |
|---|---|---|
| with audience | → `accounts.google.com` | **§2 is correct.** Client, callback, API grant and connection all good |
| with audience | back to your app, `error_description=…not authorized to access resource server…` | **The SPA↔API authorization is missing** (or the app is third-party) |
| with audience | back to your app, `Service not found` | The **audience does not match** the API identifier |
| trailing slash | `Service not found` | Expected — confirms the identifier carries no trailing slash |
| no audience | → `accounts.google.com` | The **connection** is healthy, so any failure above is the audience alone |
| any probe | Auth0 renders its **own** error page | A **callback URL** problem. Auth0 only redirects *back* to an allowlisted URL — so a redirect back is proof the callback is fine |

Then confirm the connection is not on Auth0's developer keys, by reading `redirect_uri` out of the Google URL the first probe redirects to:

```bash
# dev keys  -> redirect_uri=https://login.us.auth0.com/login/callback
# real keys -> redirect_uri=https://$TENANT/login/callback
```

**If login later appears to do nothing, look at the address bar first.** `?error=` in the query string means `/authorize` rejected the request and bounced straight back; the browser never showed you an Auth0 page.

## 3 — Google OAuth client (Sheets connector)

- [ ] Google Cloud Console → Credentials → **OAuth client ID → Web application**. A new client for this environment; do not add prod URIs to dev's client.
- [ ] Authorized redirect URI, exactly: `https://api.portalsai.io/api/connectors/google-sheets/callback`
- [ ] **Authorized JavaScript origin:** `https://app.portalsai.io`. The file picker mints its own token in the browser, which fails without this.
- [ ] Enable the **Google Sheets API**, the **Google Drive API**, and the **Google Picker API** on the project. The Picker API is separate from the other two; with it off the picker simply never opens, which reads as a bad API key.
- [ ] **Scopes: `openid`, `email`, `drive.file` — nothing else.** Add no sensitive or restricted scope to the consent screen. This is what the app requests (`GOOGLE_OAUTH_SCOPES` in `google-auth.service.ts`), and the two lists must agree: verification keys off what the *client declares here*, not off what a given request asks for.
- [ ] **Publish the consent screen.** An external-user app needs an app logo plus terms-of-service and privacy-policy URLs, hosted on `www.portalsai.io` — so this step depends on the marketing site being live (#386).
- [ ] **Create a browser API key** (Credentials → Create credentials → API key) and restrict it: *Application restrictions → Websites* → `https://app.portalsai.io/*`; *API restrictions* → **Google Picker API**. This key is browser-exposed by design, which is why the referrer restriction is the control. Restrictions take a few minutes to propagate — a picker that refuses right after you save them is usually that, not a bad key.

> **There is nothing to submit for verification, and that is deliberate (#408).** Every scope the app requests is non-sensitive, so Google requires no verification, shows no unverified-app interstitial, and applies no 100-user cap. The connector reads only the spreadsheets a user picks through Google's own file picker, one file at a time.
>
> **Adding a single sensitive or restricted scope reverses all three** and pulls in a CASA security assessment on top. `drive.readonly` and `spreadsheets.readonly` are the two that look tempting — they are exactly what #408 removed. If a future feature seems to need one, that is a product decision with a recurring cost, not a configuration tweak.

```bash
printf '%s' '<client id>'      | portalops vars set GOOGLE_OAUTH_CLIENT_ID - --env $ENV $GUARD
printf '%s' '<client secret>'  | portalops vars set GOOGLE_OAUTH_CLIENT_SECRET - --env $ENV $GUARD
printf '%s' '<browser API key>' | portalops vars set GOOGLE_PICKER_API_KEY - --env $ENV $GUARD
printf '%s' '<project number>'  | portalops vars set GOOGLE_CLOUD_PROJECT_NUMBER - --env $ENV $GUARD
```

The browser's file picker needs three of these values. Since #580 the web app reads them **at runtime** from `GET /api/connector-config`, which serves `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_PICKER_API_KEY` and `GOOGLE_CLOUD_PROJECT_NUMBER` (never the client secret) — so they are catalog keys, not build secrets:

| Key | Value |
|---|---|
| `GOOGLE_OAUTH_CLIENT_ID` | the client id above — a different client mints a grant the server's token cannot see |
| `GOOGLE_PICKER_API_KEY` | the browser API key (restricted in GCP by referrer + API, not by secrecy) |
| `GOOGLE_CLOUD_PROJECT_NUMBER` | the numeric prefix of the client id, passed to the picker as `setAppId` |

`setAppId` is load-bearing: without it the picker creates no per-file grant and the first Sheets read fails with a **404** — not a 403 — which reads as a rejected scope and sends you hunting in the wrong place.

> **Nothing fails loudly if these keys are missing.** Every test still passes and the deploy still succeeds; the connector's picker step just reports itself unavailable. Set them before the first prod deploy that includes the connector.

## 4 — Microsoft Entra ID app (Excel connector)

"Azure" here means **Entra ID (Azure AD)** — an app registration for Microsoft Graph. There is no other Azure dependency.

- [ ] Azure portal → **App registrations → New registration**, Web platform.
- [ ] Redirect URI, exactly: `https://api.portalsai.io/api/connectors/microsoft-excel/callback`
- [ ] Delegated permissions: `openid`, `profile`, `email`, `offline_access`, `User.Read`, `Files.Read.All`.
- [ ] Create a client secret and note its **expiry** — Entra secrets expire, and nothing in the app warns you.
- [ ] **Publisher verification** (removes the "unverified" warning on the consent prompt): associate the app with an MPN / Partner ID and verify the publisher domain.

> **Verified by hosting the association file, not by DNS.** The file lives at `apps/site/public/.well-known/microsoft-identity-association.json` and is served from `https://www.portalsai.io/.well-known/microsoft-identity-association.json`. Set the app's **publisher domain to `www.portalsai.io`** — the apex serves nothing (its redirect is out of scope for epic #83), so the claimed domain has to be the one that actually answers.
>
> Two pipeline details make this work, both of which were wrong before #386 and are now guarded:
>
> - **The file is short-cached.** `deploy-static-site.yml` uploads in two passes; anything not excluded from the first gets `max-age=31536000, immutable`. Because `s3 sync` skips objects whose size and mtime already match, an `--include` in the second pass without the matching `--exclude` in the first is a silent no-op — the file would keep a year-long immutable header, so a later change to it would be invisible. A guard test asserts the two passes stay symmetric.
> - **A placeholder cannot ship.** The deploy refuses to publish while the file still contains `REPLACE_WITH`, on the same fail-closed footing as the fixture-stamp check. Fill in the Entra **application (client) id** — it is a public identifier, so it belongs in the repo.
>
> *(The DNS-TXT alternative would have had to go into `dns-email.yml`'s `ApexTxtRecord`, since Route53 keeps all TXT values for a name in one record set and a console edit is reverted by the next mail-DNS deploy. Not the chosen route, recorded so nobody re-derives it.)*

## 5 — Metered vendor keys

All three are **Portal-paid**: the cost gate meters usage against an org's quota, but the vendor invoices us. Set an account-level cap on each — that cap, not application logic, is the backstop.

- [ ] **Anthropic** — a key on its own workspace with its own limit, so a runaway loop in one environment cannot exhaust the other's budget.
- [ ] **Tavily** — backs `web_search` (`expensive` cost class). Set a plan limit.
- [ ] **Mapbox** — backs `geocode` / `reverse_geocode` / `bulk_geocode_records`. Scope the token to the geocoding APIs and set a spend limit. `bulk_geocode_records` can fan out across an entire column, which makes this the highest-variance line item in the product.

```bash
printf '%s' '<sk-ant-…>' | portalops vars set ANTHROPIC_API_KEY - --env $ENV $GUARD
printf '%s' '<tvly-…>'   | portalops vars set TAVILY_API_KEY - --env $ENV $GUARD
printf '%s' '<pk.…>'     | portalops vars set GEOCODING_API_KEY - --env $ENV $GUARD
```

> **`GEOCODING_API_KEY` fails open.** Absent or wrong, the geocode tools are simply not constructed and maps keep working — nothing errors. It is the one key whose absence you will not notice, which is why step 11 calls a geocode explicitly.

## 6 — GitHub dispatch token

A fine-grained PAT scoped to `EnterpriseBT/portal-ai` with **Contents: read** and **repository dispatch: write**. It lets a config change republish the marketing site with no code change.

- [ ] **Provision app-dev's first and prove the loop there.** As of #384 `portalai/dev/github-dispatch-token` does not exist and neither does the `DEV_SECRET_ARN_GITHUB_DISPATCH_TOKEN` repo secret, so this path has never executed in any environment. Production must not be its first run.

```bash
printf '%s' '<github_pat_…>' | portalops vars set GITHUB_DISPATCH_TOKEN - --env app-dev --yes
# prove it: a siteConfig key write should trigger deploy-site-dev
printf '%s' 'qa@portalsai.io' | portalops vars set SUPPORT_EMAIL - --env app-dev --yes
gh run list --workflow deploy-site-dev.yml --limit 3
```

- [ ] Then the same for `$ENV` with a separate token.

## 7 — Identity and CORS config

```bash
printf '%s' 'https://app.portalsai.io' | portalops vars set CORS_ORIGIN - --env $ENV $GUARD
```

> **Order matters beyond CORS.** `billing.service.ts` derives Stripe checkout `success_url` / `cancel_url` and the billing-portal `return_url` from **the first entry** of `CORS_ORIGIN`. If you ever add origins, the app URL stays first.

```bash
node -e "console.log(require('crypto').randomUUID())" | portalops vars set SYSTEM_ID - --env $ENV $GUARD
```

> **`SYSTEM_ID` is the system-actor id.** `SystemUtilities.id.system` returns it, and it is written as `createdBy` / `updatedBy` on platform-initiated rows only: platform seeds and org-provisioned defaults, billing and identity housekeeping, and wide-table and map materializations. It is never written on an object a user or an agent session created (#641); `system-principal.guard.test.ts` holds the list. Outside prod it is the literal sentinel `"SYSTEM"`; prod gets a UUID so system-attributed rows are traceable to this environment. Every writer reads it from here (#952): the API, the migrations (`db-migrate.js` passes it as the `portalai.system_id` setting, which data migrations read through `portalai_system_id()`), and the CLI's spawned scripts (`portalai org create`, `demo create` and friends inject it from this parameter).
>
> **Write-once, enforced (#956).** Changing it would re-attribute only *future* writes — existing rows keep whichever value minted them — so the database records the principal it was provisioned with (`system_principal`, migration 0134), and both the migrate step and the API boot refuse any other value (`SYSTEM_ID_MISMATCH`, naming both). Set it once, before the first migrate, and verify with a readback:
>
> ```bash
> aws ssm get-parameter --name /portalai/$ENV/system-id --query Parameter.Value --output text
> ```
>
> `NAMESPACE` was removed in #396 — it fed the unused `UUIDv5Factory` (`id.v5`), which threw `Invalid UUID` on first use and had no callers. There is no NAMESPACE parameter to provision.

## 8 — Contact addresses

These render on the public marketing site, and the first three also in the app's Help view. `SECURITY_EMAIL` is the `Contact:` in `/.well-known/security.txt` and the reporting address on `/security/` (#613); **set it before the first prod site build**, which otherwise publishes the `qa@` fallback as the disclosure contact. Outside prod all four are `qa@portalsai.io`, so no non-prod surface can advertise a customer-facing inbox.

- [ ] **Confirm all four inboxes deliver before writing them.** A wrong address here is published, not errored.

```bash
printf '%s' 'support@portalsai.io' | portalops vars set SUPPORT_EMAIL - --env $ENV $GUARD
printf '%s' 'sales@portalsai.io'   | portalops vars set SALES_EMAIL - --env $ENV $GUARD
printf '%s' 'admin@portalsai.io'   | portalops vars set ADMIN_EMAIL - --env $ENV $GUARD
printf '%s' 'security@portalsai.io' | portalops vars set SECURITY_EMAIL - --env $ENV $GUARD
```

Each of these fires a site-rebuild dispatch. Against prod that runs `deploy-site-prod`, which exits early until `PROD_SITE_CONFIG_URL` is set (#386) — expected and harmless.

## 9 — Stripe keys

Values come from [#385](https://github.com/EnterpriseBT/portal-ai/issues/385); the write is here.

```bash
printf '%s' '<rk_live_…>' | portalops vars set STRIPE_SECRET_KEY - --env $ENV $GUARD
printf '%s' '<whsec_…>'   | portalops vars set STRIPE_WEBHOOK_SECRET - --env $ENV $GUARD
```

Use a **restricted** key, not the account secret key. The operator/agent key for inspection is a separate read-only one — mutation safety for vendor CLIs is the credential, never a prompt. For AWS specifically this is the `portalai-prod-operator-read` role (inspection) vs `portalai-prod-operator-write` (MFA-gated mutations), both assumed by the `portalai-operator` user — see #397 / `infra/cloudformation/iam.yml` and [`AWS_CLI_OPS.md`](AWS_CLI_OPS.md) → *Operator roles*.

---

> ### ⛔ Wait here for [#383](https://github.com/EnterpriseBT/portal-ai/issues/383) to deploy `portalai-$ENV-database`
>
> Everything above is independent of the AWS stacks. Everything below needs the database to exist.

---

## 10 — Database bootstrap

RDS creates **only** the `postgres` maintenance database — `database.yml` sets no `DBName` — so the application database is created by hand. Nothing in the repo does it; this is the only place the step is written down.

Since #500, `portalops db tunnel` / `db psql` compose their connection **live** from the stack's exports and the RDS-managed master secret on every invocation — they never read the stored `database-url` copy, so they always authenticate with the current (auto-rotating) password. They default to `portal_ai`, which does not exist yet at bootstrap; `--db-name postgres` reaches the maintenance DB.

```bash
# a. create the application database (connect to the maintenance DB)
portalops db psql --env $ENV $CONNECT --db-name postgres -- -c "CREATE DATABASE portal_ai"

# b. write the database-url secret — the ECS bootstrap artifact
portalops db url --env $ENV --write $GUARD
```

- [ ] `portalops db psql --env $ENV $CONNECT -- -c "\l"` lists `portal_ai`.
- [ ] The write is audited; `putSecret` is idempotent.

> **The stored `database-url` is a bootstrap artifact, not a live credential (#500).** ECS injects it at task start for host/user/dbname; the app resolves the *password* per new connection from the master secret (`DB_MASTER_SECRET_ARN`, imported from the database stack's export), TTL-cached and fail-open. The weekly managed rotation therefore requires **no** repair — no `db url --write` re-run, no task recycle. If the stored copy's password is stale, nothing cares.

## 11 — Capture the secret ARNs into GitHub

`backend.yml` takes every secret **by ARN parameter**, so each one needs a repository secret before #383's backend stack can deploy. Eleven of them:

```bash
for KEY in database-url encryption-key anthropic-api-key \
           tavily-api-key geocoding-api-key google-oauth-client-secret \
           microsoft-oauth-client-secret oauth-state-secret stripe-secret-key \
           stripe-webhook-secret github-dispatch-token; do
  ARN=$(aws secretsmanager describe-secret --secret-id portalai/$ENV/$KEY \
        --query ARN --output text)
  NAME="${PREFIX}_SECRET_ARN_$(echo "$KEY" | tr 'a-z-' 'A-Z_')"
  echo "$ARN" | gh secret set "$NAME" --repo EnterpriseBT/portal-ai
done
```

- [ ] Also set `${PREFIX}_HOSTED_ZONE_ID` and `${PREFIX}_AWS_ROLE_ARN` (the prod deploy role from #383).
- [ ] `gh secret list --repo EnterpriseBT/portal-ai | grep -c "${PREFIX}_SECRET_ARN_"` → **11**. An environment provisioned before #873 shows **12** until its `${PREFIX}_SECRET_ARN_AUTH0_WEBHOOK_SECRET` is deleted (`docs/ENTERPRISE_SSO.runbook.md` step 3). That one is expected; anything else missing is not.

---

> ### ⛔ Wait here for [#383](https://github.com/EnterpriseBT/portal-ai/issues/383) to deploy `portalai-$ENV-backend`

---

## 12 — Verify

- [ ] `portalops vars list --env $ENV` — **every key resolved**, no `(unset)`.
- [ ] `portalai login --env $ENV` completes the device flow.
- [ ] `https://api.portalsai.io/api/health` returns 200.
- [ ] The ECS task started — no `ResourceNotFoundException` in any stopped task's reason. A missing secret shows up here.
- [ ] Auth0 login works on `https://app.portalsai.io` and lands in the app, not back on the sign-in page.
- [ ] Google Sheets **and** Microsoft Excel OAuth each round-trip against the prod callback URLs.
- [ ] **Call a geocode, and run a `bulk_geocode_records` job.** This is the only check that proves `GEOCODING_API_KEY` resolved — it fails open, so nothing else will tell you.
- [ ] The app and the marketing site render `support@` / `sales@` / `admin@portalsai.io` — no `qa@` anywhere.
- [ ] A destructive op against `$ENV` exits 6; a mutation without `--confirm-prod` exits 5.
- [ ] `~/.portalai/audit.log` has a line per mutation, and **no line contains a secret value**.

## Appendix — the managed keys

| Key | Kind | Source | Step |
|---|---|---|---|
| `DATABASE_URL` | secret | `db url --write` (bootstrap artifact — password freshness comes from runtime resolution, #500) | 10 |
| `DB_MASTER_SECRET_ARN` | plain env (CFN `!ImportValue`, not in the vars catalog) | database stack export (#384/#500) | — |
| `ENCRYPTION_KEY` | secret | generated | 1 |
| `OAUTH_STATE_SECRET` | secret | generated | 1 |
| `ANTHROPIC_API_KEY` | secret | vendor | 5 |
| `TAVILY_API_KEY` | secret | vendor | 5 |
| `GEOCODING_API_KEY` | secret | vendor (Mapbox) | 5 |
| `GOOGLE_OAUTH_CLIENT_SECRET` | secret | Google Cloud | 3 |
| `MICROSOFT_OAUTH_CLIENT_SECRET` | secret | Entra ID | 4 |
| `STRIPE_SECRET_KEY` | secret | Stripe (#385) | 9 |
| `STRIPE_WEBHOOK_SECRET` | secret | Stripe (#385) | 9 |
| `GITHUB_DISPATCH_TOKEN` | secret | GitHub PAT | 6 |
| `AUTH0_DOMAIN` | ssm | Auth0 | 2 |
| `AUTH0_AUDIENCE` | ssm | Auth0 | 2 |
| `AUTH0_CLI_CLIENT_ID` | ssm | Auth0 M2M | 2 |
| `GOOGLE_OAUTH_CLIENT_ID` | ssm | Google Cloud | 3 |
| `GOOGLE_PICKER_API_KEY` | ssm | Google Cloud (served to the browser by `/api/connector-config`, #580) | 3 |
| `GOOGLE_CLOUD_PROJECT_NUMBER` | ssm | Google Cloud (served to the browser, #580) | 3 |
| `MICROSOFT_OAUTH_CLIENT_ID` | ssm | Entra ID | 4 |
| `MICROSOFT_OAUTH_TENANT` | ssm | `common` | 4 |
| `CORS_ORIGIN` | ssm | the app URL | 7 |
| `SYSTEM_ID` | ssm | **write-once** | 7 |
| `SUPPORT_EMAIL` | ssm | real inbox | 8 |
| `SALES_EMAIL` | ssm | real inbox | 8 |
| `ADMIN_EMAIL` | ssm | real inbox | 8 |
| `SECURITY_EMAIL` | ssm | real inbox | 8 |
| `DEMO_TOOLPACK_URL` | ssm | the demo toolpack stack's Function URL | `docs/DEMO_ORG.runbook.md` |
| `DEMO_TOOLPACK_SIGNING_SECRETS` | secret | the demo toolpack's signing secrets | `docs/DEMO_ORG.runbook.md` |
| `QA_AUTH0_USERNAME` / `QA_AUTH0_PASSWORD` (+ `_ADMIN`, `_MEMBER` pairs) | secret | the env's QA identities (#489) | `docs/E2E_DEPLOYED_QA.runbook.md` |
| `QA_ORG_ID` | secret | the env's QA org | `docs/E2E_DEPLOYED_QA.runbook.md` |

The catalog is `packages/devops-cli/src/catalog.ts`. A key belongs in it **iff** it is an operator-settable per-environment value stored in Secrets Manager or SSM — template-computed values (`REDIS_URL`, the `UPLOAD_S3_*` trio, the OAuth redirect URIs) are correctly absent, and a guard test asserts every secret the task definition consumes has an entry.

## Reusing this for a new environment

Change `$ENV` and `$GUARD`, swap the URLs, and skip nothing. The only prod-specific content is the hostnames and the real contact addresses — every other step applies to any environment the registry knows about. A new environment also needs its entry in `BUILTIN_ENVIRONMENTS` first; there is no way to provision one that only exists in a local override file, by design.
