# Failed transform reported as done — Spec

**Issue:** [EnterpriseBT/portal-ai#1489](https://github.com/EnterpriseBT/portal-ai/issues/1489) · **Discovery:** `docs/FAILED_TRANSFORM_REPORTED_AS_DONE.discovery.md`

Pins how an agent turn ends once it has started a bulk job, and what a failed transform's report tells the user and the model. Paths are under `apps/api/src/` unless they start with `apps/`, `packages/` or `docs/`.

## Key decisions (flag for review)

1. **Starting a bulk job closes the turn** (confirmed 2026-12-31). It applies to any tool whose result carries a `bulk-job-progress` block: transform, geocode and bulk action.
2. **One closing step is allowed when the same step also has something unexplained.** This refines the discovery, which ended the turn whatever else was called. A tool result that draws no block is hidden in the chat (`apps/web/src/components/PortalMessage.component.tsx:112`), so a refused second job would vanish without a word. In that case only, the model gets one more step to explain it, and **the server refuses every tool call in that step**.
3. **The refusal is ours, not the SDK's.** `toolChoice: "none"` was rejected: the Bedrock provider then removes all tool calls and results from the conversation, so the model couldn't see what it has to explain.
4. **The report gives counts and reasons**, built from the job's result. Reasons are quoted, capped data.
5. **An unrequested write in a later turn is made less likely, not impossible.** The prompt rule covers it; the server can't tell such a write from a requested one.
6. **Reconnect replay stays as it is** (discovery question 3). A reconnect before the turn is saved can replay the report as the reply. The report is true, and the saved turn appears on the next refetch. Skipping reports there would leave a crashed turn looking unanswered, so it would run again and start the job twice.

## Scope

### In scope

- The stop condition, the closing step and its tool refusal
- The failed report's text, failure reasons, and the status in the replayed note
- Descriptions of the three tools and their mirrors, and the system prompt
- A troubleshooting entry, `apps/api/CLAUDE.md` and a release note

### Out of scope

- Reports for geocode and bulk actions (follow-up ticket)
- Refusing empty geometries (#1482) and storing curved shapes
- Cost confirmations (#1490)
- `totalFailureMessage`'s wording on the Jobs page
- Confirming agent writes

## Surface

### Job-start detection — `services/portal.service.ts`

```ts
/** Whether a tool result started a bulk job. */
function startsBulkJob(toolName: string, output: unknown): boolean;
```

True when `resolveDisplayBlock(toolName, output)?.block.type === "bulk-job-progress"`. It reads the result's shape, so a refused start, which returns an error envelope, is false. Non-object outputs are false.

### Stop condition — `services/portal.service.ts`

```ts
export function endsOnStartedJob({ steps }: {
  steps: ReadonlyArray<{
    toolCalls: ReadonlyArray<{ toolName: string }>;
    toolResults: ReadonlyArray<{ toolName: string; output: unknown }>;
  }>;
}): boolean;
```

| Last step | Result |
|---|---|
| No step has started a job | `false` |
| An **earlier** step started a job (this was the closing step) | `true` |
| Started a job, and every call in the step has a result that draws a block | `true` |
| Started a job, and another call failed, was refused, or returned a plain value | `false`: one closing step follows |

`streamResponse` passes `stopWhen: [stepCountIs(10), endsOnSelfContainedBlocks, endsOnStartedJob]`.

### Closing step — `services/portal.service.ts`

```ts
/** One turn's flag: set once a step after a job start is being prepared. */
export interface TurnToolGate { closed: boolean }

export function gateTools<T extends Record<string, unknown>>(tools: T, gate: TurnToolGate): T;

export function narrationStepPrep(gate?: TurnToolGate): /* unchanged return type */;

export const STARTED_JOB_REMINDER: string;
```

- `narrationStepPrep` sets `gate.closed = true` when any earlier step started a job. That step's only reminder is `STARTED_JOB_REMINDER`, plus `EARLIER_RESULTS_REMINDER` when it already applies. `renderedBlockReminder` and `NEXT_TOOL_REMINDER` are left out, since both invite what this step must not do.
- `STARTED_JOB_REMINDER` says: a background job has started and its outcome isn't known; don't say it finished, succeeded or failed; explain only the step's other results, including any that were refused; no tool can run now.
- `gateTools` wraps each tool's `execute`. While `gate.closed` it doesn't run the tool and returns:

```ts
{ error: "A background job has started, so no other tool can run in this turn.", code: ApiCode.PORTAL_TURN_CLOSED_BY_JOB }
```

- It is applied inside `trackToolRuns`: `trackToolRuns(gateTools(builtTools, gate))`. A tool without an `execute` passes through unchanged.
- The gate is one object per turn, created in `streamResponse`. Nothing is shared between turns or instances.

`constants/api-codes.constants.ts` gains `PORTAL_TURN_CLOSED_BY_JOB`.

### Report text — `PortalService.notifyJobTerminal`

The signature doesn't change. For `status: "failed"`:

| Input | Text |
|---|---|
| `errorMessage` set | `Failed: <errorMessage>.`, as today, without doubling a final period |
| No `errorMessage`, `recordsProcessed > 0`, at most one target | `Failed: 0 of 1 record written.` / `Failed: 0 of 12 records written.` |
| The same, with more than one entry in `writesByTarget` | `Failed: 0 of 12 records written to every target.` |
| Neither | `Failed: the job did not complete.`, as today |

- "Written" is `recordsSucceeded`, or `0` if absent. A record counts only if every target took it, hence the wording for several targets.
- The order is: that sentence, then the reasons, then `targetWritesReport`, unchanged. The text never says that nothing changed.
- `completed` and `cancelled` keep their first sentence, and gain the reasons when they have failures.

```ts
/** The distinct reasons, quoted; "" when there are none. */
export function failureReasonsText(
  failures: ReadonlyArray<{ error: Record<string, unknown> }> | undefined
): string;
```

- One reason per distinct message: every failed write has the code `BULK_TRANSFORM_TARGET_UPSERT_FAILED` whatever its target or cause, so grouping by code would hide a second reason (code review). Key failures name a record in their message, so they give one example per code.
- At most three, then ` (and N more)`.
- The text is `error.message`, without a leading five-character SQLSTATE and colon, cut to 200 characters with `…`. It falls back to the code when there is no message.
- Each is passed through the existing `quotedLabel`, so it reads as data to the model and isn't rendered as markdown.
- Output: `Reason: <quoted>.` or `Reasons: <quoted>; <quoted>.`

Example: ``Failed: 0 of 1 record written. Reason: `"lwgeom_to_geojson: 'CircularString' geometry type not supported"`.``

The reasons are in the report itself, so `jobFailuresHistoryText` doesn't change. This replaces the discovery's "beside its code" and avoids giving the model each reason twice.

### Replayed note — `jobReportHistoryText`

```ts
export function jobReportHistoryText(
  jobReport: { jobId?: unknown; status?: unknown },
  text: string
): string;
```

Output: `[Job report from the platform, not written by you — job job-1, status: failed] …`. The status appears only when it is `completed`, `failed` or `cancelled`. It is already stored on every report since #1423, so older reports gain it too.

### Tool descriptions

In `tools/transform-entity-records.tool.ts`, `tools/bulk-geocode-records.tool.ts`, `tools/bulk-action-start.tool.ts` and their three entries in `packages/core/src/registries/builtin-toolpacks.ts`:

- **Add:** "Starting the job ends your turn: its outcome isn't known yet."
- **Transform only, add:** "A job report joins the conversation when it ends."
- **Remove:** "say it's queued, not started" and "so describe the job from it", which the agent can no longer act on. The widget already shows Queued.

The `queued`, `message` and `targets` result fields stay: later turns read them.

### System prompt — `prompts/system.prompt.ts`

Two rules in the stable part, beside "Describe what you did only from your tool calls":

- A note starting `[Job report from the platform` is how a background job ended. State that outcome, and for a failed job its reason. Without a report, the outcome is unknown: say so and point to the job's widget.
- When a job or a write fails, report it and stop. Don't change the data another way unless the user asks for that.

## Migration and seed

None. No schema, stored shape or endpoint changes.

## TDD test plan

Run with `npm run test:unit -- --testPathPattern <file>` in `apps/api` and `packages/core`. Tests are deterministic; there is no live-model evaluation.

### `apps/api/src/__tests__/services/portal.service.test.ts` (≈ 14)

- The options `streamResponse` passes to the SDK stop after a step that started a job, for each of the three tools (3)
- They carry on after a refused start; after a job start beside a refused call; and after one beside a plain value (3)
- They stop after a job start beside a table, after two job starts, and after the closing step (3)
- `gateTools` runs tools while open, refuses without calling `execute` when closed, and passes through a tool with no `execute` (3)
- The replayed note carries `status: failed`, and leaves out an unknown status (2)

### `apps/api/src/__tests__/services/portal-narration-step.contract.test.ts` (≈ 3)

Through the real `streamText`:

- A transform's progress result makes one model call and no second
- A job start beside a refused call makes a second call that has the reminder and the refused result
- A write tool called in that second step never executes, and no third call is made

### `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` (≈ 9)

- All records failed with a database message: counts and reason, no "did not complete"
- One record and several; several targets
- One reason per distinct message, one per key-failure code; more than three; a long message; a message with backticks and a newline; no message
- A completed job with failures gains the reason

### Prompt and descriptions (≈ 4)

- `__tests__/prompts/system.prompt.test.ts`: both rules are present
- The three tool test files: the description says the turn ends, and no longer says to describe the job

**Totals ≈ 30 cases.** Existing tests that pin the old note and descriptions change with them.

**Regression proof:** the `streamResponse` options, the contract test and `notifyJobTerminal` all exist before the fix, so their tests fail there on an assertion. The contract test must use the stop conditions the service passes, not import `endsOnStartedJob`, or it would fail only on the import.

## Acceptance criteria

- [ ] After a bulk transform, geocode or bulk action starts, the agent writes nothing about its outcome and changes nothing else in that turn
- [ ] A start that is refused still gets an explanation
- [ ] If one job starts and another is refused in the same step, the user is told about the refusal
- [ ] A transform where every record fails posts a report with the count and the reason, matching the card's **Failed**
- [ ] Asked "did that work?" after a failure, the agent says it failed and why
- [ ] A report for several targets doesn't imply that nothing was written when one target was
- [ ] A successful transform still posts its "Done" report

## Risks & rollback

- **Requests with several steps stop at the job.** Accepted: the next answer would read unfinished data. A troubleshooting entry explains it.
- **The user no longer reads how a transform matches its targets before it finishes.** The agent used to say so from `targets[].summary`. The final report still gives filled and added counts per target.
- **Fail mode.** If a job start weren't recognised, the turn would carry on as today. The detection is the one that draws the card, so a visible card always closes the turn.
- **Untrusted text.** A database message can quote a cell. It is quoted, capped and already visible in the same portal's failures table. The security review should confirm this.
- **Rollback:** revert the PR. No stored data changes shape.

## Files touched

- Edit: `services/portal.service.ts`, `constants/api-codes.constants.ts`, `prompts/system.prompt.ts`, the three tool files, `packages/core/src/registries/builtin-toolpacks.ts`, `packages/core/src/content/troubleshooting.util.ts`, `apps/api/CLAUDE.md`
- Edit: the seven test files above
- New: `release-notes/unreleased/1489-failed-transform-reported-as-done.md` (`kind: fix`)

## Next step

`docs/FAILED_TRANSFORM_REPORTED_AS_DONE.plan.md` slices this into three commits: the turn ending with its closing step, the report and its replay, then the descriptions, prompt, Help and release note.
