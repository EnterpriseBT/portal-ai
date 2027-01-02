# Failed transform reported as done — Plan

**Ends an agent turn once it has started a bulk job, makes a failed transform's report say what happened, and brings the agent's instructions and the docs in line. TDD-sequenced.**

Spec: `docs/FAILED_TRANSFORM_REPORTED_AS_DONE.spec.md`. Discovery: `docs/FAILED_TRANSFORM_REPORTED_AS_DONE.discovery.md`. Issue: #1489.

Three slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `fix/1489-failed-transform-reported-as-done`**: one bug, one PR.

Run only the touched test files, from each package (never jest directly; the scripts set the `NODE_OPTIONS` ESM needs):

```bash
cd apps/api && npm run test:unit -- --testPathPattern 'portal.service|started-job'
cd packages/core && npm run test:unit -- --testPathPattern 'builtin-toolpacks|content'
```

Each slice: (1) write failing tests; (2) smallest change to green them; (3) focused run; (4) `npm run lint && npm run type-check` at the boundary; (5) next slice.

Sequencing rationale:

- **Slice 1** closes the turn. It's the server-side fix for both reported faults, and depends on nothing else.
- **Slice 2** fixes the report. It's independent of slice 1, and comes second because it matters once the turn can no longer claim an outcome itself.
- **Slice 3** updates the instructions and docs, which describe what slices 1 and 2 do.

---

## Slice 1 — Starting a bulk job closes the turn

**Files**

- Edit: `apps/api/src/services/portal.service.ts` — `startsBulkJob`, `endsOnStartedJob`, `TurnToolGate`, `gateTools`, `STARTED_JOB_REMINDER`; `narrationStepPrep(gate?)`; wire all of it in `streamResponse`.
- Edit: `apps/api/src/constants/api-codes.constants.ts` — `PORTAL_TURN_CLOSED_BY_JOB`.
- Edit: `apps/api/src/__tests__/services/portal.service.test.ts`.
- New: `apps/api/src/__tests__/services/portal-started-job.contract.test.ts` — the real `streamText`.
- New: `release-notes/unreleased/1489-failed-transform-reported-as-done.md` — `kind: fix`.

**Steps**

1. **Tests in `portal.service.test.ts` (spec: stop condition and gate).** Run a turn, take the options from `mockAiStream.mock.calls.at(-1)`, and check its behaviour through `stopWhen`, `prepareStep` and `tools`:
   - Stops after a started job, for each of the three tools; after a job beside a table; after two jobs.
   - Carries on after a refused start, after a job beside a refused call, and after a job beside a plain value.
   - Once `prepareStep` has run after a job start, calling a tool from the options returns `PORTAL_TURN_CLOSED_BY_JOB` and never reaches the tool. Before that, tools run.
   - The step after the closing step doesn't happen.

   Run; fail on the assertions. Don't import the new helpers here: an ESM import of a missing export fails the whole file against the pre-fix source, and these tests are the regression proof.
2. **Tests in the new contract file (spec: contract, 3 cases).** A scripted `MockLanguageModelV3`, as in `portal-narration-step.contract.test.ts`, given `endsOnStartedJob`, `narrationStepPrep(gate)` and `gateTools`:
   - A progress result makes exactly one model call.
   - A job beside a refused call makes a second call, which receives `STARTED_JOB_REMINDER` and the refused result.
   - A write tool called in that second step never executes, and there is no third call.
3. **Implement.** `startsBulkJob` goes through `resolveDisplayBlock`, so the card and the turn's end can't disagree. Create the gate per turn, and wrap as `trackToolRuns(gateTools(builtTools, gate))`. Green.
4. Write the release note. Lint and type-check.

**Done when:** both files pass, and the existing `endsOnSelfContainedBlocks` and narration tests pass unchanged.

**Risk:** the cancel path. `settleToolRuns` reads the runs `trackToolRuns` recorded, so the gate must sit inside that wrapper. The existing cancel tests cover it; run the whole `portal.service` file.

---

## Slice 2 — A failed report says what happened

**Files**

- Edit: `apps/api/src/services/portal.service.ts` — `failureReasonsText`; the text in `notifyJobTerminal`; `jobReportHistoryText` with the status.
- Edit: `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts`.
- Edit: `apps/api/src/__tests__/services/portal.service.test.ts` — the replay cases.

**Steps**

1. **Tests through `notifyJobTerminal` (spec: ≈ 9 cases).**
   - One failed record with a database message gives the spec's example text, without "the job did not complete".
   - Several records; several targets ("written to every target").
   - One reason per code; more than three codes; a message over 200 characters; one with a backtick and a newline; one with no message.
   - A completed job with failures gains the reason after its "Done" sentence.
   - An `errorMessage` ending in a period isn't given a second one.
2. **Tests through `getPortal`'s replay (spec: 2 cases).** The note carries `status: failed`; an unknown status is left out. Update the existing cases that pin the old note.
3. **Implement**, reusing `quotedLabel`. The worker doesn't change: it already passes `partialFailures`. Green.
4. Lint and type-check.

**Done when:** both files and `jobs.worker.test.ts` pass, with `jobs.worker.ts` untouched.

**Risk:** exact-string tests elsewhere that pin a report. Search the tests for `Job report from the platform` and `Failed:` before finishing.

---

## Slice 3 — Instructions, Help and developer docs

**Files**

- Edit: `apps/api/src/tools/transform-entity-records.tool.ts`, `bulk-geocode-records.tool.ts`, `bulk-action-start.tool.ts` — descriptions.
- Edit: `packages/core/src/registries/builtin-toolpacks.ts` — the three mirrors, worded the same.
- Edit: `apps/api/src/prompts/system.prompt.ts` — the two rules in the stable part.
- Edit: `packages/core/src/content/troubleshooting.util.ts` — one entry.
- Edit: `apps/api/CLAUDE.md` — one bullet under "Async Job State & Data Locking".
- Edit: `apps/api/src/__tests__/prompts/system.prompt.test.ts` and the three tool test files.

**Steps**

1. **Tests (spec: ≈ 4 cases).** Both prompt rules are present. Each description says that starting the job ends the turn, and none still says "describe the job from it" or "say it's queued". Run; fail.
2. **Implement** the wording. Green.
3. **Troubleshooting entry.** Symptom: "The assistant stopped after starting a bulk job". Cause: its result isn't known until the job ends. Fix: watch the job's card, then ask for the next step. Add aliases for "did only the first step" and "stopped halfway".
4. **`apps/api/CLAUDE.md` bullet.** A tool result with a `bulk-job-progress` block closes the turn, so a new bulk tool gets this from its result shape.
5. Build core, then lint and type-check at the root, since core content and registry changes reach web and site.

**Done when:** the focused tests, core's content and registry tests, and the root `npm run build` pass.

**Risk:** the stable prompt changes, so the first turn after a deploy rebuilds its cached prefix once. Expected.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Turn closes on a started job; one closing step with tools refused | `portal.service.test.ts`, the new contract file |
| 2 | Report with counts and reasons; status in the replay | `notify-job-terminal`, replay cases |
| 3 | Descriptions, mirrors, prompt, troubleshooting, `CLAUDE.md` | Prompt and tool tests, core tests, root build |

## Cross-slice notes

- **Regression proof.** Slice 1's `portal.service.test.ts` cases and slice 2's cases go through interfaces that exist today, so they fail on assertions against the pre-fix source. The new contract file imports new helpers, so it fails there on the import. It isn't part of the proof, and `/smoke` should say so.
- **No live-model tests.** The smoke walk covers how the agent actually words things.
- **Reproducing the failure.** Ask for a transform that writes `ST_GeomFromText('CIRCULARSTRING(0 0,1 1,2 0)', 4326)` (`ST_LineToCurve` isn't in the function library, so a transform using it is refused before it starts) to a geometry column. On the slot's PostGIS the column type accepts the curve and `ST_AsGeoJSON` refuses it: "'CurvePolygon' geometry type not supported". `/smoke` should use this.
- **#1490 follows this ticket** and edits the same tool file and prompt, so it should branch after this merges.
- **Follow-up to file:** geocode and bulk actions post no report to the agent.

## Next step

Implementation begins on this branch with slice 1, once this plan is confirmed. After slice 3: `/maid`, then `/code-review`.
