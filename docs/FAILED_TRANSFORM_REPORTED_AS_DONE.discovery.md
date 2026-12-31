# Failed transform reported as done — Discovery

**Issue:** [EnterpriseBT/portal-ai#1489](https://github.com/EnterpriseBT/portal-ai/issues/1489)

**Why this exists.** In a walk on 2026-12-31, a bulk transform failed with 0 records written. The agent told the user it "completed with no failures" while the job card said **Failed**. In one run it also set the record to an empty shape, which nobody asked for, and reported that as success. The user ends up believing in a change that didn't happen and not knowing about one that did.

The issue guesses that the agent misreads the job's final status. The code says otherwise: **the turn that starts a job never receives a final status**. This is the change that stops an agent turn from speaking, or acting, past a job whose outcome it can't know, and makes the later report say plainly what happened.

Paths below are under `apps/api/src/` unless they start with `apps/` or `packages/`.

## The current shape

### The turn that starts the job

| Piece | Location | Note |
|---|---|---|
| Enqueue result | `tools/transform-entity-records.tool.ts:928` | `jobId`, `expectedRecords`, `estimatedSeconds`, `queued`, `message`, `targets`, progress block. No status, and nothing says the outcome is unknown |
| Message | same, `:933` | "Importing N records. ETA Ns." |
| Tool description | same, `:271` | "describe the job from it" |
| Turn end | `services/portal.service.ts:1685` | Ten steps, or `endsOnSelfContainedBlocks` (`:393`) |
| Reminder for the next step | `services/portal.service.ts:424` | "If it answers the user's question, give that answer in one sentence" |
| Prompt rule | `prompts/system.prompt.ts:1782` | Already forbids claiming more than a result reports. It didn't hold |

After enqueueing, the model gets another step and is invited to write a closing sentence, with no outcome to base it on. It also keeps its write tools. The job lock on the target lifts when the job fails, and a one-record job can fail within the same turn.

### The report after the job ends

| Piece | Location | Note |
|---|---|---|
| Worker hook | `queues/jobs.worker.ts:127` | `bulk_transform` only; geocode and bulk actions post no report |
| Report text | `services/portal.service.ts:1366` | Stored as an assistant message tagged `jobReport { jobId, status }` |
| Replay to the model | `services/portal.service.ts:269`, `:2147` | A user-role note: "[Job report from the platform, not written by you — job X] …" |
| Failed records in the replay | `services/portal.service.ts:290` | Error `code` and key only |

The status on the card and in the report agree: both come from `classifyBatchOutcome` (`packages/core/src/models/batch-outcome.util.ts:76`). The report has three gaps:

- **No reason.** When every record fails without a throw, the worker writes an error to the job row (`jobs.worker.ts:412`) but doesn't pass one to the hook (`:421`). The report reads "Failed: the job did not complete."
- **The database's message is dropped.** The replay lists `BULK_TRANSFORM_TARGET_UPSERT_FAILED`, not why.
- **No counts.** "0 of 1 written" appears nowhere in the failed text.

No follow-up turn runs when a job ends, and history is loaded once at the start of a turn. So the model first sees the report on the user's next message.

### Why the transform failed and the update didn't

Checked against PostGIS on a local stack:

| Value | Result |
|---|---|
| Curved shape cast to `geometry(Geometry, 4326)` | Accepted |
| Same shape through `ST_AsGeoJSON` | `lwgeom_to_geojson: 'CircularString' geometry type not supported` |
| `{"type":"GeometryCollection","geometries":[]}` | Accepted as `GEOMETRYCOLLECTION EMPTY` |

The transform writes the column and its GeoJSON copy in one statement, so a curved shape probably failed there; the walk's exact error isn't recorded. The record update accepts an empty collection, so it reported success.

### What the evidence can't settle

The walk's portal messages and job rows are gone from the local databases. We don't know whether the false claim and the update came in the starting turn or a later one. The design has to cover both.

## The design space

### Decision 1 — How the starting turn handles an unknown outcome

**A. End the turn when a job starts.** Extend the server-side stop condition: a step that started a bulk job ends the turn. The card shows Queued, Running, Completed or Failed, and the report follows.
**B. Wait for the job, with a deadline.** As `sql_query` does (`tools/sql-query.tool.ts:373`, `utils/await-job-terminal.util.ts`).
**C. Add a field to the result**, such as `outcome: "unknown until the job report"`, as the issue suggests.

| | A | B | C |
|---|---|---|---|
| Stops a false claim in this turn | Yes, by construction | Yes, until the deadline | Relies on the model |
| Stops a follow-up write in this turn | Yes | No; the model sees the failure and may improvise | No |
| Long jobs | Unaffected | Holds the turn, then needs A or C anyway | Unaffected |
| Cost | Loses the closing sentence and later steps | Two behaviours by duration | None |

**Lean: A.** It's the only option the server enforces for both faults, and it has a precedent: `platform_help` and invitations end the turn because prompt rules didn't hold. Little is lost: the chat is locked until the job ends, and the card already shows the queued state.

### Decision 2 — Which tools end the turn

**A.** `transform_entity_records` only. **B.** Every tool that returns a `bulk-job-progress` block: transform, geocode and bulk action.

| | A | B |
|---|---|---|
| Covers the reported bug | Yes | Yes |
| Same fault left elsewhere | Geocode, bulk action | None |
| Rule | A tool name | The result's shape |

**Lean: B.** All three return at once with no outcome. A refused or failed start returns no progress block, so the turn carries on and the agent can explain it.

When a step starts a job and also calls other tools, the turn should still end. Requiring every call to be a job start, as `endsOnSelfContainedBlocks` does, would leave the gap open whenever the model calls tools in parallel.

### Decision 3 — What a failed report says

**A.** Pass the job row's existing error through. It reads "Every record failed (1 of 1). See partialFailures in the job result…", which is developer wording and gives no cause.
**B.** Build the text from the result: counts, then the distinct reasons, capped.

| | A | B |
|---|---|---|
| Gives the reason | No | Yes |
| Counts | Failures only | Written and processed |
| Wording for users | Poor | Written for them |

**Lean: B**, for example: "Failed: 0 of 1 records written. Reason: 'CircularString' geometry type not supported." Two constraints:

- **Never say "nothing changed" from the count alone.** A record counts as unwritten if *any* of its targets failed, so with several targets one may have been written. Use the per-target counts for that.
- **Error text is data.** A database message can quote a cell's value, and the replay gives it to the model in a user-role note. Quote it, cap its length, and list at most three distinct reasons.

### Decision 4 — Stopping an unrequested write in a later turn

**A.** Rely on the clearer report plus a prompt rule: a failed job is reported, and other writes wait for the user to ask.
**B.** A server gate that refuses record writes to a failed job's targets until the user confirms.
**C.** Confirmation on every agent record write.

| | A | B | C |
|---|---|---|---|
| Enforced by the server | No | Partly | Yes |
| Blocks legitimate fixes | No | Yes: "just set it to X" needs an extra confirmation | Every write |
| New contract | No | Yes | Yes, across all write tools |

**Lean: A.** In a later turn the user has spoken since the failure, so the server can't tell a requested write from an improvised one. The residual risk is real and should be stated in the PR: Decision 1 closes the same-turn route completely, and this one only makes the later route less likely.

## Tradeoff comparison

| | End the turn | All progress-block tools | Built report | Prompt rule |
|---|---|---|---|---|
| Server-enforced | Yes | Yes | Yes | No |
| Testable without a model | Yes | Yes | Yes | Text only |
| Carry into spec | Yes | Yes | Yes | Yes |

## Recommendation

1. A step in which any tool result carries a `bulk-job-progress` block ends the agent's turn, on the server, whatever else the step called.
2. This applies to transform, geocode and bulk action. A refused or failed start doesn't end the turn.
3. A failed transform's report states records written, records processed and up to three distinct reasons, for the user and the model alike.
4. The replayed report names the job's status explicitly and includes each failure's reason beside its code, quoted and capped.
5. The report never claims nothing changed unless every target's own count is zero.
6. The three tool descriptions say that starting the job ends the turn and that the outcome arrives in the job's card. The transform's also says a report follows.
7. The system prompt explains the "[Job report…]" note: report a failed job as failed, with its reason, and make no other write unless the user asks.
8. Tests are deterministic: the stop condition, the report text, the replay and the prompt text. No live-model evaluation.

## Open questions

1. **Should geocode and bulk actions post a report too?** Their outcome shows on the card but never reaches the model, so a later turn can't state it. Lean: file a follow-up. It adds new messages to two features, and ending the turn already closes the false claim here.
2. **A request with two steps, such as "fill the acreage, then show me the top five", now stops after the first.** Lean: accept it. The second answer would have read unfinished data, and the user can ask when the job ends.
3. **Can a report be mistaken for the agent's reply on reconnect?** The stream route treats a newest assistant message as the answer (`routes/portal-events.router.ts:233`), and a report is stored as one. If a job ends before the turn is saved, a reconnect could replay the report instead. Ending the turn shortens that window. Lean: write a failing test at spec time, and fix it here only if it reproduces.
4. **Should the database's wording be translated for users?** Lean: no. Quote it as the failures table already does; #1494 handles one specific message.

## Enterprise-scale considerations

- **Concurrency & correctness** — the stop condition reads only the current step's results, so it holds across instances. The late-report ordering is open question 3. Lean: no new shared state.
- **Accuracy & auditability** — the point of the ticket. Lean: the job row stays the record of truth, and the report is built from the same result.
- **Failure modes** — if the hook fails, the card still shows the status and the agent has claimed nothing. Lean: keep the hook best-effort.
- **Scale & unbounded growth** — failures are already capped at 100 per job. Lean: at most three reasons, each with a length limit.
- **Multi-tenancy** — a report goes only to the portal that started the job. Error text can quote the organization's own data, which that portal's failures table already shows. Lean: no new exposure; confirm in the security review.
- **Contract stability** — Lean: key on the existing progress block, so a future bulk tool is covered without a list to maintain.
- **Data lifecycle** — N/A: no new stored data, and older reports replay as they are.

## What this doesn't decide

- **Refusing empty or malformed shapes on a record write.** #1482 owns the geometry audit. Whether an empty collection should be refused is worth raising there.
- **Storing curved shapes in a transform.** A separate capability; here the failure only has to be reported honestly.
- **Repeated cost confirmations.** #1490, which follows this ticket because both change the same tool and prompt.
- **Confirming every agent write.** A product-wide change to how the agent works.

## Next step

`docs/FAILED_TRANSFORM_REPORTED_AS_DONE.spec.md` fixes the stop condition, the report's wording and the replay format. The plan then slices it into three test-first commits: ending the turn, the report and its replay, then the tool descriptions and prompt with a check of the Help text and a release note. As a bug fix, its tests must fail against the current source for `/smoke`'s regression proof, so they should go through the existing `notifyJobTerminal` and turn-streaming interfaces rather than only new helpers.
