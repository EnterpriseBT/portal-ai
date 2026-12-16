# private-host-allowlist — Smoke Suite

Manual smoke test for [#1275](https://github.com/EnterpriseBT/portal-ai/issues/1275). The change adds `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, an operator list of private hosts and ranges, with ports, that REST connections and webhook toolpacks may reach. Cloud metadata addresses stay refused, `DISABLE_OUTBOUND_URL_GUARD` is gone, and refusals now say who can allow a host.

**Branch under test:** `feat/1275-private-host-allowlist` (PR [#1364](https://github.com/EnterpriseBT/portal-ai/pull/1364)).

Run **§Preflight** once. After that, each section is independent. A section that changes the list restarts the API (Preflight's *Changing the list*).

**The private host.** The dev container sits on the compose network at a private address. `hostname -I` gives it (e.g. `172.18.0.5`), and `hostname` resolves to it. A server bound to `0.0.0.0` there is reached by that address, not as loopback, so the guard treats it as a private host. Below, `$IP` is that address and `$HOST` is `hostname`'s output.

## Preflight

### Environment

- [ ] `git checkout feat/1275-private-host-allowlist && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`: core's toolpack URL check changed, and the dev servers run core's `dist`. There's no migration.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`). The API log shows `Outbound private-host allow-list resolved` with `outboundAllowedPrivateHosts: []`.
- [ ] Signed in to the `e2e-fixture` org (`npm run --workspace @portalai/e2e e2e:auth` / `e2e:seed` if needed).

### Fixtures

- [ ] A JSON server on the private address, on a port other than 80 and 443:
  ```bash
  mkdir -p /tmp/smoke-1275 && echo '[{"id":1,"name":"Ada"},{"id":2,"name":"Grace"}]' > /tmp/smoke-1275/users.json
  python3 -m http.server 8089 --bind 0.0.0.0 -d /tmp/smoke-1275
  ```
  `curl -s http://$IP:8089/users.json` returns the two rows.

### Changing the list

- [ ] Set or remove `OUTBOUND_ALLOWED_PRIVATE_HOSTS=<value>` in `apps/api/.env`, then stop and restart `npm run dev`. Touching a source file isn't enough: the API reads `.env` once, through the `dotenv` wrapper around nodemon, so a nodemon restart keeps the old list. Confirm the boot log's `outboundAllowedPrivateHosts` shows the new value, and that no `EADDRINUSE` follows it (an earlier API still holding `:3001` keeps serving the old list).

### Reset between runs

- [ ] Remove `OUTBOUND_ALLOWED_PRIVATE_HOSTS` from `apps/api/.env` and restart the API.
- [ ] Delete the `smoke-1275` connections and toolpacks you created.

## §1 — The setting at boot — backend

Run each check from `apps/api`:

```bash
OUTBOUND_ALLOWED_PRIVATE_HOSTS='<value>' PORT=3999 npx dotenv -e .env -- npx tsx src/index.ts
```

Stop it after the line in question. It never binds `:3001`.

- [ ] `8.8.8.0/24` exits with `fatal`, `code: OUTBOUND_ALLOWLIST_CONFIG_INVALID`. The message reads `OUTBOUND_ALLOWED_PRIVATE_HOSTS entry "8.8.8.0/24" must lie inside private address space (…)`. — backend
- [ ] `0.0.0.0/0`, `169.254.0.0/16`, `localhost:8080`, `erp.internal:0` and `fd12::1` each exit the same way, naming that entry. — backend
- [ ] `erp.corp.internal:8443,172.16.0.0/12,[fd12:3456::/48]:*` boots and logs `Outbound private-host allow-list resolved` with those three entries. — backend
- [ ] `DISABLE_OUTBOUND_URL_GUARD=true` with no list does nothing. Boot is normal, and §2's first refusal still happens with it set in `.env`. Remove it afterwards. — backend

## §2 — REST connection, list unset (the refusals and their hint)

In Connectors, add a REST API connector named `smoke-1275` with Base URL `http://$IP:8089`, Authentication none, and an endpoint with Path `/users.json`.

- [ ] Preview endpoint response (or saving the Basics step, whichever checks first) is refused with "Port 8089 isn't allowed for http://$IP:8089…. Whoever runs this install can allow this host." Nothing reaches the server: the python log shows no request.
- [ ] Change Base URL to `http://$IP` (port 80; nothing listens, so the guard's refusal comes first). Preview is refused with "…resolves to an address that isn't public. Whoever runs this install can allow this host."

## §3 — REST connection to a listed host and port

- [ ] List `$IP` (default ports only), restart, and keep Base URL `http://$IP:8089`. Preview is still refused, naming port 8089: the entry doesn't open that port.
- [ ] List `$IP:8089`, restart. Preview returns the two rows (`Ada`, `Grace`), and the python log shows `GET /users.json`.
- [ ] Finish the workflow and save the connection, then run its sync. The job completes and the entity shows 2 records.
- [ ] List `$HOST:8089` instead (a hostname entry), restart, and set Base URL to `http://$HOST:8089`. Preview returns the two rows.
- [ ] List `10.20.0.0/16:8089` (a range that doesn't hold `$IP`), restart, and keep Base URL `http://$HOST:8089`. Preview is refused as not public, with the hint. The hostname resolves outside the listed range.

## §4 — Shrinking the list

- [ ] With the §3 connection saved under `$IP:8089`, remove the list and restart. Run the sync again. The job fails with `REST_API_URL_BLOCKED`: "This connection's URL uses a port that isn't allowed. Whoever runs this install can allow this host." (the fetch-time message doesn't name the port; the save-time one does). The connection and its 2 records are still there.
- [ ] Put `$IP:8089` back and restart. The sync completes again.

## §5 — Metadata and unreachable addresses stay refused

- [ ] List `172.16.0.0/12:*,100.64.0.0/10:*,[fd00::/32]:*`, restart (each metadata address below then sits inside a listed range). A REST connection with Base URL `http://169.254.169.254` and Path `/latest/meta-data/` is refused at Preview as not public. Do the same with Base URL `http://100.100.100.200` and `http://[fd00:ec2::254]`.
- [ ] Unit coverage (no walk): a redirect to `169.254.169.254` under a listed range is refused (`guarded-fetch.util.test.ts`, "refuses a redirect to the metadata address under a listed range"). — backend

## §6 — Toolpacks

§6 needs an org whose plan includes custom toolpacks; on the `e2e-fixture` org every registration is refused first with `403 TOOLPACK_NOT_ENTITLED`.

- [ ] With no list, open Register toolpack and enter schema URL `https://10.255.255.1/schema`. Registration is refused with `TOOLPACK_URL_PRIVATE_HOST`: "The toolpack URL https://10.255.255.1/schema resolves to an address that isn't public. Whoever runs this install can allow this host." The core form check no longer refuses it first, so this comes from the guarded fetch.
- [ ] With no list, register with a public schema URL (any reachable one) and runtime URL `https://10.0.0.5/run`. Registration is refused with `400 TOOLPACK_URL_PRIVATE_HOST`: "https://10.0.0.5/run names an address that isn't public. Whoever runs this install can allow this host." No toolpack is stored, and the schema URL isn't fetched.
- [ ] The Register toolpack and Edit toolpack endpoint fields, and the REST API connector's Base URL, read "Port 80 or 443, unless this install allows another."
- [ ] Schema URL `https://169.254.169.254/schema` is refused by the form check: "IP 169.254.169.254 can't be reached".
- [ ] A toolpack on a listed private host registers and its tool runs. This needs an https server on `$IP` with a certificate Node trusts (`NODE_EXTRA_CA_CERTS`). Toolpack URLs other than localhost must be https, so the python server can't stand in. Unit and integration tests cover the guard side. — manual

## §7 — Operator-only, Help and docs

- [ ] Settings → Organization, the REST API connector workflow and Register toolpack show no field or value for the private-host list. With a list set, no response to these pages names its entries: check the Network tab for `OUTBOUND_ALLOWED` or an entry's text.
- [ ] Help → Troubleshooting: searching "private ip" finds "A toolpack or connection URL is refused because it isn't public", whose fix says whoever runs the install can allow the host. Searching "8443" finds the port entry, whose cause mentions a self-hosted install allowing another port.
- [ ] The Helm chart renders the list and the egress rules: `npm run lint:helm` reports `✓ [a private-host list and its egress rules (#1275)]` for each of its assertions. — backend

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/connection/toolpack ids, the list value):
