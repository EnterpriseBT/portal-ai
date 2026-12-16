# Allow-listed private hosts — Plan

**This plan implements `OUTBOUND_ALLOWED_PRIVATE_HOSTS` in TDD order:**
1. the parser and boot refusal, with the old flag removed;
2. the guard's matching and its always-refused set;
3. form-time ports, the core check and the refusal copy;
4. Helm and the egress NetworkPolicy;
5. the durable docs.

Spec: `docs/PRIVATE_HOST_ALLOWLIST.spec.md`. Discovery: `docs/PRIVATE_HOST_ALLOWLIST.discovery.md`. Issue: #1275. Builds on the shipped #931 guard and the #1163 port rule.

There are five slices. Each sits behind a green test suite, leaves the repo compilable, and lands as **one commit on `feat/1275-private-host-allowlist`** (PR #1364).

Run tests from each package (never invoke jest directly):

```bash
cd apps/api && npm run test:unit -- --testPathPattern <touched files>
cd apps/api && npm run test:integration -- --testPathPattern connector-instances.test-connection
cd packages/core && npm run test:unit -- --testPathPattern toolpack-url-safety
npm run lint:helm            # from the root
```

Each slice follows the same loop:
1. write failing tests;
2. make the smallest change that greens them;
3. run the focused tests;
4. at the boundary, run `npm run lint && npm run type-check` in each touched package.

Sequencing rationale:
- **Slice 1** introduces the parsed list and removes the flag. Both change `environment.ts`, and the flag's removal must land with the env-var classification, or the parity test fails.
- **Slice 2** is the security core. It depends only on slice 1's `candidateEntries` / `isAlwaysRefused`.
- **Slice 3** builds on slice 2's `disallowedPort`. It's the user-visible change.
- **Slice 4** (Helm) depends on no code, but follows the API so the chart renders a value the API accepts.
- **Slice 5** documents the finished behaviour.

No migration and no seed.

---

## Slice 1 — Parser, boot refusal, flag removed

**Files**

- New:
  - `apps/api/src/config/outbound-allowlist.config.ts`: `parseAllowedPrivateHosts`, `isAlwaysRefused`, `candidateEntries`, `OutboundAllowlist.entries()`, `OutboundAllowlistConfigError`, `ALWAYS_REFUSED`, `MAX_PRIVATE_HOST_ENTRIES`.
  - `apps/api/src/__tests__/config/outbound-allowlist.config.test.ts`
  - `release-notes/unreleased/1275-private-host-allowlist.md` (`kind: feature`, the spec's sentence).
- Edit:
  - `apps/api/src/environment.ts`: add `OUTBOUND_ALLOWED_PRIVATE_HOSTS`, delete `DISABLE_OUTBOUND_URL_GUARD`.
  - `apps/api/src/constants/api-codes.constants.ts`: add `OUTBOUND_ALLOWLIST_CONFIG_INVALID`.
  - `apps/api/src/index.ts`: the boot block after connector types.
  - `apps/api/src/utils/guarded-fetch.util.ts`: drop the three flag reads. Behaviour stays as today with the flag off.
  - Tests:
    - `guarded-fetch.util.test.ts`: delete the disabled-flag cases (`:382`, `:427`) and the flag in `setEnv`.
    - `allowed-port.util.test.ts`: delete the flag cases (`:16`, `:65`).
    - `tools.service.test.ts`: drop the flag from the mock (`:124`).
    - `subprocessor-egress-parity.test.ts`: remove the flag; add the new var to `INTERNAL`.
  - The flag's documentation: `apps/api/.env.example` (`:474-479`, the new var documented in its place), `apps/api/README.md` (`:69`) and `docs/LOCAL_DEVELOPMENT.md` (`:109`). That way no durable doc names a removed setting.

**Steps**

1. **Tests:** the spec's config cases (≈ 24): grammar forms, normalisation, each refusal naming the entry, the private-space bounds, `isAlwaysRefused`, `candidateEntries`. Run; they fail.
2. **Implement** the module and wire the boot block. Remove the flag from the code and tests above. Green.
3. Run `grep -rn DISABLE_OUTBOUND_URL_GUARD apps packages docs deploy`. The only hits allowed are swept phase docs, or none at all.
4. Lint and type-check.

**Done when:** the config suite passes; the guard, port, tools and parity suites pass unchanged apart from the deleted cases; and boot refuses a bad entry. Check that by hand with `OUTBOUND_ALLOWED_PRIVATE_HOSTS=8.8.8.0/24`, which should exit with `OUTBOUND_ALLOWLIST_CONFIG_INVALID`.

**Risk:** none at runtime. An unset list changes nothing, and the flag was unused.

---

## Slice 2 — Guard matching and the always-refused set

**Files**

- Edit: `apps/api/src/utils/guarded-fetch.util.ts`:
  - `disallowedPort` consults `candidateEntries`;
  - `assertHopAllowed` returns the candidates and checks literals against the always-refused set and the ranges;
  - `createGuardedLookup` takes the optional `policy` and applies the spec's ordered rules 1–7;
  - add `allowlistAgent(candidates, host, port)` with a capped cache (512, evicts and closes the oldest);
  - `guardedFetch` picks the dispatcher per hop;
  - a debug log names the matched entry and never the address.
- Edit: `apps/api/src/__tests__/utils/guarded-fetch.util.test.ts`

**Steps**

1. **Tests** (spec, guard cases ≈ 20):
   - the lookup with a policy: a host entry; a range inside and outside; metadata inside a candidate range; `100.100.100.200` under `100.64/10`; a public address on 8443 with only range candidates (`disallowed-port`); a public address on 443; a mapped address;
   - `disallowedPort` with host and range entries;
   - literal hops with and without the port;
   - a redirect to a listed and an unlisted private host;
   - agent reuse, and eviction at the cap.

   Run; they fail.
2. **Implement.** Keep the no-candidate path on the existing `guardedAgent()` so an empty list behaves exactly as today. Green.
3. Re-run the REST fetch/stream and toolpack-registration suites, which use the guard. They should pass unchanged.
4. Lint and type-check.

**Done when:** every guard case passes, including all existing cases with no list set.

**Risk:** this is the security boundary. Review the order of the lookup rules against the spec: the always-refused check comes first, and a public address goes through only on 80/443 or a named port.

---

## Slice 3 — Form-time ports, core check, refusal copy

**Files**

- Edit: `apps/api/src/utils/allowed-port.util.ts`: the new message and `{ url, port }` details.
- Edit: `apps/api/src/adapters/rest-api/fetch.util.ts`: `BLOCKED_MESSAGES` hint.
- Edit: `apps/api/src/services/toolpack-registration.service.ts`: `blockedToApiError` hint.
- Edit: `packages/core/src/utils/toolpack-url-safety.util.ts`: narrow the IP-literal branch.
- Tests:
  - `allowed-port.util.test.ts`
  - `rest-api/fetch.util.test.ts`
  - `toolpack-registration.service.test.ts`
  - `tools/webhook.tool.test.ts`
  - `tools/tool-error-text.guard.test.ts` (run it; the hint must satisfy it)
  - `packages/core/src/__tests__/utils/toolpack-url-safety.util.test.ts`
  - `connector-instances.test-connection.integration.test.ts` (a listed `10.255.255.0/24` gets past the guard; an unlisted one is `REST_API_URL_BLOCKED` with the hint)

**Steps**

1. **Tests:**
   - copy: the hint on `private-address` / `disallowed-port` in REST, registration and the webhook result;
   - the port message, and a listed `host:port` passing at the form;
   - core: the 6 literal cases;
   - integration: 2 cases.

   Run; they fail.
2. **Implement.** Green.
3. Run the permission-copy and tool-error guard suites; the hint names no role.
4. Lint and type-check in `apps/api` and `packages/core`. Rebuild core (`npm run build` in `packages/core`) before running the API's integration test.

**Done when:** all the above pass, and the web build still type-checks against core (`npm run type-check` from the root).

**Risk:** core is shared with web. The change only loosens a refusal, so no web code depends on it, but run the root type-check.

---

## Slice 4 — Helm and the egress NetworkPolicy

**Files**

- Edit, in `deploy/helm/portalai`:
  - `values.yaml`: `outbound.allowedPrivateHosts: []` with the comment;
  - `values.schema.json`;
  - `templates/_env.tpl`: render the var when the list is non-empty;
  - `templates/_helpers.tpl`: `portalai.assertOutboundConfig`, plus a helper that turns a range entry into an ipBlock rule;
  - `templates/networkpolicy-egress.yaml`: one rule per range entry with a numbered non-80/443 port or `*`.
- Edit: `scripts/check-helm.mjs`.

**Steps**

1. **Tests** (spec Helm cases ≈ 9): the default; both ConfigMaps; the `config` refusal; IPv4 with a port; a bare address with `*` rendered as `/32`; IPv6 with a port; a hostname or default-port range adds no rule; a non-string entry refused by the schema. Run `npm run lint:helm`; they fail.
2. **Implement.** Green.

**Done when:** `npm run lint:helm` reports all chart checks passed.

**Risk:** string parsing in a template. Keep it to splitting on the last `:` after an optional `[...]`, and leave validation to the API's boot check.

---

## Slice 5 — Durable docs

**Files**

- Edit: `deploy/helm/portalai/README.md`:
  - the values table row;
  - *Egress* (rewrite the 80/443 bullet at `:610-617`);
  - the private-CA paragraph (`NODE_EXTRA_CA_CERTS`, #1365);
  - the multi-tenant note.
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`: §1 REST connector and webhook toolpack rows (`:20-21`), and the residency checklist (`:93`).

**Steps**

1. Write the docs.
2. Run `npm run lint:doc-pointers` and the permission-copy guard (it scans durable `docs/`).

**Done when:** both checks pass, and every surface in the spec's Docs list matches the shipped behaviour.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | parser, boot refusal, flag removed, release note | config suite; guard/port/parity suites green |
| 2 | guard matching, always-refused set, agent cache | guard suite (new + existing) |
| 3 | form ports, core literal check, hint copy | API unit + core unit + 1 integration file |
| 4 | Helm value, `config` refusal, NetworkPolicy rules | `lint:helm` |
| 5 | Helm README, security review | `lint:doc-pointers`, copy guard |

## Cross-slice notes

- **The release note lands in slice 1**, the first slice that changes `apps/api/src`, so `lint:release-notes` never fails the branch.
- **Rebuild core** after slice 3, before any local smoke. The dev servers run core's `dist`.
- **Security review is required** for this PR (external egress). Code review runs over the whole branch after slice 5.
- **Smoke needs a private host.** The dev container sits on the compose network at a private address (`172.18.0.x`; `hostname -I`). A local server bound there, such as `npm run webhook:toolpack` or a small JSON server, is reachable by that address, not as loopback. So the smoke doc can walk a REST connection and a toolpack against it, with and without an entry, and on a non-80/443 port. That is the end-to-end proof slice 3's integration test stands in for.

## Next step

Implementation starts on this branch with slice 1, tests first, once this plan is confirmed.
