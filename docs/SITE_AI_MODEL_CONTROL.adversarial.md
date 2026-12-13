# SITE_AI_MODEL_CONTROL — Adversarial Review

Adversarial probes for [#1183](https://github.com/EnterpriseBT/portal-ai/issues/1183). The change adds each plan's seats, turns, models and own-account providers to an **anonymous public endpoint**, renders them into static HTML with inlined SVG, adds "View plan details" dialogs, and moves the prod site build after Deploy Prod. **Branch under test:** `feat/1183-site-ai-model-control` (PR [#1300](https://github.com/EnterpriseBT/portal-ai/pull/1300)).

Steps tagged `— backend` are API, DB, build or CI probes. Steps tagged `— manual` need a human. The rest are `/smoke-walk`-eligible.

## Preflight

### Environment

- [ ] Same as `docs/SITE_AI_MODEL_CONTROL.smoke.md` → Preflight: core built, `npm run dev`, and the site built against the local API and previewed on :3002.

### Fixtures

- [ ] A psql session on the local DB (`npx portalops db psql --env local`) for the tier probes in §3 and §4.

### Reset between runs

- [ ] Each DB probe in §3 and §4 names its own undo. Run it, then restart nothing: the endpoint reads the rows per request. Confirm `SELECT slug, public, visible_to_organization_id, deleted FROM tiers;` matches its starting state at the end.

## §1 — Boundary inputs

- [ ] A plan with unlimited seats (`seats: null` in the payload). The card and Billing read "Unlimited seats", never "Up to null seats" or "Up to 0 seats". — backend + browser
- [ ] A plan whose entitlements list no toolpacks. The pricing dialog's Toolpacks section reads "Core workspace only", Billing's reads "None", and neither renders an empty chip list.
- [ ] A plan whose `ownProviderAccounts` is empty. No own-account row on its card, and no providers section in either dialog. Nothing reads "Use your own account with: " with nothing after it.
- [ ] An install whose BYO policy is disabled while a plan's entitlement allows it: set `AI_BYO_POLICY='{"enabled":false,"connectionTypes":[]}'` in `apps/api/.env`, then restart the API (undo: remove it and restart). Every tier's `ownProviderAccounts` is `[]`, so the plan entitlement alone never advertises a provider. — backend
- [ ] A long list: a plan with every model in the catalog (Enterprise-like). The dialog scrolls inside the viewport at 1280×720 and at 320px wide (`browser_resize`). The close button stays reachable, and the page behind doesn't scroll instead.
- [ ] An entitlement naming a pack slug the site's registry doesn't know (e.g. a future `org:custom` slug in the payload fixture). The build renders it with the neutral fallback icon and its label, and doesn't fail or drop the chip. — backend

## §2 — Malformed and hostile input

- [ ] Build the site against a payload whose tier `displayName` is `<img src=x onerror=alert(1)>`. Serve it with the http-server trick from smoke §6. The pricing page and its dialog show the text literally, with no `<img` element in the built HTML: `grep -c '<img src=x' apps/site/dist/pricing/index.html` prints `0`. — backend
- [ ] Same with a model `displayName` of `"><svg onload=alert(1)>`. It is escaped in the dialog's models list, and the only SVGs in the page are the inlined icons. — backend
- [ ] A payload `provider` that isn't a known connection type (`"provider": "evil/../../etc"`). The build fails the contract parse; it never reaches the file read in `site-icons.ts`. — backend
- [ ] A payload with an extra field on a tier (`"internalCost": 1`). The site's strict parse fails the build, so nothing new appears on the page. — backend

## §3 — Data exposure on the public endpoint

- [ ] Anonymous request with no token: `curl -s localhost:3001/api/public/site-config | jq` returns 200. The new fields carry no credential, endpoint URL, AWS region, `retiresOn`, connection id, price id or cost figure. Search the whole body: `curl -s localhost:3001/api/public/site-config | grep -ioE 'secret|apikey|api_key|arn:|https?://[^"]*|retires'` shows only the site and app origins the payload already carried before this change. — backend
- [ ] A self-hosted install that configures an OpenAI-compatible endpoint with a private base URL. The payload carries only the provider type `openai-compatible`, never the base URL or model routing. — backend
- [ ] Compare the payload's models with Billing for an org on the same plan. The public list is the plan's catalog, not the org's chosen per-feature settings: change the org's choice under Settings → Organization → AI models, and the payload doesn't change. — backend + browser

## §4 — Multi-tenant isolation (org-specific and private tiers)

- [ ] Make a tier visible to one org: `UPDATE tiers SET visible_to_organization_id = '<e2e org id>' WHERE slug = 'pro';`. The endpoint no longer lists `pro`, and its seats and models appear nowhere in the payload. Undo: `UPDATE tiers SET visible_to_organization_id = NULL WHERE slug = 'pro';`. — backend
- [ ] Mark a tier private (`public = false`). It vanishes from the payload, and a site build against it doesn't render its card or dialog. Undo it afterwards. — backend
- [ ] Soft-delete a tier. It vanishes from the payload. Undo it afterwards. — backend

## §5 — State and lifecycle

- [ ] A model past its retirement date in the catalog. It doesn't appear as a plan model in the payload, the pricing dialog or Billing, or else it appears the same way Billing already shows it. The site and the app never disagree for the same plan. — backend + browser
- [ ] Rollback: an older release's Deploy Prod is re-run after a newer one. The site's next build (dispatch, schedule or the `workflow_run` after the re-run) resolves the **older** tag, the one prod's API now runs. The lookup prints the tag of the most recently updated successful run. — manual (post-release, or a dry read of `gh run list` after a real re-run)
- [ ] A Deploy Site (prod) run approved while a newer Deploy Prod is still running. The run builds the tag whose deploy last **succeeded**, not the newer release that is still deploying. — manual (post-release)
- [ ] Deploy Prod fails or is cancelled. The `workflow_run` fires, but the `resolve` job is skipped and no site build starts. — manual (post-release)

## §6 — Misuse sequences (the dialogs)

- [ ] Open the Standard dialog on `/pricing/`, then press Tab repeatedly. Focus stays within the open dialog's controls, or closes it as a light-dismiss popover would. It never lands on a control hidden behind the backdrop while the dialog still covers it.
- [ ] Open one card's dialog, then select another card's **View plan details** through the backdrop (click where it would be). Either nothing happens or the first closes. Two dialogs are never open and stacked at once.
- [ ] Open a dialog, then use browser Back and Forward. The page stays usable and no dialog is stuck open with a dead close button.
- [ ] Turn JavaScript off in the browser (or `curl` the page). The cards' headline facts are all present in the HTML, and the dialog content is in the page source. Nothing a buyer needs is behind script. — manual
- [ ] In Billing, open **View plan details**, then select the plan's own Upgrade/Change button behind it with the keyboard. The modal blocks it: focus is trapped until the dialog closes.
- [ ] A screen reader on `/pricing/` (VoiceOver or NVDA): the button announces "View plan details", the dialog announces "<Plan> plan details", the chips read as a list of toolpack names, and the logos are silent (`aria-hidden`), with no "image" chatter. — manual

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (plan slug, payload excerpt, run id):
