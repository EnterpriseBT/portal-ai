# Allow-listed private hosts — Spec

**Issue:** [EnterpriseBT/portal-ai#1275](https://github.com/EnterpriseBT/portal-ai/issues/1275) · **Discovery:** `docs/PRIVATE_HOST_ALLOWLIST.discovery.md` · **PR:** #1364

This spec pins the contract for `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, an operator list of the private hosts and ranges, with ports, that REST connections and webhook toolpacks may reach through the outbound guard (#931). It covers:
- the entry grammar and its parser;
- the guard's matching rules and the always-refused set;
- the form-time port checks, the narrowed core check and the refusal copy;
- the Helm value and NetworkPolicy rendering;
- removing `DISABLE_OUTBOUND_URL_GUARD`.

## Key decisions (flag for review)

1. **The configuration is the instruction.** The list applies on any install that sets it. Deploy mode plays no part; the hosted service leaves it unset.
2. **Entries name a hostname (exact, case-insensitive) or an address range, with an optional port.** No port means 80 and 443, and `*` means any port.
3. **A hop is allowed by matching host, port and address together.** A non-80/443 port opens only for entries that name it.
4. **The always-refused set wins over every entry.** It is `169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254/128` and `100.100.100.200/32`.
5. **An entry must lie inside private space:**
   - RFC1918: `10/8`, `172.16/12`, `192.168/16`;
   - CGNAT: `100.64/10`;
   - ULA: `fc00::/7`, with a prefix of at least `/32`.

   Anything else refuses boot. For IPv4, being inside private space already rules out anything wider than its block, so `172.16.0.0/12` is accepted.
6. **`DISABLE_OUTBOUND_URL_GUARD` is deleted outright.** There's no replacement path and no boot refusal, since no install sets it.
7. **Core's toolpack URL check narrows to what's always refused.** Private literals are decided by the guarded registration fetch, which answers with the same `TOOLPACK_URL_PRIVATE_HOST`.
8. **The refusal hint shows on every install:** "Whoever runs this install can allow this host."
9. **Certificates from a private CA are covered in docs only** (`NODE_EXTRA_CA_CERTS`). Exploration is #1365.

## Scope

### In scope

The parser and boot refusal, the guard's matching, the form-time ports, the core check, the copy, Helm (value, NetworkPolicy, a `config` refusal), the docs, and removing the flag.

### Out of scope

- A per-org list.
- Wildcard hostnames.
- Code support for a customer CA.
- Guarding operator AI endpoints.
- Redirect-policy changes.
- Changing the https rule for toolpacks, or the http rule for REST connections.

## Surface

### `apps/api/src/config/outbound-allowlist.config.ts` (new)

```ts
export type AllowedPorts = "default" | "any" | number; // default = 80 and 443
export type PrivateHostEntry =
  | { kind: "host"; host: string; ports: AllowedPorts; raw: string }
  | { kind: "range"; range: [ipaddr.IPv4 | ipaddr.IPv6, number]; ports: AllowedPorts; raw: string };

export const MAX_PRIVATE_HOST_ENTRIES = 256;
export const ALWAYS_REFUSED: readonly string[] =
  ["169.254.0.0/16", "fe80::/10", "fd00:ec2::254/128", "100.100.100.200/32"];

export class OutboundAllowlistConfigError extends Error {} // name "OutboundAllowlistConfigError"

/** Parse OUTBOUND_ALLOWED_PRIVATE_HOSTS; unset or blank → []. Throws OutboundAllowlistConfigError naming the entry. */
export function parseAllowedPrivateHosts(raw: string | undefined): readonly PrivateHostEntry[];

/** Is `ip` in the always-refused set? (ipaddr.process first, so a mapped form is caught.) */
export function isAlwaysRefused(ip: string): boolean;

/** The entries whose host and port could allow `host:port` (address not yet known). */
export function candidateEntries(host: string, port: number, entries: readonly PrivateHostEntry[]): readonly PrivateHostEntry[];

export const OutboundAllowlist = { entries(): readonly PrivateHostEntry[] }; // parses environment.OUTBOUND_ALLOWED_PRIVATE_HOSTS, memoized by raw value
```

**Grammar.** The value is a comma-separated list. Each entry is trimmed, and an empty segment is an error. An entry takes one of these forms:

| Entry | Port |
|---|---|
| `<hostname>` | 80, 443 |
| `<hostname>:<port>` | that port only |
| `<hostname>:*` | any port |
| `<ipv4>[/<prefix>]`, `<ipv4>[/<prefix>]:<port>`, `<ipv4>[/<prefix>]:*` | as above |
| `[<ipv6>[/<prefix>]]`, `[<ipv6>[/<prefix>]]:<port>`, `[<ipv6>[/<prefix>]]:*` | as above (brackets required) |

- A bare address means `/32` or `/128`.
- A port must be an integer from 1 to 65535.
- A hostname is lower-cased, with a trailing dot dropped. It must be DNS labels (`[a-z0-9-]`, 1–63 characters each, no leading or trailing `-`), must not be `localhost`, and must not be an IP address.

**Errors.** Each message names the entry:
- unparseable;
- an empty segment;
- a port out of range;
- `localhost`;
- a range outside private space (rule 5);
- an IPv6 prefix under `/32`;
- more than 256 entries.

**Candidate rule.** `candidateEntries(host, port)` returns the entries whose ports allow `port`: `default` allows 80 and 443, `any` allows every port, and a number allows only that port. Of those, a host entry must have `entry.host === host`. A range entry qualifies for any hostname, and for an IP literal only when the literal is inside its range.

### `apps/api/src/environment.ts`

- Add `OUTBOUND_ALLOWED_PRIVATE_HOSTS: process.env.OUTBOUND_ALLOWED_PRIVATE_HOSTS`.
- Delete `DISABLE_OUTBOUND_URL_GUARD` and its comment.

### `apps/api/src/constants/api-codes.constants.ts`

Add `OUTBOUND_ALLOWLIST_CONFIG_INVALID`, a boot-time guard (#1275) for an unparseable or out-of-bounds `OUTBOUND_ALLOWED_PRIVATE_HOSTS`. It's logged at fatal, and the process exits non-zero.

### `apps/api/src/index.ts`

After the connector-types block, add a block that calls `OutboundAllowlist.entries()`:
- on success, log `info { outboundAllowedPrivateHosts: entries.map(e => e.raw) }`, "Outbound private-host allow-list resolved";
- on failure, log `fatal { err, code: OUTBOUND_ALLOWLIST_CONFIG_INVALID }`, "… refusing to start", then `process.exit(1)`.

### `apps/api/src/utils/guarded-fetch.util.ts`

- **`disallowedPort(url)`** loses the flag check.
  - It returns `null` for 80 or 443, for loopback (unchanged), or when `candidateEntries(host, port, OutboundAllowlist.entries())` is non-empty.
  - Otherwise it returns the port.
  - Its message becomes `${url} uses port ${port}, which isn't allowed`.
- **`assertHopAllowed(raw)`** works out `port` and `candidates`, then:
  - checks scheme and port as today, using the candidates;
  - for an IP-literal host, refuses `private-address` when the literal is always-refused, or when it is neither allowed by `isAllowedIp` nor inside a candidate range;
  - returns `candidates` so `guardedFetch` can pick the dispatcher.
- **`createGuardedLookup(resolve, allowLoopback, policy?)`** takes a new optional third parameter, `policy?: { candidates: readonly PrivateHostEntry[]; port: number; host: string }`.
  - Without it, behaviour is exactly today's.
  - With it, each address must pass these rules in order. The first rule that applies decides:
    1. `isAlwaysRefused` → refused with `private-address`.
    2. Loopback with `allowLoopback()` → allowed (unchanged).
    3. A host candidate matched the hostname → allowed.
    4. Inside a range candidate → allowed.
    5. `range() === "unicast"` and the port is 80 or 443 → allowed.
    6. Unicast on another port → refused with `disallowed-port`.
    7. Otherwise → refused with `private-address`.
  - An IPv4-mapped IPv6 address matches no entry and stays refused.
  - When an entry allows a non-unicast address, the lookup logs `logger.debug({ host, entry: entry.raw })`, "Outbound request allowed by a private-host entry". It never logs the resolved address.
- **`guardedFetch`** keeps its signature. Per hop, it uses `guardedAgent()` (unchanged) when there are no candidates, and `allowlistAgent(candidates)` otherwise. The `dispatcher` no longer checks the flag.
- **`allowlistAgent(candidates, host, port)`** is internal. Its lookup closes over all three, so it's memoized in a `Map` keyed by the candidates' `raw` values, the host and the port. The cache is capped at 512 agents, evicting and closing the oldest. With an empty list it's never used.
- **`isAllowedIp`** is unchanged.

### `apps/api/src/utils/allowed-port.util.ts`

- `assertAllowedPort` is unchanged in shape; it now honours entries through `disallowedPort`.
- The message becomes `Port ${port} isn't allowed for ${raw}. Whoever runs this install can allow this host.`
- The details become `{ url, port }`. `allowedPorts` is dropped because it's no longer a fixed list.

### Refusal copy (hint appended on every install)

Each of these messages gets " Whoever runs this install can allow this host." added at the end:

| Where | Messages |
|---|---|
| `adapters/rest-api/fetch.util.ts` `BLOCKED_MESSAGES` | `private-address`, and `disallowed-port` (now "This connection's URL uses a port that isn't allowed.") |
| `services/toolpack-registration.service.ts` `blockedToApiError` | `TOOLPACK_URL_PRIVATE_HOST`, and `TOOLPACK_URL_PORT_NOT_ALLOWED` (now "uses a port that isn't allowed.") |

The webhook tool result inherits it through `outboundRefusal`. Codes and HTTP statuses don't change.

### `packages/core/src/utils/toolpack-url-safety.util.ts`

`validateToolpackUrl` changes only its IP-literal branch. A literal is refused with `TOOLPACK_URL_PRIVATE_HOST` ("IP ${host} can't be reached") when, after `ipaddr.process`, its range is one of:
- `loopback`, `linkLocal`, `unspecified`, `multicast`, `broadcast` or `reserved`;
- inside `100.100.100.200/32` or `fd00:ec2::254/128`.

The localhost rule outside production is unchanged.

Private, CGNAT and ULA literals now pass here. The registration fetch decides them, and refuses a literal with no matching entry as `502 TOOLPACK_URL_PRIVATE_HOST`.

### Helm (`deploy/helm/portalai`)

- **`values.yaml`:** add `outbound: { allowedPrivateHosts: [] }`, with a comment giving the grammar, the always-refused set, and the multi-tenant note.
- **`values.schema.json`:** `outbound.allowedPrivateHosts` is an array of non-empty strings.
- **`_env.tpl`:** when the list is non-empty, render `OUTBOUND_ALLOWED_PRIVATE_HOSTS: <entries joined by ",">` into the config and hook ConfigMaps.
- **`_helpers.tpl` `portalai.assertOutboundConfig`:** fails the render when `config.OUTBOUND_ALLOWED_PRIVATE_HOSTS` is set, with "set outbound.allowedPrivateHosts, not config.OUTBOUND_ALLOWED_PRIVATE_HOSTS". This keeps one source, so the NetworkPolicy can't disagree with the list.
- **`networkpolicy-egress.yaml`:** when enabled, add an egress rule for each range entry whose port is a number other than 80 or 443, or `*`.
  - The rule is `to: [{ipBlock: {cidr}}]`, with `ports: [{protocol: TCP, port}]` for a numbered port and no `ports` for `*`.
  - A bare address renders as `/32` or `/128`.
  - Host entries on other ports render nothing; the README directs them to `extraEgress`.

### Docs

- **Helm README:** the values table row; *Egress* (rewrite the 80/443 bullet at `:610-617`); a private-CA paragraph (`NODE_EXTRA_CA_CERTS`, #1365); and the note that a list on a multi-tenant install opens the hosts to every org.
- **`docs/DEPLOYMENT_SECURITY_REVIEW.md`:** §1 rows 20–21 and the residency checklist row `:93`.
- **`apps/api/.env.example`:** replace the flag block (`:474-479`) with the new variable.
- **`apps/api/README.md`:** replace the `:69` row.
- **`docs/LOCAL_DEVELOPMENT.md`:** fix the `:109` sentence.
- **`__tests__/subprocessor-egress-parity.test.ts`:** remove the flag; add `OUTBOUND_ALLOWED_PRIVATE_HOSTS` to `INTERNAL`. It only widens where the connectors may reach, and reaches nothing itself.
- **Release note:** `release-notes/unreleased/1275-private-host-allowlist.md`, `kind: feature`. Text: "On a self-hosted install, REST API connections and custom tools can reach the internal services the install allows."

No migration and no seed. Nothing is stored.

## TDD test plan

Run from each package with `npm run test:unit` / `npm run test:integration`, and from the root with `npm run lint:helm`.

### API unit

**`__tests__/config/outbound-allowlist.config.test.ts` (new, ≈ 24 cases)**
- Unset and blank give `[]`.
- Each grammar form parses: host, host:port, host:*, v4, v4/prefix, v4:port, [v6/prefix]:*, and a bare v4 as /32.
- Hostnames are lower-cased and a trailing dot is dropped.
- Refused, each naming the entry:
  - an empty segment;
  - port 0 and port 65536;
  - `localhost`;
  - a public range `8.8.8.0/24`;
  - `0.0.0.0/0`;
  - `169.254.0.0/16`;
  - an IPv6 address without brackets but with a port;
  - `fc00::/8` (prefix under /32);
  - 257 entries.
- `172.16.0.0/12` and `100.64.0.0/10` are accepted.
- `isAlwaysRefused` covers each of the 4 ranges plus a mapped form, and is false for `10.0.0.1`.
- `candidateEntries` covers: the default ports; a numbered port; `*`; hostname case; and an IP literal inside and outside a range.

**`__tests__/utils/guarded-fetch.util.test.ts` (extend, ≈ 20 cases)**
- The lookup with a policy, through `lookupWith`:
  - a host entry allows `10.0.0.5`;
  - a range entry allows an address inside it and refuses one outside with `private-address`;
  - `169.254.169.254` inside a listed `169.254`-containing set is still refused (via a test-built candidate);
  - `100.100.100.200` under a `100.64.0.0/10` entry is refused;
  - a public address on port 8443 under a range-only candidate is refused with `disallowed-port`;
  - a public address on 443 with candidates is allowed;
  - a mapped address is refused.
- `disallowedPort`: 8443 is allowed by a matching host entry and refused for a different host; a range entry with that port makes any hostname a candidate.
- Literal hops:
  - `http://10.20.0.5:8443/` is allowed under `10.20.0.0/16:8443` and refused under `10.20.0.0/16` (port);
  - `http://169.254.169.254/` is refused.
- Redirect: a public URL redirecting to a listed private host succeeds, and redirecting to an unlisted private host is refused.
- The agent cache returns the same agent for the same candidates, host and port.
- Delete the disabled-flag cases (`:382`, `:427`) and the `setEnv` flag use.

**Other unit files**
- `__tests__/utils/allowed-port.util.test.ts`: the new message and details; a listed host:port passes; remove the flag cases (`:16`, `:65`).
- `__tests__/adapters/rest-api/fetch.util.test.ts` and `__tests__/services/toolpack-registration.service.test.ts`: the hint copy on `private-address` and `disallowed-port`.
- `__tests__/tools/webhook.tool.test.ts`: the relayed message carries the hint.
- `__tests__/services/tools.service.test.ts`: drop the flag from the environment mock.
- `__tests__/subprocessor-egress-parity.test.ts`: passes with the reclassification.

### API integration

`__tests__/__integration__/routes/connector-instances.test-connection.integration.test.ts`:
- The test server runs on loopback, which is already allowed outside production. So this case sets `OUTBOUND_ALLOWED_PRIVATE_HOSTS=10.255.255.0/24` and asserts that `10.255.255.1` gets past the guard: the fetch is attempted and the connection fails as a network error, not `REST_API_URL_BLOCKED`.
- Unlisted, it stays `REST_API_URL_BLOCKED` with the hint. (≈ 2 cases)

### Core unit

`packages/core/src/__tests__/utils/toolpack-url-safety.util.test.ts`:
- `10.0.0.1` and `192.168.1.1` now pass.
- `169.254.169.254`, `127.0.0.1` (production), `100.100.100.200` and `[fd00:ec2::254]` are refused.
- A public literal passes. (≈ 6 cases)

### Helm (`scripts/check-helm.mjs`)

- The default renders no `OUTBOUND_ALLOWED_PRIVATE_HOSTS`.
- A list renders the joined value in both ConfigMaps.
- `config.OUTBOUND_ALLOWED_PRIVATE_HOSTS` is refused.
- With egress on:
  - `10.20.0.0/16:8443` adds an ipBlock rule on 8443;
  - `10.20.0.5:*` adds a `/32` rule with no ports;
  - `[fd12:3456::/48]:9000` adds an IPv6 rule;
  - a hostname entry and a default-port range add no rule.
- The schema refuses a non-string entry. (≈ 9 cases)

**Totals ≈ 70 cases.**

## Acceptance criteria

- [ ] With the setting unset, a private address, a mapped address and a port other than 80/443 are refused exactly as before. SaaS behaviour is unchanged apart from the hint copy and toolpack literals being refused at the fetch rather than the schema.
- [ ] A REST connection to a listed private host and port connects and syncs. An unlisted private host is refused with `REST_API_URL_BLOCKED` and the hint.
- [ ] A webhook toolpack at a listed private host registers and its tool calls succeed. An unlisted one is refused with `TOOLPACK_URL_PRIVATE_HOST` and the hint.
- [ ] `169.254.169.254`, `fd00:ec2::254` and `100.100.100.200` are refused even when a listed range contains them, both directly and after a redirect.
- [ ] A listed private host on a port its entry doesn't name is refused, at the form and at fetch time.
- [ ] A bad or out-of-bounds entry refuses boot with `OUTBOUND_ALLOWLIST_CONFIG_INVALID`, naming the entry.
- [ ] No org-facing route, setting or tool reads or changes the list.
- [ ] `DISABLE_OUTBOUND_URL_GUARD` appears nowhere in code, tests or durable docs.
- [ ] Helm renders the setting from `outbound.allowedPrivateHosts`, refuses it in `config`, and opens range entries' extra ports in the egress NetworkPolicy.

## Risks & rollback

- **The trust boundary moves to the operator's DNS** for each listed hostname. That is intended and documented: rebinding can only reach addresses the always-refused set doesn't hold, and only for a name the operator listed.
- **Fail-closed throughout.** A bad entry refuses boot, and an unmatched hop is refused. The one fail-open risk is a wrong match in the guard, which would widen egress. It's covered by the ordered rule tests, and the always-refused set is checked first.
- **The agent cache grows** with distinct host and port pairs under a non-empty list. It's capped at 512, evicting and closing the oldest. With an empty list it is never used.
- **SaaS toolpack literals** move from a schema 400 to a fetch 502 with the same code. The web form shows the API error either way. Detected by the core and registration tests.
- **Rollback:** unset the variable or empty the Helm list. Reverting the PR restores the flag, which no install uses.

## Files touched

- **New:**
  - `apps/api/src/config/outbound-allowlist.config.ts`
  - `apps/api/src/__tests__/config/outbound-allowlist.config.test.ts`
  - `release-notes/unreleased/1275-private-host-allowlist.md`
- **API edits:** `environment.ts`, `index.ts`, `constants/api-codes.constants.ts`, `utils/guarded-fetch.util.ts`, `utils/allowed-port.util.ts`, `adapters/rest-api/fetch.util.ts`, `services/toolpack-registration.service.ts`.
- **API tests:** `guarded-fetch.util.test.ts`, `allowed-port.util.test.ts`, `rest-api/fetch.util.test.ts`, `toolpack-registration.service.test.ts`, `webhook.tool.test.ts`, `tools.service.test.ts`, `subprocessor-egress-parity.test.ts`, `connector-instances.test-connection.integration.test.ts`.
- **Core:** `utils/toolpack-url-safety.util.ts` and its test.
- **Helm:** `values.yaml`, `values.schema.json`, `templates/_env.tpl`, `templates/_helpers.tpl`, `templates/networkpolicy-egress.yaml`, `README.md`; `scripts/check-helm.mjs`.
- **Docs:** `docs/DEPLOYMENT_SECURITY_REVIEW.md`, `docs/LOCAL_DEVELOPMENT.md`, `apps/api/README.md`, `apps/api/.env.example`.

## Next step

`docs/PRIVATE_HOST_ALLOWLIST.plan.md` carves about five slices, each a commit on `feat/1275-private-host-allowlist`:
1. The parser, boot refusal and flag removal.
2. Guard matching and the always-refused set.
3. Form-time ports, the core check and the refusal copy.
4. Helm and the NetworkPolicy.
5. Docs.
