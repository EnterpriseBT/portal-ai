# restrict-api-egress — Smoke Suite

Manual smoke test for [#1163](https://github.com/EnterpriseBT/portal-ai/issues/1163): org URLs held to ports 80/443 (form-time `400` and runtime refusal), declared security-group egress for the API task and bastion, and the opt-in Helm egress `NetworkPolicy`. **Branch under test:** `feat/1163-restrict-api-egress` (PR [#1209](https://github.com/EnterpriseBT/portal-ai/pull/1209)).

**Two halves:**
- **§1–§3** run **before merge**, against your local stack: the app rule and the Helm render.
- **§4–§6** run **after merge** on app-dev, because the security-group rules exist only once the merge's `deploy-dev` applies them. Prod repeats §4–§5 after its release.

Each section is independent after its preflight.

Filing bugs: open an issue against `EnterpriseBT/portal-ai`, type `Bug`, link this file's section (template at the bottom).

---

## Preflight

### Environment (local, §1–§3)

- [ ] `git checkout feat/1163-restrict-api-egress && git pull --ff-only`
- [ ] `npm install`. No migration. Rebuild core (`npm run build --workspace=packages/core`) so the API and web pick up the new troubleshooting entry.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`), and you can sign in.
- [ ] `helm` on your PATH (`helm version`), for §3.

### Environment (app-dev, §4–§6)

- [ ] The PR is merged and its `deploy-dev` run is green, including `verify-login`.
- [ ] AWS credentials for the account (`aws sts get-caller-identity`), the Session Manager plugin (for `ecs execute-command`), and a rebuilt `portalops` (`npm run build --workspace=@portalai/devops-cli`).

### Fixtures

- [ ] **Local:** an org where you can register a custom toolpack (its tier includes custom toolpacks) and create a REST API connection.
- [ ] **app-dev:** the QA org (`e2e:auth:app-dev`), with an existing REST connection or the demo data to sync.

### Reset between runs

- [ ] Delete any toolpack or REST connection §1–§2 created (each is refused before it's written, so normally there's nothing to delete). §4–§6 change nothing.

---

## §1 — Toolpack URLs (slices 1–2)

- [ ] **Helper text.** Settings → Toolpacks → Register. The Schema, Runtime and Metadata fields each read "… Port 80 or 443 only."
- [ ] **Refused at registration.** Register with schema `https://example.com:8443/schema` and runtime `https://example.com/runtime`. Expected:
  - the dialog stays open and `FormAlert` shows "Only ports 80 and 443 are allowed; https://example.com:8443/schema uses port 8443." with code `TOOLPACK_URL_PORT_NOT_ALLOWED`;
  - the toolpack list is unchanged.
- [ ] **Each endpoint is checked.** Repeat with the port on the runtime URL only, then on the metadata URL only. Each is refused the same way, naming that URL.
- [ ] **443 is accepted.** The same URLs with `:443` (or no port) pass the port check and go on to the usual schema fetch. Locally against example.com that fetch fails with the existing schema error, not `TOOLPACK_URL_PORT_NOT_ALLOWED`.
- [ ] **Changing endpoints.** On an existing toolpack, open Edit: its Schema, Runtime and Metadata fields also read "Port 80 or 443 only." Change the schema URL to `https://example.com:8443/schema` → Save. Expected: refused with `TOOLPACK_URL_PORT_NOT_ALLOWED` in the dialog, and the stored endpoints are unchanged.

## §2 — REST connection URLs (slices 1–2)

- [ ] **Helper text.** New connector → REST API → Basics. The Base URL field reads "Port 80 or 443 only." until a field error replaces it.
- [ ] **Probe and preview refused.** Base URL `https://api.example.com:8443`, an endpoint `/users`, then run the endpoint's preview. Expected: `400 REST_API_URL_PORT_NOT_ALLOWED`, "Only ports 80 and 443 are allowed; https://api.example.com:8443 uses port 8443.", with no request sent.
- [ ] **Create refused.** Finish the wizard with that base URL. Expected: the same refusal at create; no connection appears in Connectors.
- [ ] **A stored connection on another port fails clearly.** Simulate a connection saved before the rule: in `db:studio`, set a REST connection's `connector_instances.config` → `baseUrl` to `https://api.example.com:8443`.
  - **Test it** from its page: the result is "not OK", code `REST_API_URL_BLOCKED`, message "This connection's URL uses a port other than 80 or 443, which aren't allowed."
  - **Sync it:** the sync job fails on its first attempt with that message, with no retries (the job's attempts read 1). Restore the URL afterwards.
- [ ] **Help.** Help → search "port not allowed". The troubleshooting entry "A toolpack or connection URL is refused because of its port" is in the top results.

## §3 — Helm egress `NetworkPolicy` (slice 5) — backend

- [ ] `npm run lint:helm` passes. It renders the flag off (no `NetworkPolicy`), bundled, external, IPv6-literal and bundled-issuer cases, and refuses a non-boolean flag.
- [ ] By eye:
  ```
  helm template p deploy/helm/portalai --set image.api.repository=x --set image.api.tag=t --set image.web.repository=x --set image.web.tag=t --set networkPolicy.egress.enabled=true
  ```
  shows one `NetworkPolicy` named `p-portalai-egress` with:
  - 443/80 to `0.0.0.0/0`, `::/0` and in-cluster pods;
  - DNS to `kube-system` and `169.254.20.10/32`;
  - 5432 / 6379 / 8333 to the bundled pods.
- [ ] **CNI enforcement** is the residency operator's install to prove, as noted in the README and the security review checklist. — manual

## §4 — Security-group egress on app-dev (slice 4) — backend

- [ ] **The rules are live:** `aws ec2 describe-security-groups --filters Name=tag:Name,Values=portalai-dev-ecs-sg --query 'SecurityGroups[0].IpPermissionsEgress'`. Expected: exactly four rules, with no `-1`/all-traffic rule:
  - TCP 443 and 80 to `0.0.0.0/0`;
  - TCP 5432 to the DB security group;
  - TCP 6379 to the cache security group.
- [ ] Same for `portalai-dev-bastion-sg`: TCP 443 to `0.0.0.0/0` and TCP 5432 to the DB security group only.
- [ ] **Other ports time out from a running API task:**
  ```
  aws ecs execute-command --cluster portalai-dev --task <task-id> --container api --interactive --command "node -e \"const s=require('net').connect({host:'portquiz.net',port:8080});s.setTimeout(8000,()=>{console.log('timeout');s.destroy()});s.on('connect',()=>{console.log('OPEN');s.end()});s.on('error',e=>console.log(e.code))\""
  ```
  Expected: `timeout`. The same with `port:443` prints `OPEN`.
- [ ] **HTTPS to each subprocessor from the task:** `node -e "for (const u of ['https://api.anthropic.com','https://api.tavily.com','https://api.mapbox.com','https://api.stripe.com','https://oauth2.googleapis.com','https://login.microsoftonline.com']) fetch(u).then(r=>console.log(u,r.status),e=>console.log(u,'FAIL',e.cause?.code))"`. Expected: every URL prints an HTTP status, never `FAIL`.

## §5 — The app still works on app-dev (slices 1, 4) — backend

- [ ] **Postgres:** the API log since the deploy has no connection errors, and `GET https://api-dev.portalsai.io/api/health` reports the merge's sha.
- [ ] **Redis:** jobs run. A connector sync in the QA org starts and completes (the job reaches `completed`).
- [ ] **Bastion:** `npx portalops db psql --env app-dev -- -tAc "select 1"` returns `1`.
- [ ] **E2E:** the merge's `E2E Tests` and `verify-login` are green.
- [ ] **One-off tasks** share the security group: `npx portalops jobs redispatch --env app-dev --dry-run --yes --json` exits 0.

## §6 — Records (slices 3, 6)

- [ ] The inventory result is on #1163: app-dev scanned 1, prod scanned 4, none on another port ([comment](https://github.com/EnterpriseBT/portal-ai/issues/1163#issuecomment-7396248792)).
- [ ] `docs/DEPLOYMENT_SECURITY_REVIEW.md`'s SaaS "Network egress" row no longer reads `confirm`, and records the declared rules.
- [ ] **Prod, after its release:** repeat §4 (`portalai-prod-ecs-sg`, `portalai-prod-bastion-sg`) and §5 with `--env prod --confirm-prod`, where it reads only. — manual

## §7 — Error & edge cases

- [ ] **A redirect to another port** is refused at that hop. Proven by the guard's unit tests, since a browser can't easily stage one. — backend
- [ ] **Loopback outside production.** A REST connection to a local mock at `http://localhost:4010` still works locally (the exemption), so local development is unaffected.
- [ ] **Rollback understood.** If something on another port broke, revert the `SecurityGroupEgress` blocks and redeploy; the security group reverts to allow-all at once. Nothing to run unless it happens. — manual

---

## Sign-off

- [ ] §1–§3 verified before merge, against my own running stack
- [ ] §4–§6 verified on app-dev after merge
- [ ] <date + name> — confirmed

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / connection / toolpack / task ids):
