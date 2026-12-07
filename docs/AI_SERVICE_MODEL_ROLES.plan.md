# AI service and model roles — Plan

**This plan implements the role registry, operator overrides, boot guard, resolver and wrappers from the spec, then moves the six model call sites onto them one at a time. The work is TDD-sequenced so every intermediate commit still calls the same models.**

- Spec: [`AI_SERVICE_MODEL_ROLES.spec.md`](AI_SERVICE_MODEL_ROLES.spec.md)
- Discovery: [`AI_SERVICE_MODEL_ROLES.discovery.md`](AI_SERVICE_MODEL_ROLES.discovery.md)
- Issue: #1172 (epic #1175)

There are 7 slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1172-ai-service-model-roles`**, one feature in one PR (#1225, base `epic/ai-model-control`).

Run tests from each package, never with jest directly:

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
```

Each slice follows the same loop:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` in the touched packages.
5. Diff the `describe`/`it` names of every migrated suite against its pre-slice copy (the #848 lesson).
6. Commit.

Sequencing rationale:
1. The core registry is a leaf; everything names `AiModelRole`.
2. The config and boot guard depend only on the registry. The `INTERPRET_*` variables stay until their reader moves.
3. The service is built alongside the old exports, so nothing breaks.
4. The setup roles are the simplest wrapper consumers, and they take the `INTERPRET_*` removal with them.
5. `chart_codegen` retires `generateCode`.
6. The agent loop, the riskiest call site, goes last among the call sites.
7. Cleanup: deleting the old exports and adding the guard only works once nothing uses them.

The resolver from slice 3 is what #1176 and #1177 extend.

---

## Slice 1 — Core role registry

This slice adds `AI_MODEL_ROLES`, `AiModelRole`, `AI_MODEL_ROLE_INFO` and `AiAttribution` to `@portalai/core/registries`.

**Files**
- New: `packages/core/src/registries/ai-model-roles.ts`, the spec's core surface and its copy table.
- New: `packages/core/src/__tests__/registries/ai-model-roles.test.ts`.
- Edit: `packages/core/src/registries/index.ts`, to re-export the new file. Use relative imports with `.js` (core NodeNext build).
- New: `release-notes/unreleased/1172-ai-error-messages.md`. It is `kind: fix`, with the spec's sentence. It lands with the first shipped-source change so `lint:release-notes` never fails the branch.

**Steps**
1. **Tests (spec: core cases ≈ 3).** Six unique snake_case ids; a non-empty name and full-stop description for each; no model or vendor names. Run; they fail.
2. **Implement** the registry. Green.
3. `npm run build` in core (the api resolves core's `dist`), then lint, type-check and `npm run lint:release-notes`.

**Done when:** the core tests pass and `@portalai/core/registries` exports the types. Nothing consumes them yet.

**Risk:** none. Remember the `.js` extension on the new relative import.

---

## Slice 2 — Model list, role settings, env vars and boot guard

This slice adds `config/ai-models.config.ts`, the six `AI_MODEL_*` reads, and `assertAiModelConfig` wired into `start()` with `AI_MODEL_CONFIG_INVALID`. No call site reads it yet.

**Files**
- New: `apps/api/src/config/ai-models.config.ts`: `AI_MODELS`, `AI_ROLE_SETTINGS` (the spec's table, with the pricing comments on `agent` and `chart_codegen`), `AI_ROLE_ENV_VARS`, `AiModelConfigError`, `parseRoleOverride`, `roleModel` and `assertAiModelConfig`.
- New: `apps/api/src/__tests__/config/ai-models.config.test.ts`.
- Edit: `apps/api/src/environment.ts`: six raw `process.env.AI_MODEL_*` reads with no default. `INTERPRET_*` stays for now.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `AI_MODEL_CONFIG_INVALID`.
- Edit: `apps/api/src/index.ts`: its own try/catch after the deploy-mode block, with the fatal log and exit, and an info log of the resolved ids.
- Edit: `apps/api/.env.example`: the "AI model roles" block of six commented lines. Required now, because `env-example-parity` sees the new reads.
- Edit: `subprocessor-egress-parity.test.ts`: six `AI_MODEL_*` → `"anthropic"` entries. The `INTERPRET_*` entries stay until slice 4.

**Steps**
1. **Tests (spec: API config cases ≈ 10).** Defaults; a single-role override; empty and whitespace values refused with the variable and default named; an unknown value refused listing every id; the assert behaviour; table completeness; env-key coverage; unique ids. Run; they fail.
2. **Implement** the config module and environment reads. Green.
3. Run `env-example-parity.test.ts`, `subprocessor-egress-parity.test.ts` and `deploy-mode.test.ts`. All should be green.
4. Start the API by hand with `AI_MODEL_AGENT=nope npm run dev`. Confirm the fatal line and the exit, then that it boots unset. Record this in the commit message; it is the wiring check `index.ts` has no unit test for.
5. Lint and type-check.

**Done when:** the config cases pass, both parity tests pass, and a bad value refuses boot.

**Risk:** the `environment.ts` reads must stay literal `process.env.X`. A loop over `AI_ROLE_ENV_VARS` would hide them from both parity scans.

---

## Slice 3 — `resolveModel`, the wrappers, `AiCallError`, logging and the test hook

This slice adds the new service surface **beside** the old one. `providers`, `DEFAULT_MODEL`, `CODEGEN_MODEL` and `generateCode` keep working until slices 5 to 7 remove them.

**Files**
- Edit: `apps/api/src/services/ai.service.ts`:
  - `ResolvedModel`, `resolveModel`, `stream`, `generateText`, `generateObject`;
  - `toAiCallError`, `AiCallError`, `AiCallErrorKind`, `AI_CALL_ERROR_MESSAGES`;
  - `setModelForTesting` / `clearModelsForTesting`;
  - the `ai.usage` / `ai.error` log lines.
- New: `apps/api/src/__tests__/helpers/ai-mock-model.util.ts`: `mockObjectModel`, `mockTextModel`, `mockStreamModel`, `mockErrorModel`, `mockHangingModel`, `promptsOf`.
- Edit: `apps/api/src/__tests__/services/ai.service.test.ts`: the new cases. Its two existing `generateCode` cases stay until slice 5.
- Edit: `apps/api/package.json` and `package-lock.json`: declare `"ai": "^6.0.280"`. The service now imports `generateObject` and the error classes, so the dependency must be explicit. Run `npm install` twice and confirm the second run leaves the lock unchanged.

**Steps**
1. **Tests (spec: API service cases ≈ 22).**
   - `resolveModel`: attribution, reasoning-to-`providerOptions` for `chart_codegen` only, timeouts and retries from the table.
   - `generateText` / `generateObject`: the return shape, the settings reaching `doGenerateCalls`, the usage log fields with `null` for absent counts.
   - `stream`: synchronous attribution, the usage log at finish with `steps`, the error log on an error chunk.
   - The classification table, plus `RetryError` unwrapping.
   - The secret-fragment leak checks.
   - A hanging-model timeout under fake timers.
   - The hook's guard outside `NODE_ENV=test`.

   Run; they fail.
2. **Implement.** Keep `getAnthropic`/`buildAnthropicSettings` untouched; their tests must still pass. Green.
3. Lint and type-check.

**Done when:** every service case passes and the old exports still compile and pass their existing tests. No call site has changed.

**Risk:** fake timers with the SDK's own timeout plumbing. If `jest.useFakeTimers` doesn't drive the SDK's `AbortSignal.timeout`, test the timeout with a hanging model under a real 50 ms override. Add a test-only `setRoleSettingsForTesting` only if that proves necessary, and record that in the spec.

---

## Slice 4 — Setup roles: interpret, field classifier, transform and filter suggesters

This slice moves the four `generateObject` callers onto `AiService.generateObject`. It renames the `.haiku.ts` files, threads `organizationId`, and retires `INTERPRET_*` and the two `__set…ForTesting` setters.

**Files**
- Rename (with `git mv`, then edit):
  - `adapters/rest-api/classifier.haiku.ts` → `classifier.ai.ts`
  - `adapters/rest-api/jsonata-suggest.haiku.ts` → `jsonata-suggest.ai.ts`
  - `services/curated-view-filter-suggest.haiku.ts` → `curated-view-filter-suggest.ai.ts`
  - each file's test
  - every importer
- Edit:
  - `services/spreadsheet-parsing-llm.service.ts`: its options shrink and gain `organizationId`.
  - `services/layout-plan-interpret.service.ts`: `organizationId: orgId` replaces the `INTERPRET_*` lines.
  - `adapters/rest-api/classifier.types.ts`, `classifier.stub.ts` and `rest-api.adapter.ts` (:1532): the `classify` context parameter.
  - `adapters/rest-api/jsonata-suggest.types.ts` and `routes/connector-instance.router.ts`: `organizationId` on the suggester input.
  - `services/curated-view-filter-sql.service.ts` (:119): `organizationId`.
- Edit:
  - `environment.ts` and `.env.example`: remove `INTERPRET_*`.
  - `subprocessor-egress-parity.test.ts`: remove the two `INTERPRET_*` entries.
- Tests:
  - `classifier.ai.test.ts`, `jsonata-suggest.ai.test.ts`, `curated-view-filter-suggest.ai.test.ts`, `spreadsheet-parsing-llm.service.test.ts`, `layout-plan-interpret.service.test.ts` and `rest-api.adapter.test.ts` all move onto `setModelForTesting` and the mock helpers.
  - The integration suites `connector-instances.suggest-transform.integration.test.ts` and `curated-view.router.integration.test.ts` make the same move.

**Steps**
1. **Tests (spec: migrated-suite rows for these files, and the 2 integration cases).**
   - Add the new cases first against the old code: org id in `ai.usage`, the `AiCallError` → `ClassifierError("timeout")` mapping, fixed copy in the suggest errors and in the transform 502, `usage.modelId` from attribution.
   - Then swap each suite's seam for the mock model.
   - Run; the new cases fail.
2. **Implement** one file at a time, re-running its suite after each.
3. Diff the test names per suite: the existing names must survive, plus the new ones.
4. Run the two integration suites and the five `configureRestApiAdapterDeps` suites; they must be unchanged and green.
5. Lint and type-check.

**Done when:**
- none of the four files imports from `ai` or reads `AiService.providers`;
- `grep -rn INTERPRET_ apps/api deploy docs` finds only phase docs;
- every listed suite is green with the same names plus the additions.

**Risk:** this is the largest slice (≈ 70 seam uses). If it runs long, split it at the file boundary into 4a (interpret + classifier) and 4b (the two suggesters + integration). Each half stays green on its own.

---

## Slice 5 — `chart_codegen`

`visualize_d3` calls `AiService.generateText({ role: "chart_codegen", … })`. This slice removes `generateCode` and `VisualizeD3Deps.generateCode`.

**Files**
- Edit: `tools/visualize-d3.tool.ts`: the codegen call, the fixed-copy catch, and the `organizationId` the tool's `build` already has.
- Edit: `services/ai.service.ts`: delete `generateCode`, `GenerateTextFn`, `CodegenEffort`, `CODEGEN_MODEL` and its getter, and the "codegen usage" log line.
- Edit: `__tests__/tools/visualize-d3.tool.test.ts`, `visualize-d3.colour-log.test.ts` and `ai.service.test.ts` (its two `generateCode` cases are replaced by the `chart_codegen` reasoning case from slice 3).
- Edit: `tool-error-text.guard.test.ts` (:89-94): the allowlist reason becomes "AiCallError carries fixed copy".

**Steps**
1. **Tests.**
   - A provider failure returns `VISUALIZE_D3_CODEGEN_FAILED` with the `unavailable`/`provider_error` copy.
   - The codegen prompt and system still reach the model, read with `promptsOf`.
   - The retry-on-invalid-program loop still runs. A mock model answers with a bad program, then a good one.

   Run; they fail.
2. **Implement.** Green.
3. Diff the test names, then lint and type-check.

**Done when:** the `visualize_d3` suites pass on the mock model, and `generateCode` is gone.

**Risk:** the colour-log test may depend on the exact `generateCode` deps shape. Migrate it, keeping its assertions on the program output.

---

## Slice 6 — The agent loop

`PortalService` streams through `AiService.stream({ role: "agent", organizationId, … })`. Error chunks and thrown errors send fixed copy, and usage and attribution are logged.

**Files**
- Edit: `services/portal.service.ts` (:1181, :1209-1219, :1231-1238).
- Edit: `__tests__/services/portal.service.test.ts`. Move it off `jest.unstable_mockModule("ai")` and the `ai.service.js` mock, onto `mockStreamModel` / `mockErrorModel`. Keep the `stepCountIs` behaviour real.

**Steps**
1. **Tests.**
   - An error chunk sends `AI_CALL_ERROR_MESSAGES[kind]` and never the provider text.
   - A thrown error does the same.
   - `ai.usage` is logged once at finish, with `steps`.
   - Attribution is logged with `portalId` at turn start.
   - The call carries the agent timeout, `{ stepMs, chunkMs }`, read through the mock's `doStreamCalls`.

   Run; they fail.
2. **Migrate** the existing ≈ 20 `mockStreamText` cases to stream mocks. Implement the call site. Green.
3. Run `portal-narration-step.contract.test.ts`, `portal-tool-error.contract.test.ts` and `ai-sdk-zod.guard.test.ts` **unchanged**.
4. Diff the test names, then lint and type-check.

**Done when:** the portal suite and both contract tests pass, and the agent's `streamText` options match today's apart from the added `timeout`.

**Risk:** stream-mock fidelity. The old tests stubbed `fullStream` directly; a `MockLanguageModelV3` stream goes through the real SDK, so a test that relied on an impossible chunk order will need rewriting. That is a fidelity gain, but note any case whose assertion changed meaning.

**As built (code review):** the agent role has no timeout. In AI SDK 6.0.280 the step and chunk timers also run while the step's tools execute, so `{ stepMs, chunkMs }` ended a turn in the middle of a slow tool; `ai.service.test.ts` now pins a four-minute tool finishing. A caller's own abort is `cancelled`, not `timeout`; `visualize_d3` passes the turn's abort signal to codegen; a failure in the portal's own chunk handling sends its own fixed copy instead of the AI service's.

**As built:** `portal.service.test.ts` mocks `AiService.stream` (the boundary `PortalService` now calls) instead of moving to `mockStreamModel`. Its cases script `fullStream` chunks that no real SDK stream emits (a `tool-result` with no tool run), so a mock-model rewrite would have dropped unit-level coverage of the chunk handlers. The real-SDK path stays pinned by the two contract tests, and the wrapper by `ai.service.test.ts`. This replaces a jest module mock that was already there (`ai`), not a production seam.

---

## Slice 7 — Cleanup, boundary guard, dependencies and docs

This slice removes the last old exports, enforces the boundary, drops the unused provider and brings every doc in line with the code.

**Files**
- Edit: `services/ai.service.ts`: delete `DEFAULT_MODEL` with its getter, `providers` and `AiStreamResult`. Delete any leftover `Generate*Fn` seam types elsewhere.
- New: `apps/api/src/__tests__/ai-provider-boundary.guard.test.ts`.
- Edit: `apps/api/package.json` and `package-lock.json`: remove `ollama-ai-provider-v2`. Do the double install check.
- Docs:
  - `deploy/helm/portalai/values.yaml`: six commented examples under `config:`;
  - `deploy/helm/portalai/README.md`: the `config` row and the Egress "LLM" bullet;
  - `docs/DEPLOYMENT_SECURITY_REVIEW.md` §1: per-role rows;
  - `docs/TIER_PRICING_MODEL.md`: :9, :24, §7 step 1 and the re-run note, and :33/:78 citing `ai.usage`.

**Steps**
1. **Tests (spec: guard cases ≈ 4).** The current tree passes, and synthetic violations fail with file and line. Run against slice 6's tree. It should already pass apart from the old exports' references; if it fails, a missed caller remains.
2. **Delete** the old exports. Type-check finds any remaining caller. Green.
3. Remove ollama, then run the root `npm run build`, `lint` and `type-check`, plus the full api `test:unit`. The full unit run is justified here: the dependency removal touches the whole package.
4. Run `helm lint` / `helm template` on the chart to confirm the values comments render nothing new.
5. Update the docs and run `npm run lint:doc-pointers` if any doc cites a path.

**Done when:**
- the guard passes;
- `grep -rn "providers.anthropic\|DEFAULT_MODEL\|generateCode\|ollama" apps/api/src` is empty;
- the root build, lint and type-check are green;
- the docs name the six variables and no `INTERPRET_*`.

**Risk:** removing ollama could drop a transitive dependency something else resolved by accident. The root build plus the full api unit run catch that.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | Core role registry + release note | core tests, core build, `lint:release-notes` |
| 2 | Model list, role settings, `AI_MODEL_*`, boot guard | config tests, both parity tests, manual boot refusal |
| 3 | `resolveModel`, wrappers, `AiCallError`, logs, mock-model hook, `ai` declared | service tests; old exports still green |
| 4 | Four setup roles migrated, renamed, `INTERPRET_*` and setters removed | migrated suites + 2 integration suites, names diffed |
| 5 | `chart_codegen` migrated, `generateCode` removed | `visualize_d3` suites |
| 6 | Agent loop migrated | portal suite + 2 contract tests unchanged |
| 7 | Old exports deleted, boundary guard, ollama dropped, docs | guard, root build/lint/type-check, full api unit run |

## Cross-slice notes

- **Core `dist`.** After slice 1, rebuild core before running api tests. The api resolves `@portalai/core` from `dist`, and the dev server keeps the stale copy until it restarts.
- **Parity tests move in two steps.** The `AI_MODEL_*` entries arrive in slice 2, and the `INTERPRET_*` removal in slice 4. Each slice leaves `env-example-parity` and `subprocessor-egress-parity` green.
- **Test-name diffs** apply to every migrated suite in slices 4 to 6. Save the names before editing (`grep -hoE "it\\(\"[^\"]+\"" <file>`), then compare.
- **Docs.** Slices 2 and 4 keep `.env.example` and the egress map in step. Slice 7 carries the Helm, security-review and pricing docs. No Help, glossary or marketing surface changes, because roles don't reach users until #1178/#1180. The release note is in slice 1.
- **Deferred:** no API response gains attribution, and nothing persists it (#1179). Usage logs are not a ledger (spec decision 8).

## Next step

Implementation starts on this branch with slice 1, tests first and one commit per slice, once this plan is confirmed.
