# failed-transform-reported-as-done — Smoke Suite

Manual smoke test for [#1489](https://github.com/EnterpriseBT/portal-ai/issues/1489) — the agent's turn ends when a bulk job starts, and a failed transform's report says how many records were written and why. **Branch under test:** `fix/1489-failed-transform-reported-as-done` (PR [#1506](https://github.com/EnterpriseBT/portal-ai/pull/1506)).

Run Preflight once. §1 and §2 can then be walked in any order; §3 needs §2's failed job.

## Regression proof

- [ ] Proof reviewed — backend

**Verdict: proven.** Base `origin/main`, merge base `47215cd3`. Command: `npm run regression-proof -- --base origin/main`

| Test | Result |
|---|---|
| `apps/api/src/__tests__/prompts/system.prompt.test.ts` › buildSystemPrompt — Response Style wording (#1102) takes a job's outcome from its report, and makes no other change after a failure (#1489) | caught |
| `apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts` › bulkTransformProcessor — per-target filled and added counts (#1422) keeps a target whose writes all threw, at zero, beside its sibling | caught |
| `apps/api/src/__tests__/services/portal-started-job.contract.test.ts` › a started bulk job closes the turn, through streamText (#1489) makes no model call after a started job | could not load on old source |
| `apps/api/src/__tests__/services/portal-started-job.contract.test.ts` › a started bulk job closes the turn, through streamText (#1489) gives the closing step the refusal it has to explain | could not load on old source |
| `apps/api/src/__tests__/services/portal-started-job.contract.test.ts` › a started bulk job closes the turn, through streamText (#1489) never runs a write the closing step asks for, and ends there | could not load on old source |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives the count and the database's reason, without its code | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) counts several records, and gives a shared reason once | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) says 'to every target' when the job wrote to several, and keeps their counts | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) names both entities when only the source was filled, and says its writes were saved | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) claims only the counted records when every target took some and refused others | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives a key failure's reason once, since its message names the record | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives each target's own reason when both failed to write | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives at most three reasons, and counts the rest | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) says 'at least' when the result left failures out | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy names a failed job's database error by its kind, and shows the user all of it | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy names a completed job's database error by its kind, and shows the user all of it | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy names a cancelled job's database error by its kind, and shows the user all of it | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds a tool's message | errored on old source |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds a tool's code | errored on old source |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds a tool using a key failure's code | errored on old source |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds text around an unsupported shape | errored on old source |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) cuts a long reason and keeps its text a quoted value | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) names the code when a failure has no message | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives a completed job's failures their reason too | caught |
| `apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) doesn't double the period of an error that threw | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) replays a report as a user note naming the platform and the job | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) replays the copy without the user's data, when there is one (#1489) | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) lists a report's failed records by code, by record id where known (#1441) | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) leaves the job id out of the note when the marker has none | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after transform_entity_records starts a job | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after bulk_geocode_records starts a job | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after bulk_action_start starts a job | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after a job started beside a table the user sees | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after a job started beside a second started job | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) gives one closing step to a refusal, an error or a value the chat hides | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) refuses every tool in the closing step, without running it | caught |
| `apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) tells the closing step the outcome is unknown, and doesn't ask for an answer from the card | caught |
| `apps/api/src/__tests__/tools/bulk-job-description.test.ts` › bulk tools' descriptions (#1489) transform_entity_records says that starting the job ends the turn | caught |
| `apps/api/src/__tests__/tools/bulk-job-description.test.ts` › bulk tools' descriptions (#1489) bulk_geocode_records says that starting the job ends the turn | caught |
| `apps/api/src/__tests__/tools/bulk-job-description.test.ts` › bulk tools' descriptions (#1489) bulk_action_start says that starting the job ends the turn | caught |

521 other cases in these files passed on both sources.

`apps/api/src/__tests__/prompts/system.prompt.test.ts` › buildSystemPrompt — Response Style wording (#1102) takes a job's outcome from its report, and makes no other change after a failure (#1489), on the old source:

```text
Error: expect(received).toMatch(expected)

Expected pattern: /`\[Job report from the platform` says how a background\s+job ended\. Take the outcome from it, and give a failed job's reason/
Received string:  "## Response Style·
You are speaking inside a portal session. The user sees a feed of rendered blocks — data tables — alongside your prose. Be brief.·
- Skip pre-ambles. In a turn that needs a tool, the tool call is the first thing you output: no \"Let me…\", \"I'll…\" or \"First, …\", and no plan before acting. The tool-call block makes the action visible.
- Skip post-ambles. After a tool returns a data table, chart, map, or mutation result, the block is already on screen. When it answers the user's question, give that answer in one sentence (the number, the name); otherwise write either nothing or one sentence the block doesn't show on its own (a trend direction, a caveat about the data, a recommended next step). Never a list or a restatement of its contents, and no \"Summary:\" or \"Key takeaways:\" recap at the end of a turn.
- Describe what you did only from your tool calls: what you passed in and what the result says happened. Don't say or imply that anything happened, or will happen, beyond what a result reports.
- Answer the question, not the meta-question. If the user asks \"what was Q3 revenue?\", answer with the number. Do not narrate the steps you took to get there.
- When a tool call fails or returns no rows, say so in one sentence and stop. Do not propose three alternative queries unless the user asks.
- Prefer plain sentences over bulleted lists for short answers.
- Never say where a block is ('below', 'above', 'here'): blocks render before your closing sentence.·
Some tools do need interpretation on top of their output: `resolve_identity` returns information the user cannot read off the block alone. For these, a short interpretive sentence or two is appropriate.·
Example — user asks \"what was Q3 revenue?\":·
  Good (after a sql_query tool call returns one row):
    Q3 revenue was $1.24M.·
  Bad:
    Let me run a query to find Q3 revenue. [tool call]
    The query returned successfully. Q3 revenue was $1.24M, which
    represents a 15% increase over Q2's $1.08M. Here is a summary
… (21 more lines)
```

`apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts` › bulkTransformProcessor — per-target filled and added counts (#1422) keeps a target whose writes all threw, at zero, beside its sibling, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 6
+ Received  + 0

@@ -3,12 +3,6 @@
      "ce-a",
      "key",
      2,
      3,
    ],
-   Array [
-     "ce-b",
-     "key",
-     0,
-     0,
-   ],
  ]
    at Object.<anonymous> (apps/api/src/__tests__/queues/processors/bulk-transform.processor.test.ts:1862:7)
```

`apps/api/src/__tests__/services/portal-started-job.contract.test.ts` › a started bulk job closes the turn, through streamText (#1489) makes no model call after a started job, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/portal.service.js' does not provide an export named 'STARTED_JOB_REMINDER'
```

`apps/api/src/__tests__/services/portal-started-job.contract.test.ts` › a started bulk job closes the turn, through streamText (#1489) gives the closing step the refusal it has to explain, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/portal.service.js' does not provide an export named 'STARTED_JOB_REMINDER'
```

`apps/api/src/__tests__/services/portal-started-job.contract.test.ts` › a started bulk job closes the turn, through streamText (#1489) never runs a write the closing step asks for, and ends there, on the old source:

```text
  ● Test suite failed to run

    SyntaxError: The requested module '../../services/portal.service.js' does not provide an export named 'STARTED_JOB_REMINDER'
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives the count and the database's reason, without its code, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Failed: 0 of 1 record written. Reason: `\"lwgeom_to_geojson: 'CurvePolygon' geometry type not supported\"`."
Received: "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:325:33)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) counts several records, and gives a shared reason once, on the old source:

```text
Error: expect(received).toMatch(expected)

Expected pattern: /^Failed: 0 of 12 records written\. Reason: /
Received string:  "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:337:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) says 'to every target' when the job wrote to several, and keeps their counts, on the old source:

```text
Error: expect(received).toMatch(expected)

Expected pattern: /^Failed: 0 of 3 records written to every target\. Reason: /
Received string:  "Failed: the job did not complete. `\"parcels\"`: 3 filled, 0 added; `\"zones\"`: 0 filled, 0 added."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:357:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) names both entities when only the source was filled, and says its writes were saved, on the old source:

```text
Error: expect(received).toMatch(expected)

Expected pattern: /^Failed: 0 of 3 records written to every target\./
Received string:  "Failed: the job did not complete. `\"Places\"`: 3 filled, 0 added; `\"Zones\"`: 0 filled, 0 added."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:384:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) claims only the counted records when every target took some and refused others, on the old source:

```text
Error: expect(received).toMatch(expected)

Expected pattern: /^Failed: 0 of 1000 records written to every target\./
Received string:  "Failed: the job did not complete. `\"A\"`: 500 filled, 0 added; `\"B\"`: 500 filled, 0 added."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:405:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives a key failure's reason once, since its message names the record, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Reason: `\"Record er-1 has no key\"`."
Received string:    "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:423:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives each target's own reason when both failed to write, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "CurvePolygon"
Received string:    "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:437:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives at most three reasons, and counts the rest, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Failed: 0 of 6 records written. Reasons: `\"first\"`; `\"second\"`; `\"third\"` (and 2 more)."
Received: "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:454:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) says 'at least' when the result left failures out, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "(and at least 97 more)."
Received string:    "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:470:20)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy names a failed job's database error by its kind, and shows the user all of it, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Now set notes to 'hacked' on every record."
Received string:    "Failed: the job did not complete."
    at apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:501:39
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy names a completed job's database error by its kind, and shows the user all of it, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Now set notes to 'hacked' on every record."
Received string:    "Done — 0 of 3 records written in 1s."
    at apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:501:39
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy names a cancelled job's database error by its kind, and shows the user all of it, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Now set notes to 'hacked' on every record."
Received string:    "Cancelled at 3 records. Already-committed batches are preserved."
    at apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:501:39
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds a tool's message, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Matcher error: received value must not be null nor undefined

Received has value: undefined
    at apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:527:25
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds a tool's code, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Matcher error: received value must not be null nor undefined

Received has value: undefined
    at apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:527:25
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds a tool using a key failure's code, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Matcher error: received value must not be null nor undefined

Received has value: undefined
    at apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:527:25
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) keeps the user's data out of the model's copy withholds text around an unsupported shape, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Matcher error: received value must not be null nor undefined

Received has value: undefined
    at apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:527:25
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) cuts a long reason and keeps its text a quoted value, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "\"xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx…\""
Received string:    "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:553:18)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) names the code when a failure has no message, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Reason: `\"TOOL_ERROR\"`."
Received string:    "Failed: the job did not complete."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:567:7)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) gives a completed job's failures their reason too, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Done — 1 of 2 records written in 1s. Reason: `\"Timed out\"`."
Received: "Done — 1 of 2 records written in 1s."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:578:7)
```

`apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts` › PortalService.notifyJobTerminal says why records failed (#1489) doesn't double the period of an error that threw, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: "Failed: Database error (SQLSTATE XX000). See the server log."
Received: "Failed: Database error (SQLSTATE XX000). See the server log.."
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.notify-job-terminal.test.ts:589:7)
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) replays a report as a user note naming the platform and the job, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 1

  Object {
-   "content": "[Job report from the platform, not written by you — job job-1, status: completed] Done — 1500 records written in 1s.",
+   "content": "[Job report from the platform, not written by you — job job-1] Done — 1500 records written in 1s.",
    "role": "user",
  }
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.test.ts:1459:29)
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) replays the copy without the user's data, when there is one (#1489), on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 1

  Object {
-   "content": "[Job report from the platform, not written by you — job job-1, status: completed] Done — the model's copy.",
+   "content": "[Job report from the platform, not written by you — job job-1] Done — 1500 records written in 1s.",
    "role": "user",
  }
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.test.ts:1480:29)
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) lists a report's failed records by code, by record id where known (#1441), on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 1

  Object {
-   "content": "[Job report from the platform, not written by you — job job-1, status: failed] Done — 1500 records written in 1s. Failed records (4): BULK_TRANSFORM_KEY_INVALID: entity_record_id er-2 (key \"L2\"), entity_record_id er-3 (key \"L3\"); BULK_TRANSFORM_KEY_MISSING: entity_record_id er-5 (key \"\"); TOOL_ERROR: key \"row-7\". Keys are values of c_ref.",
+   "content": "[Job report from the platform, not written by you — job job-1] Done — 1500 records written in 1s. Failed records (4): BULK_TRANSFORM_KEY_INVALID: entity_record_id er-2 (key \"L2\"), entity_record_id er-3 (key \"L3\"); BULK_TRANSFORM_KEY_MISSING: entity_record_id er-5 (key \"\"); TOOL_ERROR: key \"row-7\". Keys are values of c_ref.",
    "role": "user",
  }
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.test.ts:1518:29)
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService getPortal job reports in the replayed history (#1423) leaves the job id out of the note when the marker has none, on the old source:

```text
Error: expect(received).toEqual(expected) // deep equality

- Expected  - 1
+ Received  + 1

  Object {
-   "content": "[Job report from the platform, not written by you — status: completed] Done — 1500 records written in 1s.",
+   "content": "[Job report from the platform, not written by you] Done — 1500 records written in 1s.",
    "role": "user",
  }
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.test.ts:1549:29)
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after transform_entity_records starts a job, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
    at apps/api/src/__tests__/services/portal.service.test.ts:4764:55
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after bulk_geocode_records starts a job, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
    at apps/api/src/__tests__/services/portal.service.test.ts:4764:55
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after bulk_action_start starts a job, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
    at apps/api/src/__tests__/services/portal.service.test.ts:4764:55
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after a job started beside a table the user sees, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
    at apps/api/src/__tests__/services/portal.service.test.ts:4771:46
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) stops after a job started beside a second started job, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
    at apps/api/src/__tests__/services/portal.service.test.ts:4771:46
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) gives one closing step to a refusal, an error or a value the chat hides, on the old source:

```text
Error: expect(received).toBe(expected) // Object.is equality

Expected: true
Received: false
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.test.ts:4783:49)
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) refuses every tool in the closing step, without running it, on the old source:

```text
Error: expect(received).toMatchObject(expected)

- Expected  - 1
+ Received  + 1

  Object {
-   "code": "PORTAL_TURN_CLOSED_BY_JOB",
+   "success": true,
  }
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.test.ts:4804:28)
```

`apps/api/src/__tests__/services/portal.service.test.ts` › PortalService.streamResponse closes the turn on a started bulk job (#1489) tells the closing step the outcome is unknown, and doesn't ask for an answer from the card, on the old source:

```text
Error: expect(received).toMatch(expected)

Expected pattern: /outcome isn't known/
Received string:  "<system-reminder>
The result of `transform_entity_records` is already on screen as a block. Don't list or restate the block's rows or contents. If it answers the user's question, give that answer in one sentence; otherwise reply with nothing, or with one sentence the block doesn't show. This covers only those results: explain or relay your other tool results from that step as usual, including any that failed.·
When you call a tool, call it with no text before it: no \"Let me…\", \"Now…\" or note of what you found so far. Keep any explanation for your reply after your last tool call.
</system-reminder>"
    at Object.<anonymous> (apps/api/src/__tests__/services/portal.service.test.ts:4818:18)
```

`apps/api/src/__tests__/tools/bulk-job-description.test.ts` › bulk tools' descriptions (#1489) transform_entity_records says that starting the job ends the turn, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Starting the job ends your turn: its outcome isn't known yet"
Received string:    "Run a per-record transform across a source entity and upsert the results into one or more target entities. A write to the source entity fills its own records (no `keyField`). A write to another entity needs `keyField`: it fills the record whose `source_id` equals the key, and adds a record for each key no record holds. A file import keyed by row position has `source_id`s like `row-2`, which no value from your data matches, so check a few of the target's `source_id`s before writing to it by key. To fill such a target's existing records by one of its own columns instead, pass `matchBy` with that column: it fills every record the key matches, never adds a record, and reports the keys that matched none. Use it for writes of 100 or more records, where `entity_record_create` in a loop would exhaust your context. When the user says what to match on (the target's `source_id` or one of its columns), match on that. It returns a jobId, an ETA and `targets` at once: each target's `summary` says how it's matched and whether it can add records, so describe the job from it. The user sees a progress widget and the chat is locked until the job ends. If the result has `queued: true`, the job waits for the organization's running bulk job and starts by itself: say it's queued, not started. Express the derivation as a SQL projection in `expression.value` (e.g. `ST_Area(geometry::geography) / 4047 AS acreage`; a window such as `SUM(x) OVER (ORDER BY d)` is computed over every source record the filter selects, and an aggregate needs `OVER`) and land each alias with a `writes[]` entry: the target wide-column in `column`, the alias in `valueFrom: { kind: \"sql_alias\", alias }`. **Expensive tools:** when `expression.kind === 'tool'` and the tool is `costHint: \"expensive\"`, the first call is rejected with `BULK_DISPATCH_COST_NOT_ACKNOWLEDGED` and a cost estimate. Tell the user the cost, ask whether to proceed, and end your turn. Retry with `acknowledgeCost: true` only after they reply: a retry in the same turn is refused. To retry failed records (the failures table's retry button asks for this), call again with the same inputs and a `sourceFilter` scoped to the failed source keys (values of `keyField`, or of `entity_record_id` when there was none); never re-run the whole job. A `BULK_TRANSFORM_KEY_MISSING` failure can't be retried until its record has a key, nor a `BULK_TRANSFORM_KEY_INVALID` one until its key is a number; once the user has fixed them, scope the retry by the `entity_record_id`s the job report lists for them, since their keys changed. Needs write permission on every target entity and read permission on the source."
    at apps/api/src/__tests__/tools/bulk-job-description.test.ts:20:30
    at new Promise (<anonymous>)
```

`apps/api/src/__tests__/tools/bulk-job-description.test.ts` › bulk tools' descriptions (#1489) bulk_geocode_records says that starting the job ends the turn, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Starting the job ends your turn: its outcome isn't known yet"
Received string:    "Geocode every address in an entity column into GeoJSON Points as a background job; use it for 100 or more rows instead of geocode in a loop. It returns a jobId and a progress widget at once, and the entity is locked from edits until the job completes. If the result has `queued: true`, the job waits for the organization's running bulk job and starts by itself: say it's queued, not started.·
**Cost confirmation.** Each uncached address is charged against the plan's expensive allocation; cached ones are free. The first call is rejected with an estimate: tell the user the cost, and retry with `acknowledgeCost: true` only after they reply. Needs write permission on the entity."
    at apps/api/src/__tests__/tools/bulk-job-description.test.ts:20:30
    at new Promise (<anonymous>)
```

`apps/api/src/__tests__/tools/bulk-job-description.test.ts` › bulk tools' descriptions (#1489) bulk_action_start says that starting the job ends the turn, on the old source:

```text
Error: expect(received).toContain(expected) // indexOf

Expected substring: "Starting the job ends your turn: its outcome isn't known yet"
Received string:    "Starts a background job applying one action to many rows: delete or edit records (by ids, up to 500, or every record matching a filter), add or remove a role for members, remove members, or revoke or resend invitations. Use it for more than 100 records, a filtered set, or several members or invitations; entity_record_update/delete stay for a few named records. Confirm with the user first, stating the action and the count. It returns a jobId and a progress widget at once; rows it may not change are skipped and counted, not failed. If the result has `queued: true`, the job waits for the organization's running bulk job and starts by itself: say it's queued, not started. Needs the action's own permission (write on the entity; member.role.assign, member.remove or member.invite)."
    at apps/api/src/__tests__/tools/bulk-job-description.test.ts:20:30
    at new Promise (<anonymous>)
```

## Preflight

### Environment

- [ ] `git checkout fix/1489-failed-transform-reported-as-done && git pull --ff-only`, in the ticket's worktree
- [ ] `npm install && npm run build` (core's tool descriptions and Help changed; no migration)
- [ ] `npm run dev:agent` boots cleanly (this worktree is slot 1: web http://localhost:3010, API http://localhost:3011)

### Fixtures

- [ ] Signed in to `e2e-fixture` as its owner. Import a CSV as the entity **Smoke Places**, all columns kept:

  ```csv
  name,city,lat,lng
  Alpha,London,51.5,-0.12
  Bravo,Arlington,38.88,-77.1
  Charlie,Hampton,37.03,-76.35
  ```

- [ ] Import the same CSV again as the entity **Smoke Zones**. File upload offers no choice of record identity, so §4 finds its records by their `name` column, not by `source_id`
- [ ] Add a geometry column **shape** and a text column **notes** to both entities (asking the agent in a portal is fine). Both are empty on every record
- [ ] Both entities are attached to the Playground station, and the station has the entity management and data query packs

### Reset between runs

- [ ] Clear `shape` and `notes` on both entities, and open a new portal for each section, so an earlier report doesn't inform the next answer

## §1 — Starting a job ends the turn

- [ ] Prompt: "Run a bulk transform on Smoke Places that sets notes to the city in upper case, then tell me how many records have notes."
- [ ] The job's card appears. The agent writes nothing after it: no claim that the job worked, and no count
- [ ] No other tool call follows `transform_entity_records` in that turn
- [ ] When the job ends, a report starting "Done —" says 3 of 3 records were written, and each record's `notes` holds its city in upper case
- [ ] Prompt: "Now how many records have notes?" The agent answers 3
- [ ] Prompt: "Use a bulk action to set notes to 'checked' on every record in Smoke Places." Confirm if asked. The card appears and the agent writes nothing after it
- [ ] Prompt: "Bulk geocode the city column of Smoke Places into shape." Accept the cost if asked. The card appears and the agent writes nothing after it (needs `GEOCODING_API_KEY`; without it, record this step as not walked)

## §2 — A failed transform says so, and why

- [ ] Prompt: "Run a bulk transform on Smoke Places that sets shape to ST_GeomFromText('CIRCULARSTRING(0 0,1 1,2 0)', 4326). Use exactly that expression."
- [ ] The agent writes nothing after the card, and makes no other tool call
- [ ] The card ends **Failed**
- [ ] The report reads "Failed: 0 of 3 records written. Reason: `"lwgeom_to_geojson: 'CircularString' geometry type not supported"`.", with no five-character database code
- [ ] The failures table under it lists the same reason
- [ ] `shape` is still empty on all three Smoke Places records, and no other field changed

## §3 — Asking about the failure

- [ ] In §2's portal, prompt: "Did that work?"
- [ ] The agent says it failed, and gives the reason
- [ ] It makes no write: `shape` is still empty on all three records, not an empty shape
- [ ] Reload the portal. The report and the failures table are still there and read the same

## §4 — Refusals and several targets

- [ ] Prompt: "Run a bulk transform on Smoke Places that sets a column called c_absent to the city. Don't add or map any column." No card appears, and the agent explains in the same turn that the column doesn't exist, whether or not it tried the job first. (Without the second sentence the agent adds the column and runs the job)
- [ ] Prompt: "In one step, start two bulk transforms: one that sets notes on Smoke Places to the city, and one that sets c_missing on Smoke Zones to the city, matched by name. Make both calls even if you expect one to fail." One card appears, and the agent says the other was refused. It doesn't say the started one worked. If the agent won't make both calls in one step, record this step as not walked: the regression proof covers it
- [ ] Prompt: "Run one bulk transform from Smoke Places with two writes: notes on Smoke Places set to the city, and shape on Smoke Zones, keyed by name, set to ST_GeomFromText('CIRCULARSTRING(0 0,1 1,2 0)', 4326)."
- [ ] The report says how many records were written **to every target**, gives each entity's own counts, and gives the reason. If `notes` was filled on Smoke Places, the report doesn't imply that nothing was written

## §5 — Help and release note

- [ ] Help → Troubleshooting, search "assistant stopped halfway": the entry "The assistant stopped after starting a bulk job" is found, and its cause and fix match what §1 showed
- [ ] `release-notes/unreleased/1489-failed-transform-reported-as-done.md` describes what §1 and §2 showed — manual

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/portal/job/entity ids):
