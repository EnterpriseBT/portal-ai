# Allow-listed private hosts for residency connectors — Discovery

**Issue:** [EnterpriseBT/portal-ai#1275](https://github.com/EnterpriseBT/portal-ai/issues/1275)

**Why this exists.** A residency install runs inside the customer's network, and the internal APIs its REST connections and webhook toolpacks should reach often live on private addresses and non-standard ports. The outbound URL guard (#931) refuses every non-unicast address on every install, and #1163 holds ports to 80 and 443. The only way past either is `DISABLE_OUTBOUND_URL_GUARD`, which turns the address and port checks off for every org-supplied URL at once. A residency operator therefore chooses between no internal sources and no SSRF protection.

The PRD gate settled several points:
- The list governs every fetch through the guard.
- The configuration is the instruction: the list applies on any install that sets it, and deploy mode decides nothing. The hosted service simply doesn't set one.
- `DISABLE_OUTBOUND_URL_GUARD` is removed outright. No install sets it, so nothing replaces it.
- The refusal adds a hint that whoever runs the install can allow-list the host.
- Shrinking the list takes effect at the next fetch.

This is the operator allow-list that opens named private destinations while the guard stays on for everything else.

## The current shape

### The guard (`apps/api/src/utils/guarded-fetch.util.ts`)

| Piece | Location | Behaviour |
|---|---|---|
| Address rule | `isAllowedIp` `:314-323` | Allows ipaddr.js `range() === "unicast"`, plus loopback outside production. RFC1918, link-local (incl. `169.254.169.254`), ULA, CGNAT, mapped, multicast and reserved are all refused. **No explicit metadata deny list**: metadata is refused only because it isn't unicast. |
| Connect-time check | `createGuardedLookup` `:249-307`, `guardedAgent()` `:329-339` | One shared undici `Agent` whose `connect.lookup` resolves every address. If any address fails, the lookup refuses with `private-address`. Otherwise the socket connects to the checked addresses, so DNS rebinding can't switch them. The lookup sees the hostname, not the port. |
| Per-hop static check | `assertHopAllowed` `:342-363` | Checks the scheme, then `disallowedPort`, then an IP-literal host (literals never reach the lookup). |
| Ports | `ALLOWED_PORTS = {80,443}` `:83`; `disallowedPort` `:90-99`; form-time `assertAllowedPort` (`allowed-port.util.ts:13-28`) | Loopback is exempt. The form-time 400 reads "Only ports 80 and 443 are allowed". |
| Redirects | `:163-208`, `redirectInit` `:366-392`, `crossOriginHeaders` `:394-406` | Manual redirects; each hop is re-checked; auth headers are dropped across origins. |
| Errors | `OutboundFetchBlockedError` `:56-69`; reasons `:46-53`; `describe()` `:108-129`; `findOutboundBlock` `:216-239` | Seven reasons, each message ending in a `[reason]` tag. |
| The flag | `environment.ts:170-173`; read at `guarded-fetch.util.ts:91, 171, 355` | It turns off the ports check, the dispatcher (address check) and the literal check. Redirect policy still applies. |

### Consumers and where a refusal surfaces

| Consumer | Location | Refusal |
|---|---|---|
| REST connector | `adapters/rest-api/fetch.util.ts:37-49` (5 redirects), `stream.util.ts:104` | `502 REST_API_URL_BLOCKED`, with per-reason copy in `BLOCKED_MESSAGES` `:51-62`. Sync treats it as final (`connector-sync.processor.ts:65-84`). Test-connection answers `200 {ok:false}`. |
| REST form-time ports | `connector-instance.router.ts:894, 1117, 1220` | `REST_API_URL_PORT_NOT_ALLOWED` |
| Webhook runtime | `services/tools.service.ts:457-496`; `tools/webhook.tool.ts:29-45` | A typed tool result: "couldn't reach its server: …" |
| Toolpack registration | `services/toolpack-registration.service.ts:75-105, 190-235`; ports `routes/toolpacks.router.ts:355-366` | `TOOLPACK_URL_PRIVATE_HOST`, `TOOLPACK_URL_PORT_NOT_ALLOWED` |
| Toolpack URL zod refinement | `packages/core/src/utils/toolpack-url-safety.util.ts:36-85`, used by `ToolpackUrlSchema` (`organization-toolpack.model.ts:43-50`) | In production: requires https and refuses `localhost` and any non-unicast IP literal. It reads `NODE_ENV` and knows no allow-list, so a private literal fails before the guard is reached. |
| Operator AI endpoints | `ai-providers/provider-registry.ts:4` | Not guarded on purpose, so out of scope. |

`__tests__/outbound-fetch.guard.test.ts` fails CI on a bare `fetch(` outside its exempt list.

### Boot guards and configuration

- The config-module pattern is `config/connector-types.config.ts`: a pure parse function with a typed error, an injectable env, and its own boot block in `index.ts:111`.
- `__tests__/subprocessor-egress-parity.test.ts:193` classifies every env var. The old flag is `DEV_ONLY`, and the new one needs a classification.

### Helm, NetworkPolicy and docs

- `_env.tpl:7-68` renders typed values (`CONNECTOR_TYPES` via a helper) before the free-form `config` map.
- `networkpolicy-egress.yaml` (opt-in, `values.yaml:409-432`) already allows 80/443 to `0.0.0.0/0`, which covers RFC1918. Any other port needs `extraEgress`. Helpers: `_helpers.tpl:301-320`.
- Surfaces to update:
  - Helm README *Egress* `:552-620`; the bullet at `:610-617` says REST and toolpack URLs are held to 80/443.
  - `DEPLOYMENT_SECURITY_REVIEW.md` §1 rows `:20-21`, and the residency checklist `:93`.
- The flag is documented in `apps/api/.env.example:474-479`, `apps/api/README.md:69` and `docs/LOCAL_DEVELOPMENT.md:109`. The last says local mocks don't need it, because loopback is allowed outside production.

## The design space

### Decision 1 — what an entry names

- **A. CIDR ranges only** (`10.20.0.0/16:8443`). These are exact, and they map onto NetworkPolicy `ipBlock`. But internal services are usually reached by name, and their addresses move.
- **B. Hostnames only** (`erp.corp.internal:8443`). Natural for operators. The guard then trusts the customer's DNS for that name.
- **C. Both.** A hostname entry matches the URL's host exactly (lower-cased, no wildcards). A CIDR entry matches any resolved address in the range. Either way, every resolved address is still checked against the always-refused set.

| | A | B | C |
|---|---|---|---|
| Fits how internal APIs are addressed | partly | yes | yes |
| Survives address changes | no | yes | yes |
| Maps to NetworkPolicy | yes | no | CIDR entries only |
| Rebinding exposure | none | DNS for listed names only | same as B |

**Lean: C.** Operators name services, and network teams hand out ranges. A hostname entry trusts only the customer's own DNS, and only for that name, while the always-refused set still applies to whatever it resolves to.

### Decision 2 — ports

- **A.** Every entry carries a port (`host:port`, `cidr:port`), or `*`.
- **B.** A port is optional and means 80 and 443 when left out; `*` means any.
- **C.** Ports are a separate list, applied to every private destination.

**Lean: B.** `erp.corp.internal` behaves like a public host, and `erp.corp.internal:8443` opens exactly one more port. C would open every listed port on every private host.

The port rule changes with the list: a port outside 80/443 is allowed only when an entry matches both the host and that port. Public hosts stay on 80/443.

### Decision 3 — where the match runs

The lookup sees the hostname but not the port, while `assertHopAllowed` sees the URL but no resolved address.

- **A. Per-hop dispatcher.** `assertHopAllowed` finds the entries that could match the hop's host and port. When there are any, the hop uses an `Agent` whose lookup closes over them. Otherwise it uses the shared agent, so the no-list path is unchanged.
- **B. One shared agent.** Its lookup allows any private address in any listed range, and the port is checked separately at the hop. This is cheaper, but a CIDR entry for port 8443 would also open port 80 on that range, and hostname entries can't be expressed.

**Lean: A.** Matching host, port and address together is the whole point. Cache one agent per matching entry set: entries are few and fixed at boot, so this is bounded and keeps pooling.

### Decision 4 — what stays refused whatever the list says

- **A.** Refuse at runtime only: metadata addresses and link-local.
- **B.** As A, and also refuse an entry at boot that can't be meaningful or is too broad: anything outside private space (public, loopback, link-local, multicast, `0.0.0.0/0`), or a range wider than /8 IPv4 or /32 IPv6.

**Lean: B.** The always-refused set is IPv4 link-local `169.254.0.0/16`, which covers the AWS, GCP and Azure metadata address `169.254.169.254` and ECS's `169.254.170.2`. It also covers IPv6 link-local `fe80::/10`, AWS's `fd00:ec2::254` and Alibaba's `100.100.100.200`.
- A matching address is refused even inside a listed range, satisfying "metadata stays refused".
- Entries must lie inside RFC1918, CGNAT `100.64/10` or ULA `fc00::/7`.
- An entry like `0.0.0.0/0` would bring back the removed flag under another name, so it refuses boot.

### Decision 5 — the toolpack URL refinement in core

- **A.** Pass the allow-list into core's `validateToolpackUrl`. But the zod schema can't see API env, so it would need a schema factory at every parse site.
- **B.** Narrow the core refinement to what's always refused: https in production, `localhost`, and literals in the always-refused set. The private-range decision moves to the registration fetch, which already runs through the guard and answers `TOOLPACK_URL_PRIVATE_HOST` with the same code.

**Lean: B.** One place decides, and SaaS sees no change for a private literal, because the registration fetch still refuses it with the same code.

### Decision 6 — configuration shape

- **Env var:** `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, a comma list of entries, parsed at boot by a new `config/outbound-allowlist.config.ts`.
- **Boot refusal:** an unparseable or too-broad entry refuses with a new `OUTBOUND_ALLOWLIST_CONFIG_INVALID`. Nothing about the list depends on deploy mode.
- **Helm:** `outbound.allowedPrivateHosts: []`, rendered like `connectors.active`.
- **NetworkPolicy:** CIDR entries with a port outside 80/443 become egress rules. A hostname entry on such a port can't be expressed as a rule, so the README directs it to `extraEgress`.

**Lean: as listed.** It mirrors `CONNECTOR_TYPES` (#1276/#1362).

## Tradeoff comparison

|  | D1 both | D2 optional port | D3 per-hop agent | D4 deny set + entry bounds | D5 narrow core check | D6 config + chart |
|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes |
| Changes SaaS behaviour | No | No | No | No (metadata already refused) | No (same code, later) | No (unset by default) |
| New code surface | parser | parser + port rule | guard | guard + parser | core util | chart + boot |

## Recommendation

1. Add `OUTBOUND_ALLOWED_PRIVATE_HOSTS`: a comma list of `<hostname|CIDR>[:<port>|:*]` entries.
   - A port left out means 80 and 443; `*` means any port.
   - Hostnames match exactly and case-insensitively.
2. Parse it at boot in `config/outbound-allowlist.config.ts`. Refuse with `OUTBOUND_ALLOWLIST_CONFIG_INVALID` an entry that doesn't parse, lies outside RFC1918, CGNAT or ULA, or is wider than /8 (IPv4) or /32 (IPv6).
3. The list applies wherever it's set; deploy mode plays no part. The hosted service leaves it unset.
4. Remove `DISABLE_OUTBOUND_URL_GUARD` from `environment.ts`, the guard, tests and docs. No install sets it, so there is no boot refusal or migration path.
5. Add an always-refused set to the guard that every address check consults first and no entry overrides: `169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254/128` and `100.100.100.200/32`.
6. Change `assertHopAllowed` and the lookup so a non-unicast address, or a port outside 80/443, is allowed only when one entry matches the hop's host (by name, or by every resolved address in its range) and its port.
   - Matching hops use a per-entry-set `Agent` whose lookup closes over the matching entries.
   - Hops that match nothing use today's shared agent.
7. The form-time port checks (`assertAllowedPort`, the REST routes, `assertEndpointPorts`) accept a port that a host entry allows.
8. Narrow core's `validateToolpackUrl` to what's always refused. Private ranges are decided by the guarded registration fetch.
9. On every install, the `private-address` and `disallowed-port` copy in `BLOCKED_MESSAGES`, `TOOLPACK_URL_PRIVATE_HOST` and the webhook tool result add: "Whoever runs this install can allow this host."
10. Helm:
    - add `outbound.allowedPrivateHosts: []` with a schema;
    - render it into `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, letting a `config` value win;
    - render CIDR entries with a port outside 80/443 into the egress NetworkPolicy when it's on.
11. Docs:
    - Helm README (values table, *Egress*);
    - `DEPLOYMENT_SECURITY_REVIEW.md` §1 rows 20–21 and the residency checklist;
    - `.env.example`, `apps/api/README.md`, `LOCAL_DEVELOPMENT.md`;
    - the egress-parity classification.

## Open questions

1. **Plain http to an internal REST host.** REST base URLs already allow http; toolpacks require https in production. Lean: keep both rules. An allow-listed host doesn't lower the toolpack https requirement.
2. **Hostname entries with wildcards** (`*.corp.internal`). Lean: no for now. Exact names keep the trust boundary explicit, and a suffix match can be added later without changing the format.

## Enterprise-scale considerations

- **Concurrency & correctness.** The list is read once at boot and is immutable, so there is no race. Per-entry-set agents are created lazily and cached. A concurrent first use creates at most a duplicate agent, which is harmless and can be closed. Lean: memoize by a key built from the entry indices.
- **Accuracy & auditability.** A refusal already logs its reason and URL. Lean: log the matched entry (not the resolved address) at debug when a private hop is allowed, so an operator can see which entry opened it. No ledger is needed.
- **Failure modes.** The design fails closed throughout:
  - a bad or too-broad entry refuses boot;
  - DNS errors stay retryable, as today;
  - an address in the always-refused set is refused even inside a listed range.
- **Scale & unbounded growth.** Entries are operator-written and few. Lean: cap at 256 entries at parse time, so an agent per entry set stays bounded.
- **Multi-tenancy.** The list is install-wide and operator-only: an org can't see or change it. On a multi-tenant install it would open the listed hosts to every org, which is why the hosted service leaves it unset; that's an operator decision, documented in the Helm README and security review, not a code rule. Lean: the refusal hint names the install's operator, not the list's contents.
- **Contract stability.** Lean: the parsed list is the only input to the guard, through a `matchPrivateEntry(host, port, address)` seam. A later per-org list or wildcard suffix match would plug in there without touching consumers.
- **Data lifecycle.** N/A. The change stores nothing, and existing connections keep their rows. A host dropped from the list fails its next fetch with the typed error.

## What this doesn't decide

- **A per-organization allow-list in the app.** Out of scope per the issue: single-tenant residency needs only operator config.
- **Wildcard hostname entries** (open question 2).
- **Trusting a customer CA in code.** Internal hosts often present certificates from the customer's CA. The Helm README documents `NODE_EXTRA_CA_CERTS`; code support waits for a Helm client to test against.
- **Guarding operator AI endpoints.** They're operator-configured and deliberately unguarded (`provider-registry.ts:4`).
- **Changing the redirect policy.** Redirect hops are re-checked against the same list. Limits and header stripping are unchanged.

## Next step

`docs/PRIVATE_HOST_ALLOWLIST.spec.md` pins:
- the entry grammar;
- the parser and its errors;
- the guard's match function and dispatcher selection;
- the form-time port checks, the core refinement change and the refusal copy;
- Helm values, schema and NetworkPolicy rendering.

`docs/PRIVATE_HOST_ALLOWLIST.plan.md` would slice it roughly as:
1. parser and boot refusal, plus removing the flag;
2. the always-refused set and guard matching;
3. form-time ports and the core refinement;
4. refusal copy;
5. Helm, NetworkPolicy and docs.
