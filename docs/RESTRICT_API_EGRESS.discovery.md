# Restrict API egress — Discovery

**Issue:** [EnterpriseBT/portal-ai#1163](https://github.com/EnterpriseBT/portal-ai/issues/1163)

**Why this exists.** The API's outbound traffic is unrestricted at the network layer. `ECSSecurityGroup` declares ingress only, so AWS's default allow-all egress applies; the bastion has no rules at all; the Helm chart ships no `NetworkPolicy`. The application layer is stronger than the network layer: every org-supplied URL goes through `guardedFetch`, which pins each connection to a checked public address. But nothing checks the **port**, so a toolpack or REST connection at `https://host:8443` works today, and a compromised process could open any socket it likes.

For SOC 2, "HTTP(S) to the internet, the database and cache inside the network, nothing else, enforced in config and code" is the evidence an auditor wants for egress. Hostname filtering can't be static because customers supply their own hosts. **This is the port layer under the existing address guard: security-group egress rules for SaaS, an opt-in `NetworkPolicy` for residency, and an app-level port rule so a refused port fails with a clear message instead of a timeout.**

## The current shape

### What the API actually connects to

The API and its BullMQ workers run in one process (`apps/api/src/index.ts`) on one ECS service. One-off tasks (CI migrate and seed, `portalops`, `portalai` org deletes) copy the service's network configuration (`packages/cli-env/src/ecs-task.ts`), so they share its security group.

| Destination | Protocol / port | Where |
|---|---|---|
| App database | TCP 5432 | `apps/api/src/db/client.ts`, `scripts/db-migrate.ts` |
| Redis (ElastiCache, TLS required) | TCP 6379, `rediss://` | `backend.yml` (`RedisTlsEndpoint`/`RedisTlsPort`), `utils/redis.util.ts`, `cache.yml` |
| Anthropic, Tavily, Mapbox, Google, Microsoft, Auth0, Stripe, GitHub, AWS SDK (S3, Secrets Manager, Marketplace), SNS cert/subscribe | HTTPS 443, fixed hosts | `services/ai.service.ts`, `services/geocoding/mapbox.ts`, `google-auth.service.ts`, `microsoft-graph.service.ts`, `auth0.service.ts`, `rebuild-dispatch.service.ts`, `routes/webhook.router.ts` |
| Fargate platform (ECR pull, Secrets injection, CloudWatch Logs) | 443 via the task ENI | through the NAT |
| Org-supplied toolpack and REST URLs | **any port** | through `guardedFetch` |

There is **no** SMTP/SES, SFTP/FTP, gRPC, raw socket, or customer-database connector (the adapters are google-sheets, microsoft-excel, rest-api and sandbox). Amazon DNS (VPC+2), the task metadata endpoint and Time Sync aren't filtered by security groups. **Nothing in the SaaS API needs a port beyond 443/80, 5432 and 6379.**

### The URL guard (`apps/api/src/utils/guarded-fetch.util.ts`)

- `assertHopAllowed` checks each hop's scheme (http/https) and IP-literal hosts; at connect time `createGuardedLookup` resolves, refuses any non-unicast address and pins the socket to the checked address. Loopback is allowed outside production; `DISABLE_OUTBOUND_URL_GUARD` turns the address check off (`environment.ts`).
- Refusals are `OutboundFetchBlockedError` with a `reason` in `OUTBOUND_BLOCK_REASONS` (`unsupported-scheme | private-address | unresolvable | redirect-refused | too-many-redirects | unreplayable-body`); `findOutboundBlock` recovers it across realms.
- **Callers:** toolpack schema/metadata fetch (`toolpack-registration.service.ts`, redirects refused), toolpack runtime `ToolService.callWebhook` (single and bulk), REST `restFetch` (`adapters/rest-api/fetch.util.ts`, up to 5 redirects). Fixed-host clients use plain `fetch`.
- **How refusals surface:** toolpacks via `blockedToApiError` (`TOOLPACK_URL_PRIVATE_HOST`, `TOOLPACK_REDIRECT_REFUSED`, else `TOOLPACK_SCHEMA_FETCH_FAILED` with `details.reason`); REST via `blockedRestRequest` → `REST_API_URL_BLOCKED` with a per-reason message (`BLOCKED_MESSAGES`), which the sync processor makes an `UnrecoverableError`; agent tools via `outboundRefusal` (`tools/webhook.tool.ts`), a typed `{error:{code,message}}` for any reason in `OUTBOUND_BLOCK_REASONS`.

### Where URLs are validated up front

| Surface | Today |
|---|---|
| Toolpack register / update | `ToolpackUrlSchema` → `validateToolpackUrl` (`packages/core/src/models/organization-toolpack.model.ts`, `utils/toolpack-url-safety.util.ts`): scheme, host, IP. Shared by web and API. Reported as `TOOLPACK_INVALID_PAYLOAD` |
| Toolpack refresh | no static re-check; fetch-time only |
| REST connector create / update | **no server-side URL validation**: the config is `z.record(...)` (`connector-instance.contract.ts`); probe-draft and preview use `z.string().url()` (`api-connector.contract.ts`) |
| REST test-connection | fetch-time only |
| Web | toolpack dialog's client Zod; REST `new URL()` (`rest-api-validation.util.ts`); both show server errors through `FormAlert` |

No agent tool creates connections or registers toolpacks; only webhook calls reach the guard.

### Infra

- `ECSSecurityGroup` (`backend.yml`): ingress 3001 from the ALB SG; **no egress rules**. Exported as `EcsSecurityGroupId`.
- DB SG (`database.yml`) and cache SG (`cache.yml`): ingress 5432 / 6379 from `VpcCidr`; exported as `DbSecurityGroupId`, `CacheSecurityGroupId`.
- Bastion (`bastion.yml`): no rules. Uses SSM (443) and port-forwards to RDS 5432 (`packages/cli-env/src/tunnel.ts`); no Redis use.
- `network.yml`: one NAT, private routes through it, **no VPC endpoints**.
- `deploy-parity.test.ts` "the network posture stays private (#1160)" pins ingress and the NAT route, not egress.

### Helm (`deploy/helm/portalai/`)

No `NetworkPolicy`. Values: `postgresql.{enabled, external.host/port}`, `redis.{enabled, external.url}`, `objectStorage.{enabled, external.endpoint}` (bundled SeaweedFS on 8333), `bundledIssuer` (Keycloak 8080), `oidc.*`. Residency overrides can name **non-443 ports**: `ANTHROPIC_BASE_URL` (a proxy), `UPLOAD_S3_ENDPOINT` (MinIO 9000), `OIDC_ISSUER`/`SSO_ISSUERS`, external Postgres/Redis. Templates are checked by `scripts/check-helm.mjs` (`npm run lint:helm`, scenario assertions) in Static Checks. README values table and an "## Egress" section exist.

### Docs

`docs/DEPLOYMENT_SECURITY_REVIEW.md` §1 egress table, §4 checklist "Network egress rules" row, SaaS "Network egress" row (`confirm`); `docs/CUSTOM_TOOLPACK_INTEGRATION.md` "URL requirements" (no port bullet); `troubleshooting.util.ts` (`{symptom, cause, fix, related?, aliases?}`, no URL-refusal entry); `help-findability.test.ts`.

## The design space

### Decision 1 — How the SaaS egress rules name the database and cache

- **A. Security-group references** (`DestinationSecurityGroupId: !ImportValue DbSecurityGroupId`, and the cache's). Precise; follows the SG if addresses change.
- **B. VPC CIDR on 5432/6379.** Simpler, no cross-stack import, but lets the task reach anything in the VPC on those ports.

| | A (SG refs) | B (CIDR) |
|---|---|---|
| Precision | exactly the DB and cache | any VPC host on the port |
| Coupling | imports two exports (exist today) | none |
| Audit story | strongest | weaker |

**Lean: A.** The exports already exist, and "only to the database security group" is what the issue asks for and what an auditor reads.

### Decision 2 — Where the app-level port rule lives

- **A. Runtime only, in `guardedFetch`** (`assertHopAllowed`, new reason `disallowed-port`). Covers every hop, redirects included, and existing connections; refusals arrive at registration only when its fetch runs.
- **B. Static only, at registration/create/update.** Clear form errors, but redirects and existing connections slip through to a network timeout.
- **C. Both:** a shared static check at the API's create/update/register/refresh paths, and the runtime reason in `guardedFetch`.

| | A | B | C |
|---|---|---|---|
| Existing connections | clear refusal | timeout | clear refusal |
| Redirect to :8443 | refused | timeout | refused |
| Form-time error | only where a fetch runs | yes | yes |
| REST create/update (no fetch today) | not caught until sync | caught | caught |

**Lean: C.** The runtime check is the guarantee; the static check gives the form a named error and closes the REST create/update gap, where nothing validates the URL today.

### Decision 3 — Which ports, and how the rule treats local development

- **A. 80 and 443 for any scheme, everywhere.** Breaks local dev and the integration suites, which run mock toolpacks and REST servers on loopback ephemeral ports.
- **B. 80 and 443, with loopback exempt outside production** — the same carve-out the address guard already makes, and `DISABLE_OUTBOUND_URL_GUARD` turning both off.
- **C. A configurable allow-list env var.** Flexible, but a knob that silently widens a security control.

**Lean: B.** It mirrors the existing guard's semantics exactly, so tests and local mocks keep working and production has one rule. An explicit default port (`https://host:443`) is allowed; `http` on 443 or `https` on 80 is allowed too, since the network rule is per port, not per scheme.

### Decision 4 — Where the static check is implemented

- **A. In core's `validateToolpackUrl`** (shared with the web). Core has no environment, so it can't apply the loopback carve-out; the web would refuse local mock URLs.
- **B. API-side, environment-aware,** one helper used by the toolpack and REST routes; the web keeps its current checks and shows the server's error.

**Lean: B.** The rule depends on the environment, which only the API knows; the web already renders server refusals through `FormAlert`.

### Decision 5 — Error codes

- **A. New codes per surface:** `TOOLPACK_URL_PORT_NOT_ALLOWED`, `REST_API_URL_PORT_NOT_ALLOWED` (400 at registration/create), and the runtime reason mapped into the existing `REST_API_URL_BLOCKED` / toolpack mappings with a port-specific message.
- **B. One generic code** for both surfaces.

**Lean: A.** It matches the house `<DOMAIN>_<FAILURE>` convention and the existing per-surface codes (`TOOLPACK_URL_NOT_HTTPS`, `REST_API_URL_BLOCKED`).

### Decision 6 — The Helm `NetworkPolicy`

- **A. Fixed rules:** TCP 443/80 to `0.0.0.0/0`, DNS to kube-system, and the bundled Postgres/Redis/SeaweedFS/Keycloak by pod selector.
- **B. A plus derived and extra rules:** external Postgres/Redis/object-storage ports derived from values where they're parseable, and an `extraEgress` list for proxies, issuers and anything else.

**Lean: B.** Residency installs routinely point at non-443 services (an Anthropic proxy, MinIO on 9000); without an escape hatch, turning the flag on would break them silently. Off by default, as the issue says.

### Decision 7 — Bastion egress

The issue lists 443 plus database and cache ports. The bastion never touches Redis (`portalops cache status` uses the ElastiCache API over HTTPS).

**Lean: 443 to the internet (SSM, package repos over HTTPS) and 5432 to the DB SG; no cache rule.** Least privilege for what it actually does.

## Tradeoff comparison

| | D1 SG refs | D2 both layers | D3 loopback exempt | D4 API-side | D5 per-surface codes | D6 derived + extra | D7 no cache |
|---|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Contract change | No | Yes (toolpack/REST URL rule) | No | No | Yes (new codes) | Values only | No |

## Recommendation

1. `ECSSecurityGroup` gets explicit egress: TCP 443 and 80 to `0.0.0.0/0`, TCP 5432 to `DbSecurityGroupId`, TCP 6379 (`RedisTlsPort`) to `CacheSecurityGroupId`. Nothing else.
2. The bastion SG gets egress TCP 443 to `0.0.0.0/0` and TCP 5432 to `DbSecurityGroupId`.
3. `guardedFetch` refuses any hop whose effective port isn't 80 or 443 with the new reason `disallowed-port`, exempting loopback outside production and honouring `DISABLE_OUTBOUND_URL_GUARD`, exactly as the address check does.
4. An API-side static check enforces the same rule at toolpack register/update/refresh and REST connector create/update/test/probe/preview, returning `400 TOOLPACK_URL_PORT_NOT_ALLOWED` / `REST_API_URL_PORT_NOT_ALLOWED` with a message naming ports 80 and 443.
5. The runtime reason maps to `REST_API_URL_BLOCKED` (unrecoverable sync failure) and to the toolpack refusal mappings, with the same port message; `outboundRefusal` covers agent webhook calls through `OUTBOUND_BLOCK_REASONS`.
6. The Helm chart gains `networkPolicy.egress.enabled` (default `false`): 443/80 out, DNS, the bundled services by selector, derived external ports, and `extraEgress`. `check-helm.mjs` asserts off renders nothing and on renders exactly that.
7. Before enforcement, an operator-run read-only inventory lists every toolpack URL and REST `baseUrl` on a non-80/443 port in app-dev and prod, recorded on #1163.
8. Docs: the security review's egress rows become recorded controls (SaaS) and a flag decision (residency); `CUSTOM_TOOLPACK_INTEGRATION.md` gains the port bullet; a troubleshooting entry covers the refusal; `deploy-parity.test.ts` pins both SGs' egress.

## Open questions

1. **Does port 80 stay open in the SG?** Nothing fixed-host uses it; only `http` REST URLs on 80 do. Lean: keep it, as the issue says; closing it would break `http://` REST connections the product allows.
2. **Should the SNS `SubscribeURL` fetch go through a guard?** It's a plain `fetch` (`webhook.router.ts`), but only after `sns-validator` verifies AWS's signature, and the URL is AWS's. Lean: leave it, and note it in the security review's §1 table; it's 443 to AWS either way.
3. **Order of rollout.** Lean: inventory first; the app rule ships before or with the SG rules, so a non-standard port fails with the named message rather than a timeout; SG rules apply on the merge's `deploy-dev`, and prod at its release.
4. **Is `ollama-ai-provider-v2` dead?** It's in `apps/api/package.json` but unimported. Lean: out of scope here; note it in the spec as a candidate for removal, since an Ollama default port (11434) would be refused.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A beyond normal: the rule is a pure function of the URL and environment; SG changes are stateful-firewall updates with no app coordination.
- **Accuracy & auditability:** Lean: the SG rules live in CloudFormation and are pinned by `deploy-parity.test.ts`; the security review records them as controls; the inventory result is recorded on the issue. That is the audit trail.
- **Failure modes:** Lean: fail closed. A non-80/443 URL is refused with a named, unrecoverable error (no retry storm); the SG drops anything else. The risk is an unlisted legitimate dependency, which the survey found none of for SaaS, and which the post-deploy smoke (subprocessors over HTTPS, DB, Redis, sync, `verify-login`) checks before prod.
- **Scale & unbounded growth:** N/A because the rule adds no state or fan-out.
- **Multi-tenancy:** Lean: one rule for every org; no per-tenant exceptions (a per-org port allow-list would be a tier feature, not this ticket).
- **Contract stability:** Lean: the port rule is a narrowing of the toolpack/REST URL contract, documented in `CUSTOM_TOOLPACK_INTEGRATION.md` with its own error codes, so a later hostname allow-list can sit beside it without changing call sites.
- **Data lifecycle:** N/A because nothing is stored.

## What this doesn't decide

- **Hostname-level egress filtering** (DNS Firewall, a forward proxy, Network Firewall): a later step if an auditor or enterprise customer asks; a static list can't cover customer hosts.
- **Browser egress** (CSP, basemaps): its own surface in the security review.
- **IPv6:** the VPC is IPv4-only.
- **Subnet/NAT topology and VPC endpoints:** unchanged (#1160); an S3 gateway endpoint is a cost/latency question, not an egress control.

## Next step

`docs/RESTRICT_API_EGRESS.spec.md` pins the surface: the SG egress rules, the `guardedFetch` reason, the static-check helper and its call sites, the new `ApiCode`s, the Helm values and template, and the docs. `docs/RESTRICT_API_EGRESS.plan.md` then slices it roughly as: (1) the port rule in `guardedFetch` plus its mappings; (2) the static check at every create/update/test path; (3) the inventory, run and recorded; (4) the SaaS security-group egress rules and their parity test; (5) the Helm `NetworkPolicy` behind its flag; (6) the docs and troubleshooting entry — each a tested commit on this branch.
