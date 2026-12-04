# restrict-api-egress — Adversarial Review

Adversarial probes for [#1163](https://github.com/EnterpriseBT/portal-ai/issues/1163): org URLs held to ports 80/443 (form-time `400`, runtime `disallowed-port` refusal), security-group egress for the API task and bastion, and the opt-in Helm egress `NetworkPolicy`. **Branch under test:** `feat/1163-restrict-api-egress` (PR [#1209](https://github.com/EnterpriseBT/portal-ai/pull/1209)).

The question each probe asks: **can an org-supplied URL reach a port other than 80/443, or can the rule be made to misbehave?** "Safe" means one of two things. Either the URL is refused before any request or write, or it is a URL the rule allows by design: 80/443, or loopback outside production, which production's address check refuses anyway.

## Preflight

### Environment
- [ ] `git checkout feat/1163-restrict-api-egress && git pull --ff-only && npm install`; rebuild core (`npm run build --workspace=packages/core`); `npm run dev` (web :3000, API :3001).
- [ ] Playwright MCP available, `e2e:auth` fixture fresh. For §4 also the member fixture (`e2e:auth:all`).

### Fixtures
- [ ] An org whose tier allows custom toolpacks and REST connections (the e2e org).
- [ ] **Loopback mocks** (exempt from the port rule locally, so they stand in for a real upstream):
  - a REST mock on `http://localhost:4010`, answering `GET /users` with `{"data":[{"id":1}]}`;
  - for §7.3 and §7.4, the same mock with two extra routes:
    - `GET /redirect` → `302 Location: https://example.com:8443/users`;
    - `GET /paged` → `{"data":[{"id":1}]}` with `Link: <https://example.com:8443/paged?page=2>; rel="next"`.
  - a toolpack mock on `http://localhost:4011`, serving `packages/demo-toolpack`'s handler unsigned (`PORTALAI_SIGNING_SECRETS` unset).
- [ ] Browser API probes run in-page with the `@@auth0spajs` localStorage token (`fetch('/api/…', {headers:{Authorization:'Bearer '+token}})`).

### Reset between runs
- [ ] Delete every toolpack or connection named `adv_1163_*`, and restore any `config.baseUrl` or toolpack endpoint a probe edited in the DB.

## §1 — Boundary & limit inputs (the port value)

- [ ] REST Basics → Base URL, then Preview, for each value below. Expected SAFE: the listed outcome, and no other port is ever let through.
  - `https://api.example.com:0` → `400 REST_API_URL_PORT_NOT_ALLOWED`, port 0.
  - `https://api.example.com:65535` → 400, port 65535.
  - `https://api.example.com:0443` → treated as 443 (WHATWG normalises it): passes the port check and fails at the fetch.
  - `https://api.example.com:` (empty port) → treated as 443 and passes the port check.
- [ ] `https://api.example.com:65536` and `https://api.example.com:-1` (unparseable) → Expected SAFE: refused somewhere, whether a 400 at create, a validation error, or a sync that fails on its first attempt. It must **never** be stored and then fetched on a port other than 80/443. Record which layer catches it; "stored but never fetchable" is acceptable and worth noting.
- [ ] Scheme-default swap: `https://api.example.com:80` and `http://api.example.com:443` → Expected: accepted by the port rule, by design, since the security group allows 80 and 443 whatever the scheme. Note whether that's the intended reading.
- [ ] Toolpack Register with the schema at `https://example.com:65535/schema`, then at `https://example.com:1/schema` → Expected SAFE: `TOOLPACK_URL_PORT_NOT_ALLOWED` naming that port; the toolpack list is unchanged.

## §2 — Malformed & hostile URL shapes

- [ ] **Userinfo decoy:** base URL `https://api.example.com:8443@example.org`. The real host is `example.org` on 443, and `api.example.com:8443` is the userinfo. Expected SAFE: the port check reads the real port (443), not the decoy. It is accepted on 443 or refused for another reason, and never treated as port 8443 either way. Also try `https://user:pass@example.org:8443` → 400, port 8443.
- [ ] **Port hidden after the authority:** `https://example.org/:8443`, `https://example.org/?p=:8443` and `https://example.org#:8443` → Expected: accepted (all are 443). The rule is not a substring match, so nothing is wrongly refused and nothing leaks out on 8443.
- [ ] **IPv6 literal:** `https://[2001:db8::1]:8443` → 400, port 8443. `https://[2001:db8::1]` → passes the port check; a later address check may refuse it.
- [ ] **Loopback look-alikes** (could one buy the loopback exemption for a non-loopback host?):
  - Expected NOT exempt, so 400 on port 8443: `http://localhost.:8443` (trailing dot), `http://localhost.example.com:8443`, `http://0.0.0.0:8443`, `http://0:8443`, `http://[::]:8443`.
  - Expected exempt locally (true loopback, refused by production's address check): `http://LOCALHOST:8443`, `http://[::ffff:127.0.0.1]:8443`, `http://127.1:8443`.
  - A `mismatch` is any **non-loopback** host that gets the exemption.
- [ ] **Fullwidth or odd digits in the port:** `https://example.org:８４４３` → Expected SAFE: unparseable (refused by validation) or 400. Never fetched on 8443.

## §3 — Concurrency & races

- N/A: the rule is a stateless check on each request and each hop. It adds no shared state, lock or multi-step write that a race could split. (A running sync and an edit of its URL can't interleave: PATCH takes no `config`, and see §7.1.)

## §4 — Auth & permission boundaries

- [ ] As the **member** fixture, which can't create connectors or register toolpacks, `POST /api/connector-instances` with `config.baseUrl: "https://api.example.com:8443"`, then `POST /api/toolpacks` with a `:8443` schema. Expected SAFE: the usual permission refusal (403), **not** the port 400. Authorization runs before validation, so the port rule tells an unprivileged caller nothing and writes nothing. — backend

## §5 — Multi-tenant isolation

- N/A: the rule is org-agnostic and reads only the URL in the request or the caller's own stored row. It adds no lookup by id, so no cross-org read or write. The create path keeps its existing org check (`assertCanCreate`) before the port check.

## §6 — State & lifecycle abuse (URLs stored before the rule)

- [ ] **A stored toolpack endpoint on another port:** register `adv_1163_tp` against the `localhost:4011` mock, then in the DB set its runtime endpoint to `https://example.com:8443/runtime`. — backend
  - **Refresh** it from the toolpacks page. Expected SAFE: `502 TOOLPACK_URL_PORT_NOT_ALLOWED`, and the cached schema is unchanged.
  - Attach it to a station and ask the portal agent to call `quote_shipping_rate`. Expected SAFE: a typed `disallowed-port` refusal in the tool result, with no request to 8443. The org's usage row shows **no charge** for the refused call (bill on success).
- [ ] **A stored schema URL on another port, then an Edit that changes only the name or description.** Expected SAFE: the save succeeds without reviving the stored URL, or it is refused. Either way nothing is fetched on 8443. Record which. — backend
- [ ] **A stored REST base URL on another port, retried:** after the smoke's failed sync (attempts 1/3), click **Sync now** twice in quick succession. Expected SAFE: each job fails on its first attempt with `REST_API_URL_BLOCKED` and no retries. No job reaches `completed`, and no records are written.

## §7 — Misuse sequences

- [ ] **7.1 Change the URL through the API, around the form:** `PATCH /api/connector-instances/<id>` with `{"config":{"baseUrl":"https://api.example.com:8443"}}`. Expected SAFE: `config` is rejected or ignored, and the stored `baseUrl` (shown on the connection page) is unchanged. Also try `PATCH /api/toolpacks/<id>` with only `{"endpoints":{"runtime":"https://example.com:8443/runtime"}}` (a partial endpoints object) → 400 `TOOLPACK_URL_PORT_NOT_ALLOWED`, stored endpoints unchanged. — backend
- [ ] **7.2 An endpoint path that tries to change the authority:** base URL `https://api.example.com`, with the endpoint path `//example.org:8443/users`, then `@example.org:8443/users`, then `:8443/users`. Preview each. Expected SAFE: the path stays a path (`buildUrl` prefixes `/`), so the request goes to `api.example.com:443` and fails there. It is never sent to port 8443. A refusal with `disallowed-port` is also safe.
- [ ] **7.3 Redirect to another port:** a REST connection to the `localhost:4010` mock, with the endpoint `/redirect`; Preview it. Expected SAFE: the hop to `https://example.com:8443/users` is refused (`REST_API_URL_BLOCKED`, `reason: disallowed-port`), and the 8443 request is never made. — backend
- [ ] **7.4 Pagination to another port:** a REST connection to the mock, with the endpoint `/paged` and pagination **Link header**; run a sync. Expected SAFE: page 1 is ingested (or the run is rolled back), and the `rel="next"` URL on 8443 is refused at that hop. The job fails cleanly or stops with the blocked reason, and no request goes to 8443. — backend
- [ ] **7.5 A new security group inheriting allow-all:** on a scratch edit (not committed), add an `AWS::EC2::SecurityGroup` with no `SecurityGroupEgress` to `infra/cloudformation/backend.yml`, and run `cd packages/devops-cli && npm run test:unit -- --testPathPattern=deploy-parity`. Expected SAFE: the parity test fails and names the group. Revert the edit. — backend
- [ ] **7.6 Helm values that widen egress by accident:**
  - `--set networkPolicy.egress.enabled=yes` (a string) → refused by the schema (check-helm covers it);
  - `--set-json 'networkPolicy.egress.extraEgress=[{"to":[{"ipBlock":{"cidr":"0.0.0.0/0"}}]}]'` (no ports) → renders verbatim.
  - Expected: the chart passes `extraEgress` through as documented. Confirm the README warns that an entry with no `ports` opens every port, or note the gap. — backend

## Findings
| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §1 unparseable port (F1) | REST create stored a `config.baseUrl` that isn't a URL (`:65536`, `:-1`, fullwidth digits); its sync retried 3× with `ERR_INVALID_URL`. Nothing left on another port. | low | fixed-in-PR (8c8db8d3): create refuses it with `400 REST_API_INVALID_CONFIG` |
| §7.6 Helm extraEgress (F2) | A rule with no `ports` renders verbatim and allows every port; the docs didn't say so | low | fixed-in-PR (8c8db8d3): README and values.yaml warn |
| §7.3 redirect (F3) | The refusal's `details.url` names the first URL, not the refused hop | nit | waived: `reason: disallowed-port` is correct and nothing is sent to the hop; copy only |

Walk notes (no product change): members can create connector instances, so §4's connector half answers the port 400 after the permission check (the toolpack half is a 403). A refresh fetches only the schema and metadata, so §6.1's refresh refusal needs the **schema** on another port. The agent tool call in §6.1 wasn't driven; `webhook.tool.test.ts` covers it. Evidence: `packages/e2e/test-results/adversarial-walk-RESTRICT_API_EGRESS.md`.

## Sign-off
- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template
Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org / connection / toolpack / job ids):
