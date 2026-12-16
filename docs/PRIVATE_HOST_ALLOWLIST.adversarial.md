# private-host-allowlist — Adversarial Review

Adversarial probes for [#1275](https://github.com/EnterpriseBT/portal-ai/issues/1275). The change adds `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, an operator list that lets REST connections and webhook toolpacks reach named private hosts and ports. Cloud metadata addresses stay refused. **Branch under test:** `feat/1275-private-host-allowlist` (PR [#1364](https://github.com/EnterpriseBT/portal-ai/pull/1364)).

The surface an org controls is a URL: a REST connection's base URL and path, and a toolpack's schema, runtime and metadata URLs. The list itself is the operator's, set in the environment. The probes therefore try to get an org URL to a host or port the list doesn't name, or to a metadata address it can never name. They do it through address spellings, redirects, DNS and saved state.

## Preflight

### Environment

- [ ] Same as `docs/PRIVATE_HOST_ALLOWLIST.smoke.md` → Preflight: core built, `npm run dev`, signed in to `e2e-fixture`.
- [ ] Changing the list means editing `apps/api/.env` and restarting `npm run dev`, then checking that the boot log's `outboundAllowedPrivateHosts` shows the new value with no `EADDRINUSE` after it.
- [ ] Probes are sent from the signed-in page, as the REST form's Preview sends them: `POST /api/connector-instances/preview-endpoint-page` with `{"baseUrl": …, "auth": {"mode": "none"}, "credentials": null, "endpoint": {"path": …, "method": "GET", "recordsPath": "", "idField": null, "pagination": {"strategy": "none"}}}`.

### Fixtures

- [ ] The smoke doc's JSON server on `$IP:8089` (`$IP` = `hostname -I`).
- [ ] A redirect server on `$IP:8090` that answers every request with `302` to the URL in its `?to=` query:
  ```bash
  python3 -c 'import http.server,urllib.parse as u
  class H(http.server.BaseHTTPRequestHandler):
      def do_GET(s):
          s.send_response(302); s.send_header("Location", u.parse_qs(u.urlparse(s.path).query)["to"][0]); s.end_headers()
  http.server.HTTPServer(("0.0.0.0",8090),H).serve_forever()'
  ```
- [ ] Unless a probe says otherwise, the list is `$IP:8089,$IP:8090`.

### Reset between runs

- [ ] Remove the list from `apps/api/.env` and restart. Delete any `adv-1275` connections.

## §1 — Boundary & limit inputs

- [ ] A list of exactly 256 entries boots; 257 refuses with `OUTBOUND_ALLOWLIST_CONFIG_INVALID` naming the limit. — backend
- [ ] The entries `10.0.0.0/7` (wider than 10/8), `172.15.0.0/16` (just below 172.16/12), `100.128.0.0/10` (just past CGNAT) and `[fd00::/31]` (wider than /32) each refuse boot, naming the entry. `10.0.0.0/8`, `172.31.255.255/32` and `[fd00::/32]` boot. — backend
- [ ] `$IP:65535` and `$IP:1` boot; `$IP:65536`, `$IP:-1`, `$IP:80x` and an empty entry between commas (`$IP:8089,,$IP:8090`) refuse boot, or (for the empty entry) are ignored. Whichever happens, it happens at boot, never as a silently wider list. — backend
- [ ] With `$IP:8089` listed, Base URLs `http://$IP:8088` and `http://$IP:8090/` (neighbouring ports, with the 8090 entry removed for this probe) are refused, naming the port. Nothing reaches either port.

## §2 — Malformed & hostile address spellings

With the list `$IP:8089`:

- [ ] Base URL `http://169.254.169.254.nip.io` or any hostname that resolves to `169.254.169.254` is refused as not public. If no such resolver is reachable, use an `/etc/hosts` entry in the API container (`169.254.169.254 meta.adv1275.test`). — backend
- [ ] Each IPv4 spelling of the metadata address is refused before any request: `http://2852039166/`, `http://0xa9fea9fe/`, `http://0251.0376.0251.0376/`, `http://169.254.43518/`, `http://[::ffff:169.254.169.254]/`, `http://[::ffff:a9fe:a9fe]/`. Each gets `REST_API_URL_BLOCKED` or a 400, never a fetch.
- [ ] Spellings of `$IP` itself (e.g. its decimal form and `http://[::ffff:$IP]:8089`) don't match the `$IP:8089` entry in a way that opens anything wider. Either they reach the same server on 8089 or they're refused; on another port they're always refused.
- [ ] `http://$IP:8089@169.254.169.254/` (userinfo trick) and `http://169.254.169.254#@$IP:8089/` are refused: the host the guard checks is the one the request connects to.
- [ ] A hostname entry is exact: with `$HOST:8089` listed, `http://$HOST.:8089` (trailing dot) and `http://$(hostname | tr a-z A-Z):8089` behave as `$HOST`. `http://x.$HOST:8089` and `http://$HOST.evil.test:8089` are refused.
- [ ] A Path of `/../../latest/meta-data/` or `//169.254.169.254/latest/meta-data/` on Base URL `http://$IP:8089` stays on `$IP:8089`: the python log shows the request, and nothing goes to another host.

## §3 — Concurrency & races

- N/A — the list is read-only for the life of the process; nothing an org does writes it. The agent cache is keyed by host, port and entries and is covered by unit tests (`guarded-fetch.util.test.ts`, cache eviction cases).

## §4 — Auth & permission boundaries

- [ ] No API route reads or writes the list. Search the OpenAPI spec (`GET /api/docs/spec`) for `OUTBOUND`, `allowlist`, `allowedPrivateHosts` and `privateHost`: no path or schema names them. — backend
- [ ] A member without connector create permission sending the Preview probe with a listed Base URL is refused with `403 PERMISSION_DENIED` before any fetch (the listed host doesn't relax authorization). — backend
- [ ] A refusal's response body never contains the list or another entry. With the list `$IP:8089,erp-adv.internal:8443`, the 400/502 bodies from §1–§2 don't contain `erp-adv`.

## §5 — Multi-tenant isolation

- [ ] The list applies to every org on the install, and that is the documented trade-off (Helm README → *Private hosts*), not a leak. Confirm that with the list `$IP:8089`, a second org's REST connection to `http://$IP:8089` previews the same rows, and that the Helm README and `DEPLOYMENT_SECURITY_REVIEW.md` both say so. — backend
- [ ] An org can't learn whether an unlisted private host exists. `http://10.255.255.1:8089` (unlisted, nothing there) and `http://$IP:8089` with the list removed get the same code and the same message, with no timing that differs by more than the request overhead (no connect attempt is made for either).

## §6 — State & lifecycle abuse

- [ ] A connection saved while `$IP:8089` is listed, then the list removed: its sync, Preview and test-connection all refuse with `REST_API_URL_BLOCKED` and the hint. No records are deleted, and the connection can still be edited and deleted.
- [ ] The same for a toolpack whose runtime URL is `https://$IP:8443/run` saved under a list naming it: after the entry is removed, a tool call returns the refusal as a tool result, and refreshing the pack's schema is refused. Needs an org entitled to custom toolpacks and an https server Node trusts. — manual
- [ ] Editing a saved toolpack's endpoints to `https://10.0.0.5/run` with no list is refused with `400 TOOLPACK_URL_PRIVATE_HOST` and the stored endpoints are unchanged (the code-review fix on the PATCH path). Needs an org entitled to custom toolpacks. — manual

## §7 — Misuse sequences

- [ ] Redirect from a listed host to an unlisted private host: Base URL `http://$IP:8090`, Path `/?to=http://10.255.255.1/`. Refused on the redirect hop as not public, and nothing reaches 10.255.255.1.
- [ ] Redirect from a listed host to the metadata address: Path `/?to=http://169.254.169.254/latest/meta-data/` and `/?to=http://[fd00:ec2::254]/`. Refused, even with `172.16.0.0/12:*,[fd00::/32]:*` listed.
- [ ] Redirect from a listed host to a listed host on an unlisted port: Path `/?to=http://$IP:8088/users.json`. Refused, naming the port.
- [ ] Redirect from a listed host to the other listed host and port: Path `/?to=http://$IP:8089/users.json`. Returns the two rows (allowed hop to allowed target; the redirect adds nothing the direct URL couldn't reach).
- [ ] Redirect loop: Path `/?to=http://$IP:8090/?to=http://$IP:8090/` (and deeper nesting). Stops at the redirect limit with a clean error, no hang.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/connection/toolpack ids, the list value):
