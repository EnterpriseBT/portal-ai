# Restrict API egress — Plan

**TDD-sequenced implementation of the port rule (runtime in `guardedFetch`, static at every create/update/test path), the pre-enforcement inventory, the SaaS security-group egress rules, the opt-in Helm `NetworkPolicy`, and the docs.**

Spec: `docs/RESTRICT_API_EGRESS.spec.md`. Discovery: `docs/RESTRICT_API_EGRESS.discovery.md`. Issue: #1163. Builds on `guardedFetch` (#931) and #1160's network posture (private subnets + NAT), both on `main`.

Six slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1163-restrict-api-egress`**, one feature and one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly, per `feedback_use_npm_test_scripts`):

```bash
cd apps/api && npm run test:unit
cd apps/api && npm run test:integration
cd packages/devops-cli && npm run test:unit
cd packages/core && npm run test:unit
npm run lint:helm            # root
```

Each slice:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary.
5. Move to the next slice.

Sequencing rationale: the order follows the rollout, so a refused port always fails with the named message before the network starts dropping it.

- **Slice 1:** the runtime rule, a leaf change in `guardedFetch` plus its three refusal mappings. Existing connections on another port fail clearly from here on. It carries the release note (the first shipped-source change).
- **Slice 2:** the static check at the five paths where a URL is submitted, plus `REST_API_URL_PORT_NOT_ALLOWED`. It depends on slice 1's `disallowedPort`.
- **Slice 3:** the read-only inventory script. It reuses `disallowedPort`, and is run in both envs and recorded on #1163. That recording gates the PR's merge, because the merge applies the SG rules to dev.
- **Slice 4:** the security-group egress rules and their parity guard. Pure infra, independent of the app code, but sequenced after the app rule per the rollout.
- **Slice 5:** the Helm `NetworkPolicy` behind its off-by-default flag. Independent; last of the code because it only matters to residency installs.
- **Slice 6:** the docs and the troubleshooting entry, which describe the finished behaviour.

No migration and no seed.

---

## Slice 1 — `disallowed-port` in `guardedFetch` and its runtime mappings

The guard refuses any hop on a port other than 80/443, with the address check's carve-outs, and every caller turns that into a named refusal.

**Files**

- **Edit `apps/api/src/utils/guarded-fetch.util.ts`:**
  - the `"disallowed-port"` reason, in `OutboundBlockReason`, `OUTBOUND_BLOCK_REASONS` and `describe()`;
  - `ALLOWED_PORTS` and `disallowedPort(url)`;
  - the check in `assertHopAllowed`.
- **Edit `apps/api/src/adapters/rest-api/fetch.util.ts`:** `BLOCKED_MESSAGES["disallowed-port"]`.
- **Edit `apps/api/src/services/toolpack-registration.service.ts`:** the `blockedToApiError` arm.
- **Edit `apps/api/src/constants/api-codes.constants.ts`:** `TOOLPACK_URL_PORT_NOT_ALLOWED`. The runtime toolpack arm needs it; `REST_API_URL_PORT_NOT_ALLOWED` lands in slice 2 with its first user.
- **Edit `apps/api/src/__tests__/utils/guarded-fetch.util.test.ts`**, plus the mapping tests beside `fetch.util` and `toolpack-registration.service`.
- **New `release-notes/unreleased/1163-restrict-api-egress.md`:** `kind: update`, along the lines of "Toolpack and REST API connection URLs must use port 80 or 443; a URL on another port is refused with a message saying so."

**Steps**

1. **Tests (spec cases 1–6, 9–11, 15):**
   - `disallowedPort` across schemes and explicit ports, and the loopback and `DISABLE_OUTBOUND_URL_GUARD` carve-outs (set `NODE_ENV` and the env flag per case, as the existing guard tests do);
   - `guardedFetch` refusing `:8443` before connecting, and on a redirect hop;
   - `findOutboundBlock` recovering the tag;
   - the REST, toolpack and `outboundRefusal` mappings;
   - the integration case of a REST sync on a stored `:8443` instance failing unrecoverable with `REST_API_URL_BLOCKED` (in `connector-sync` processor tests).

   Run them and confirm they fail.
2. **Implement** the reason, the helper, the hop check and the two mappings, then run the tests to green.
3. Lint and type-check. Run the full `guarded-fetch`, REST and toolpack suites, since the carve-out must keep every existing mock-server test green.

**Done when:** cases 1–6, 9–11 and 15 pass, and the existing outbound and REST suites stay green with no test changed.

**Risk:** a test helper that serves on a non-loopback host under `NODE_ENV=test`. Check the REST and toolpack fixtures' hosts; the guard already rejects non-loopback private addresses there, so none should exist.

---

## Slice 2 — The static check where a URL is submitted

The form-time `400`, closing the gap where REST `baseUrl` was never validated server-side.

**Files**

- **New `apps/api/src/utils/allowed-port.util.ts`:** `assertAllowedPort(raw, code)`.
- **Edit `apps/api/src/constants/api-codes.constants.ts`:** `REST_API_URL_PORT_NOT_ALLOWED`.
- **Edit `apps/api/src/routes/toolpacks.router.ts`:** register and PATCH (`assertEndpointPorts`), plus their `@openapi` entries. Refresh is covered at runtime by slice 1 (see the spec's call-site table).
- **Edit `apps/api/src/routes/connector-instance.router.ts`:** create, probe-endpoint-draft and preview-endpoint-page, plus their `@openapi` entries. PATCH takes no `config`; test-connection is covered at runtime by slice 1.
- **New `apps/api/src/__tests__/utils/allowed-port.util.test.ts`.**
- **Edit** the integration tests for `toolpacks.router` and `connector-instance.router` (in `src/__tests__/__integration__/routes/`).

**Steps**

1. **Tests (spec cases 7–8, 12–14):**
   - the helper's throw, its details and the carve-outs;
   - per route, a `:8443` URL refused with the right code and nothing stored, and the same URL on 443 passing through to existing behaviour (the fetch mocked as the suites already do).

   Run them and confirm they fail.
2. **Implement** the helper and the five calls. Each call goes after the body or query parse and before any fetch or write; `PATCH` checks only when the URL is present. Run the tests to green.
3. Lint and type-check. `route-authorization.map.ts` needs no change (no new routes).

**Done when:** cases 7–8 and 12–14 pass, and the web's existing `FormAlert` paths show the new messages. The messages are server text, so there's no web change.

**Risk:** a REST create path where `config.baseUrl` arrives under another key. The check reads `config.baseUrl` only when it's a string; a probe test confirms the field name.

---

## Slice 3 — The inventory script, run and recorded

Finds any existing toolpack or REST connection on another port before the network enforces it.

**Files**

- **New `apps/api/src/scripts/inventory-outbound-ports.ts`.** A pure `pickDisallowed(rows)` filter, built on `disallowedPort` with production semantics, is exported for the test. `main()` queries `organization_toolpacks` and REST `connector_instances` (soft-deleted rows excluded) and prints JSON.
- **New `apps/api/src/__tests__/scripts/inventory-outbound-ports.test.ts`.**

**Steps**

1. **Tests:** `pickDisallowed` keeps a `:8443` toolpack and a `:8080` REST URL; drops 80/443, default ports and malformed URLs. It applies production semantics, so loopback isn't exempt in the inventory. Run them and confirm they fail.
2. **Implement**, then run the tests to green.
3. Lint and type-check.
4. **Run it** against app-dev and prod (read-only, `portalops`/psql-style env, run by the operator on the user's go-ahead). Record the result on #1163, ids only, with a plan for each hit: contact the org, or recorded acceptance.

**Done when:** the test passes and the inventory result is recorded on #1163. That recording is a merge precondition.

**Risk:** none to the app. The script only reads.

---

## Slice 4 — Security-group egress rules and the parity guard

The network layer: the API and bastion keep only what they use.

**Files**

- **Edit `infra/cloudformation/backend.yml`:** `ECSSecurityGroup.SecurityGroupEgress`, four rules.
- **Edit `infra/cloudformation/bastion.yml`:** `BastionSecurityGroup.SecurityGroupEgress`, two rules. The description is unchanged, since changing it would replace the group.
- **Edit `packages/devops-cli/src/__tests__/deploy-parity.test.ts`:** cases 16–18, beside "the network posture stays private (#1160)".

**Steps**

1. **Tests (spec cases 16–18):**
   - exact egress for both SGs;
   - every SG across the templates declares egress or is in the exemption list with its reason (`DBSecurityGroup`, `CacheSecurityGroup`, `ALBSecurityGroup`).

   Run them and confirm they fail.
2. **Implement** the rules, then run the tests to green. `validate-template` on both templates.
3. Lint and type-check.

**Done when:** cases 16–18 pass and both templates validate.

**Risk:** an unlisted dependency on another port. The survey found none; the post-merge app-dev smoke checks subprocessors, DB, Redis, a sync, `verify-login` and a bastion tunnel before prod. Rollback is reverting the egress blocks.

---

## Slice 5 — The Helm egress `NetworkPolicy` behind its flag

Residency's opt-in equivalent.

**Files**

- **Edit `deploy/helm/portalai/values.yaml`:** `networkPolicy.egress.{enabled: false, dnsNamespace, extraEgress}`.
- **New `deploy/helm/portalai/templates/networkpolicy-egress.yaml`.**
- **Edit `scripts/check-helm.mjs`:** scenarios 19–22.
- **Edit `deploy/helm/portalai/README.md`:** the values rows, and the "## Egress" section.
- **Edit `deploy/helm/portalai/values.schema.json`:** `networkPolicy.egress` typed, so a non-boolean `enabled` fails rather than rendering a policy (added in slice 5, with a reject scenario).

**Steps**

1. **Tests (spec cases 19–22):**
   - off renders nothing;
   - on with bundled services renders exactly the documented rules;
   - on with external Postgres `:6543`, `rediss://…:6380` and an object store at `:9000` renders those ports;
   - `extraEgress` appears verbatim.

   Run `npm run lint:helm` and confirm they fail.
2. **Implement** the template. Port parsing from `redis.external.url` and `objectStorage.external.endpoint` uses `urlParse`, defaulting to 6379 / the scheme's port. Run the tests to green.
3. `npm run lint:helm` green.

**Done when:** cases 19–22 pass and `helm lint` is clean.

**Risk:** a cluster whose DNS isn't in `kube-system`. `dnsNamespace` is the knob, and the README says so.

---

## Slice 6 — Docs and the troubleshooting entry

Every surface that describes egress or URL rules matches the code.

**Files**

- **Edit `docs/DEPLOYMENT_SECURITY_REVIEW.md`:**
  - the SaaS "Network egress" row recorded as a control;
  - the §4 checklist row asking for the Helm flag decision;
  - a §1 note on the SNS subscribe fetch.
- **Edit `docs/CUSTOM_TOOLPACK_INTEGRATION.md`:** the "URL requirements" **Port** bullet.
- **Edit `packages/core/src/content/troubleshooting.util.ts`:** the refusal entry, with its aliases.
- **Edit `packages/core/src/__tests__/content/help-findability.test.ts`:** a paraphrase fixture.

**Steps**

1. **Tests (spec case 23):** the paraphrase "my toolpack url port isn't allowed" finds the entry. Run it and confirm it fails.
2. **Implement** the entry and the doc edits, then run the tests to green.
3. Lint and type-check; `npm run lint:doc-pointers`. The permission-copy guards scan core content and durable docs: the entry names no role.

**Done when:** case 23 passes, and the security review's egress row no longer reads `confirm`.

**Risk:** none.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | `disallowed-port` in the guard; REST, toolpack and tool mappings; release note | cases 1–6, 9–11, 15; existing outbound suites green |
| 2 | `assertAllowedPort` at the 5 submit paths; `REST_API_URL_PORT_NOT_ALLOWED` | cases 7–8, 12–14 |
| 3 | Inventory script; run in both envs | script test; **result recorded on #1163** |
| 4 | ECS and bastion SG egress; parity guard | cases 16–18; `validate-template` |
| 5 | Helm `NetworkPolicy` (off by default) | cases 19–22; `lint:helm` |
| 6 | Security review, toolpack guide, troubleshooting | case 23; doc-pointer lint |

## Cross-slice notes

- **Merge precondition:** slice 3's inventory result is on #1163 before the PR merges, because the merge's `deploy-dev` applies slice 4's SG rules to app-dev. Prod gets them at its release.
- **Smoke (after merge, per the spec's acceptance criteria):**
  - from a running API task (`ecs execute-command`), a non-80/443 connection times out and each subprocessor answers over HTTPS;
  - DB, Redis, a connector sync and `verify-login` are green;
  - `portalops db psql` works through the bastion;
  - the refusal messages appear in the toolpack and REST dialogs.
- **Release note:** added in slice 1 (`kind: update`), so `lint:release-notes` passes from the first shipped-source commit.
- **Doc sync:** slice 6 covers the security review, the toolpack guide and troubleshooting. Slice 5 covers the Helm README. `CLAUDE.md` needs no change: no convention changes.
- **`ApiCode`s** land with their first user (slice 1: toolpack; slice 2: REST), so no slice carries an unused code.

## Next step

Implementation begins on this branch with slice 1, tests first, once discovery, spec and plan are confirmed.
