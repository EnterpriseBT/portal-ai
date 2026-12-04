# Restrict API egress — Spec

The contract for #1163: the port rule in the URL guard and at every place an org-supplied URL is accepted, the SaaS security-group egress rules, the opt-in Helm `NetworkPolicy`, the pre-enforcement inventory and the docs. Design: [`docs/RESTRICT_API_EGRESS.discovery.md`](RESTRICT_API_EGRESS.discovery.md). Issue: [#1163](https://github.com/EnterpriseBT/portal-ai/issues/1163).

## Key decisions (flag for review)

1. **Ports 80 and 443 only, for org-supplied URLs and for API/bastion egress.** Either scheme on either port; an explicit default port (`https://h:443`) is fine.
2. **Loopback is left to the address check.** The port rule doesn't apply to loopback hosts; the address check already allows them outside production and refuses them in production. `DISABLE_OUTBOUND_URL_GUARD=true` turns the port rule off with the address check. Local mocks and the integration suites keep their ephemeral ports.
3. **Two layers.** `guardedFetch` refuses at every hop (redirects and existing connections included); an API-side, environment-aware static check refuses at every create/update/test path with a `400`. Core's shared `validateToolpackUrl` is unchanged, because the rule depends on the environment.
4. **Fail closed, unrecoverable.** A refused port is never retried: REST syncs fail with `REST_API_URL_BLOCKED` (already unrecoverable); toolpack calls and agent tools get a typed refusal.
5. **Security groups name the database and cache by security group** (`DestinationSecurityGroupId`), not by CIDR. The bastion gets no cache rule: it never talks to Redis.
6. **Port 80 stays open** in the API's egress, for `http://` REST connections the product allows.
7. **Helm policy off by default**, with derived external ports and an `extraEgress` escape hatch for proxies, issuers and non-443 object stores.
8. **Rollout order:** inventory → app rule (slices 1–2, merged first or together) → security groups. A non-standard port fails with the named message, never a silent timeout.

## Scope

### In scope

- The `disallowed-port` refusal in `guardedFetch` and its mappings (REST, toolpack, agent tools).
- An `assertAllowedPort` helper and its calls at toolpack register/update/refresh and REST create/update/probe/preview/test.
- Two new `ApiCode`s.
- Egress rules on `ECSSecurityGroup` and `BastionSecurityGroup`, pinned by `deploy-parity.test.ts`.
- The Helm `networkPolicy.egress.*` values, the `NetworkPolicy` template and `check-helm.mjs` scenarios.
- A read-only inventory script.
- Docs: `DEPLOYMENT_SECURITY_REVIEW.md`, `CUSTOM_TOOLPACK_INTEGRATION.md`, `troubleshooting.util.ts`, the Helm README.

### Out of scope

- Hostname-level filtering.
- Browser egress.
- IPv6.
- Subnet/NAT/VPC-endpoint changes.
- The SNS `SubscribeURL` fetch: AWS-signed and AWS-hosted; it gets a note in §1 of the security review.
- Removing the unused `ollama-ai-provider-v2` dependency: noted for a later chore.

## Surface

### `apps/api/src/utils/guarded-fetch.util.ts`

- `OutboundBlockReason` gains `"disallowed-port"`; `OUTBOUND_BLOCK_REASONS` includes it; `describe()` gives it the message `The URL uses port <p>; only ports 80 and 443 are allowed.`
- New export:
  ```ts
  /** 80 and 443 only. `null` when allowed; the offending port otherwise. */
  export const ALLOWED_PORTS: ReadonlySet<number> = new Set([80, 443]);
  export function disallowedPort(url: URL): number | null;
  ```
  - The effective port is `Number(url.port)`, or the scheme's default when `url.port === ""` (80 for http, 443 for https).
  - Returns `null` when `environment.DISABLE_OUTBOUND_URL_GUARD` is on.
  - Returns `null` when the host is `localhost` or a loopback IP literal, **in every environment**. Loopback is left to the address check, which allows it outside production and refuses it in production as `private-address`. *Changed in slice 1:* the first draft exempted loopback only outside production, which turned production's existing `private-address` refusal of `http://localhost:<port>` into `disallowed-port` for no gain.
- `assertHopAllowed`, after the scheme check and before the address check: `const port = disallowedPort(parsed); if (port !== null) throw new OutboundFetchBlockedError("disallowed-port", raw);`. It runs on every hop, so a redirect to `:8443` is refused.

### `apps/api/src/utils/allowed-port.util.ts` (new)

```ts
/**
 * Throws `ApiError(400, code, …)` when `raw` uses a port other than 80/443,
 * with the same environment carve-outs as guardedFetch. Unparseable URLs
 * are left to the caller's existing validation.
 */
export function assertAllowedPort(raw: string, code: ApiCode): void;
```
- Message: `Only ports 80 and 443 are allowed; <url> uses port <p>.`
- `details: { url: raw, port: <p>, allowedPorts: [80, 443] }`.

### `apps/api/src/constants/api-codes.constants.ts`

- `TOOLPACK_URL_PORT_NOT_ALLOWED = "TOOLPACK_URL_PORT_NOT_ALLOWED"`, beside `TOOLPACK_URL_PRIVATE_HOST`.
- `REST_API_URL_PORT_NOT_ALLOWED = "REST_API_URL_PORT_NOT_ALLOWED"`, beside `REST_API_URL_BLOCKED`.

### Static check call sites

| Route | File | Check |
|---|---|---|
| `POST /api/toolpacks` | `routes/toolpacks.router.ts` | `assertEndpointPorts(endpoints)` (schema, runtime and metadata URLs) after the permission and entitlement checks, before the schema fetch |
| `PATCH /api/toolpacks/:id` | same | when `endpoints` is present, before the re-fetch |
| `POST /api/connector-instances` | `routes/connector-instance.router.ts` | when `config.baseUrl` is a string, after `assertCanCreate`, before the write |
| `POST …/probe-endpoint-draft`, `POST …/preview-endpoint-page` | same | on the draft's `baseUrl`, after the body parse |

*Changed in slice 2.* The first draft also listed toolpack refresh, `PATCH /api/connector-instances/:id` and test-connection:
- **PATCH** doesn't accept `config` (its schema is strict: name, status and capability flags).
- **Refresh and test-connection** act on a *stored* URL. Slice 1's runtime rule already refuses it before any request:
  - refresh: `502 TOOLPACK_URL_PORT_NOT_ALLOWED`;
  - test-connection: `200 { ok: false, code: REST_API_URL_BLOCKED }` with the port message, the shape that route already uses for every refused request.

So the rule is a `400` for a URL the user submits now, and the runtime refusal for a stored one. Each route's `@openapi` block names the code; `route-authorization.map.ts` is unchanged.

### Runtime mappings

- **REST** (`adapters/rest-api/fetch.util.ts`): `BLOCKED_MESSAGES["disallowed-port"] = "This connection's URL uses a port other than 80 or 443, which aren't allowed."` `blockedRestRequest` stays `REST_API_URL_BLOCKED`, so the sync processor's existing `UnrecoverableError` path applies.
- **Toolpacks** (`services/toolpack-registration.service.ts`, `blockedToApiError`): a `"disallowed-port"` arm returns `ApiError(502, TOOLPACK_URL_PORT_NOT_ALLOWED, "The toolpack URL <url> uses a port other than 80 or 443, which aren't allowed.", details)`.
- **Agent tools** (`tools/webhook.tool.ts`, `outboundRefusal`): no code change; the reason joins `OUTBOUND_BLOCK_REASONS`, so webhook and bulk dispatch return the typed `{error:{code,message}}`.

### `infra/cloudformation/backend.yml` — `ECSSecurityGroup`

Adding any `SecurityGroupEgress` replaces AWS's default allow-all.

```yaml
      SecurityGroupEgress:
        - { IpProtocol: tcp, FromPort: 443, ToPort: 443, CidrIp: 0.0.0.0/0, Description: "HTTPS: subprocessors, AWS APIs, org toolpack/REST URLs (#1163)" }
        - { IpProtocol: tcp, FromPort: 80,  ToPort: 80,  CidrIp: 0.0.0.0/0, Description: "HTTP: org REST URLs on http (#1163)" }
        - { IpProtocol: tcp, FromPort: 5432, ToPort: 5432, DestinationSecurityGroupId: !ImportValue {Fn::Sub: "${Environment}-DbSecurityGroupId"}, Description: "Postgres (#1163)" }
        - { IpProtocol: tcp, FromPort: <RedisTlsPort import>, ToPort: <same>, DestinationSecurityGroupId: !ImportValue {Fn::Sub: "${Environment}-CacheSecurityGroupId"}, Description: "Redis TLS (#1163)" }
```

The Redis port is `!ImportValue ${Environment}-RedisTlsPort`, the same import the task's `REDIS_URL` already uses. Amazon DNS, the task metadata endpoint and Time Sync aren't filtered by security groups.

### `infra/cloudformation/bastion.yml` — `BastionSecurityGroup`

`SecurityGroupEgress`: TCP 443 to `0.0.0.0/0` (SSM, package repos over HTTPS); TCP 5432 to `${Environment}-DbSecurityGroupId`. *Changed in slice 4:* the `GroupDescription` stays as it is, because changing a security group's description makes CloudFormation replace the group.

### Helm: `deploy/helm/portalai/values.yaml` and `templates/networkpolicy-egress.yaml` (new)

```yaml
networkPolicy:
  egress:
    enabled: false       # #1163: opt-in; decided per install in the security review checklist
    dnsNamespace: kube-system
    extraEgress: []      # extra NetworkPolicy egress rules, verbatim (proxies, issuers, MinIO on 9000)
```

When enabled, one `NetworkPolicy` with `policyTypes: [Egress]` selects the pods of components `api`, `migrate`, `seed` and `upgrade` (`portalai.selectorLabels` plus `app.kubernetes.io/component In […]`). Its rules:

1. TCP 443 and 80 to `ipBlock: 0.0.0.0/0`.
2. UDP/TCP 53 to pods in `namespaceSelector: kubernetes.io/metadata.name: <dnsNamespace>`.
3. Bundled services, each only when enabled:
   - `postgresql`: 5432;
   - `redis`: 6379;
   - `object-storage`: 8333;
   - `keycloak`: 8080.

   Each goes to `podSelector` with its component label.
4. External services:
   - `postgresql.external.port` when `postgresql.enabled=false`;
   - the port parsed from `redis.external.url` (default 6379; 6380 not assumed) when `redis.enabled=false`;
   - the port of `objectStorage.external.endpoint` when it names one.

   Each goes to `ipBlock: 0.0.0.0/0` on that port.
5. `extraEgress` items, appended verbatim.

### `apps/api/src/scripts/inventory-outbound-ports.ts` (new)

*As built (slice 3):* its own small port parser with production semantics, not `disallowedPort`, so a standalone read-only script doesn't load the API's environment module. It reads rows from `DATABASE_URL`, or as JSON on stdin from `portalops db psql` (`--print-sql` gives the query), since the AWS databases are reached through the bastion.

A read-only script that prints `{orgId, kind: "toolpack"|"rest", id, url, port}` (no names) for every `organization_toolpacks.url` and REST `connector_instances.config->>'baseUrl'` whose effective port isn't 80/443, excluding soft-deleted rows. It's run against app-dev and prod by the operator; the output, with ids only and no org names, is recorded on #1163 before the SG rules merge.

### Docs

- **`docs/DEPLOYMENT_SECURITY_REVIEW.md`:**
  - **SaaS "Network egress" row:** records the SG rules as a control (443/80 out, DB and cache by SG, nothing else; bastion 443 + DB), plus the app-level port rule; no `confirm`.
  - **§4 "Network egress rules" checklist row:** asks for the `networkPolicy.egress.enabled` decision and any `extraEgress`.
  - **§1:** notes the SNS subscribe fetch.
- **`docs/CUSTOM_TOOLPACK_INTEGRATION.md` "URL requirements":** a **Port** bullet: 80 or 443 only, refused at registration with `TOOLPACK_URL_PORT_NOT_ALLOWED` and at call time.
- **`packages/core/src/content/troubleshooting.util.ts`:** a new entry.
  - **symptom:** "A toolpack or connection URL is refused because of its port".
  - **cause:** only ports 80 and 443 are allowed.
  - **fix:** serve the endpoint on 443 (or 80 for http), e.g. behind a reverse proxy.
  - **aliases:** "port not allowed", "8443", "custom port".
- **`deploy/helm/portalai/README.md`:** values rows for `networkPolicy.egress.*`, and the "## Egress" section describes the policy.

## Migration / Seed

None: no schema change.

## TDD test plan

- **api:** `cd apps/api && npm run test:unit`, `npm run test:integration`.
- **devops-cli:** `cd packages/devops-cli && npm run test:unit`.
- **core:** `cd packages/core && npm run test:unit`.
- **Helm:** `npm run lint:helm` at the root.

### api — `src/__tests__/utils/guarded-fetch.util.test.ts`

1. `disallowedPort`:
   - `https://h:8443` → 8443;
   - `https://h`, `https://h:443`, `http://h:80`, `http://h:443`, `https://h:80` → null.
2. Loopback carve-out: `http://localhost:4010`, `http://127.0.0.1:4010` and `http://[::1]:4010` → null in every environment; production still refuses loopback as `private-address` (existing test).
3. `DISABLE_OUTBOUND_URL_GUARD` → null for any port.
4. `guardedFetch` refuses `https://example.test:8443` with reason `disallowed-port` before any connection.
5. A redirect to `:8443` is refused at that hop.
6. `OUTBOUND_BLOCK_REASONS` contains `disallowed-port`, and `findOutboundBlock` recovers it from the message tag.

### api — `src/__tests__/utils/allowed-port.util.test.ts`

7. Throws `400` with the given code, the message naming the port, and `details.allowedPorts`.
8. Passes 80/443 and the carve-outs; leaves unparseable input alone.

### api — mappings (unit)

9. `blockedRestRequest` with `disallowed-port` → `REST_API_URL_BLOCKED`, the port message.
10. `blockedToApiError` with `disallowed-port` → `502 TOOLPACK_URL_PORT_NOT_ALLOWED`.
11. `outboundRefusal` returns the typed result for a `disallowed-port` `ApiError`.

### api — integration (`src/__tests__/__integration__/routes/`)

12. `toolpacks.router`: register with a schema, runtime or metadata URL at `https://h:8443` → `400 TOOLPACK_URL_PORT_NOT_ALLOWED`, nothing fetched or stored. PATCH to that URL → 400. Refresh of a stored `:8443` URL → `502 TOOLPACK_URL_PORT_NOT_ALLOWED`, nothing fetched.
13. `connector-instance.router`: create a REST instance with `baseUrl` `https://h:8443` → `400 REST_API_URL_PORT_NOT_ALLOWED`, nothing stored. probe-draft and preview → 400, nothing fetched. test-connection on a stored `:8443` instance → `200 { ok: false, code: REST_API_URL_BLOCKED }` naming the port, nothing fetched.
14. The same URLs on 443 pass the port check: they reach the existing behaviour, a mocked fetch.
15. A REST sync on a stored `:8443` instance fails unrecoverable with `REST_API_URL_BLOCKED` and the port message (no retry).

### devops-cli — `src/__tests__/deploy-parity.test.ts`

16. `ECSSecurityGroup` egress is exactly the four rules: 443 and 80 to `0.0.0.0/0`, 5432 to the DB SG import, the Redis TLS port import to the cache SG import. Nothing else.
17. `BastionSecurityGroup` egress is exactly 443 to `0.0.0.0/0` and 5432 to the DB SG import.
18. Every `AWS::EC2::SecurityGroup` across `infra/cloudformation/*.yml` either declares `SecurityGroupEgress` or is in an exemption list with a reason, so a new SG can't inherit allow-all unnoticed. Exempt today:
    - `DBSecurityGroup` and `CacheSecurityGroup`: managed services that don't originate connections;
    - `ALBSecurityGroup`: it only forwards to its targets, and tightening it is a separate change.

### Helm — `scripts/check-helm.mjs` scenarios

19. Default values render no `NetworkPolicy`.
20. `networkPolicy.egress.enabled=true` with the bundled services renders one policy with exactly: 443/80 to `0.0.0.0/0`, DNS 53 UDP/TCP to `kube-system`, and 5432/6379/8333/8080 to the bundled component selectors.
21. Enabled with external Postgres (port 6543), external `rediss://r:6380` and an external object store at `:9000` renders those ports instead of the bundled selectors.
22. `extraEgress` items appear verbatim.

### core — `src/__tests__/content/help-findability.test.ts`

23. "my toolpack url port isn't allowed" finds the new troubleshooting entry.

**Totals ≈ 23 cases** (several `it.each`); the inventory script is exercised by running it (its query is the same predicate as test 1).

## Acceptance criteria

- [ ] From a running API task (`ecs execute-command`), a TCP connection to an internet host on any port other than 80/443 times out, while HTTPS to each subprocessor in the baseline succeeds.
- [ ] The API reaches Postgres and Redis, and `portalops db psql` through the bastion works, in app-dev and prod.
- [ ] Registering a toolpack, or creating, updating or testing a REST connection, at `https://host:8443` is refused with a `400` naming ports 80 and 443. The same URL on 443 is accepted.
- [ ] An existing connection on a non-80/443 port fails its next sync or call with that message, not a timeout, and isn't retried.
- [ ] E2E, `verify-login` and a connector sync are green after deploy in both envs.
- [ ] `helm template` with the flag off renders no `NetworkPolicy`; with it on, exactly the documented rules.
- [ ] The SaaS baseline's network-egress row no longer reads `confirm`.
- [ ] The inventory result is recorded on #1163 before the SG rules merge.

## Risks & rollback

- **An unlisted legitimate dependency on another port** fails closed: the call times out.
  - **Detection:** the post-merge app-dev smoke (subprocessors, DB, Redis, sync, `verify-login`, a portalops tunnel) before the prod release.
  - **Rollback:** revert the `SecurityGroupEgress` blocks and redeploy; the stateful firewall restores at once.
- **An org on a non-standard port.** The inventory finds it first; the app rule ships before the SG rules, so its failure names the cause.
- **Local dev and tests:** the loopback and `DISABLE_OUTBOUND_URL_GUARD` carve-outs keep mocks working; tests 2–3 pin them.
- **Residency installs turning the flag on without listing their proxies** are documented in the README and the review checklist; `extraEgress` is the fix.
- **One-off tasks** share the ECS SG and need only DB, Redis and HTTPS, all of which are allowed.

## Files touched

- **Edit:**
  - `apps/api/src/utils/guarded-fetch.util.ts`;
  - `apps/api/src/adapters/rest-api/fetch.util.ts`;
  - `apps/api/src/services/toolpack-registration.service.ts`;
  - `apps/api/src/routes/toolpacks.router.ts`;
  - `apps/api/src/routes/connector-instance.router.ts`;
  - `apps/api/src/constants/api-codes.constants.ts`;
  - `infra/cloudformation/backend.yml`, `bastion.yml`;
  - `deploy/helm/portalai/values.yaml`, `README.md`;
  - `scripts/check-helm.mjs`;
  - `packages/devops-cli/src/__tests__/deploy-parity.test.ts`;
  - `packages/core/src/content/troubleshooting.util.ts`;
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md`, `docs/CUSTOM_TOOLPACK_INTEGRATION.md`;
  - the api tests named above.
- **New:**
  - `apps/api/src/utils/allowed-port.util.ts`;
  - `apps/api/src/scripts/inventory-outbound-ports.ts`;
  - `deploy/helm/portalai/templates/networkpolicy-egress.yaml`;
  - `release-notes/unreleased/1163-restrict-api-egress.md` (`kind: update`: org URLs must use port 80 or 443).

## Next step

`docs/RESTRICT_API_EGRESS.plan.md` slices this into about six TDD commits on this branch, in rollout order:
1. the `disallowed-port` reason in `guardedFetch` and its runtime mappings;
2. the static check at every create/update/test path, with the codes and the release note;
3. the inventory script, run in both envs and recorded;
4. the security-group egress rules and their parity guard;
5. the Helm `NetworkPolicy` behind its flag;
6. the docs and troubleshooting entry.
