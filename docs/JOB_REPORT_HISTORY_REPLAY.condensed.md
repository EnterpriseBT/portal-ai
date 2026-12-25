# Job reports replay as reports, not as the assistant's words — Condensed design (#1423)

**Issue:** [EnterpriseBT/portal-ai#1423](https://github.com/EnterpriseBT/portal-ai/issues/1423) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** When a portal-bound job ends, `notifyJobTerminal` stores its report ("Done — 1500 records written in 1s.", "Cancelled at …", "Failed: …", plus any failures table) as an **assistant**-role message with `model: null`. `reconstructModelMessages` replays every assistant row as an assistant turn, so the model reads the reports as its own replies and copies them: it opens later turns with a made-up "Done — N records written" line, even on turns that started no job (seen in the #1418, #1427 and #1428 walks; once "Done — 0" for a job that wrote 1,500). The fix keeps the report in the transcript as it is and replays it to the model as a user-role note that says it is the platform's job report. Packages: `apps/api` (and a data migration).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Report writer | `apps/api/src/services/portal.service.ts:1244` (`notifyJobTerminal`) | text block + optional `bulk-failures-table`; `role: "assistant"`, `model: null` (#1179) |
| History replay | `apps/api/src/services/portal.service.ts:1973` (`reconstructModelMessages`) | user rows → user text; every assistant row → assistant text / tool-call / tool messages |
| Cancelled turn | `apps/api/src/services/portal.service.ts:1776` (`saveCancelledTurn`) | also `model: null`, always with a `turn-cancelled` block, replayed as `TURN_CANCELLED_HISTORY_TEXT` |
| Block schema | `packages/core/src/models/portal-message.model.ts` | `blocks: z.array(z.record(z.string(), z.unknown()))`: an extra field is stored as is |
| Web rendering | `apps/web/src/components/PortalMessage.component.tsx` | renders a text block by `type`; extra fields ignored |
| Replay tests | `apps/api/src/__tests__/services/portal.service.test.ts` (`getPortal`), `portal.service.notify-job-terminal.test.ts` | |

## Decision 1 — how the model sees a report

- **A. Drop reports from the model's history.** The turn's own tool result says a job started, but nothing would tell the model how it ended (a failure, a partial write, a cancel), which it needs to answer "did it work?".
- **B. A user-role note (chosen).** Replay a report as a user message: `[Job report from the platform, not written by you — job <jobId>] Done — 1500 records written in 1s.` The model keeps the outcome and can't mistake it for its own words. A user note next to the next prompt is two user messages in a row, which the SDK merges for the provider. Prefer this to a prompt rule: the attribution sits in the replayed history itself.

## Decision 2 — how a report is recognised

- **New reports carry a marker.** `notifyJobTerminal`'s text block gains `jobReport: { jobId, status }`. Replay reads only the marker. `model: null` alone isn't enough: a cancelled turn and replies from before attribution have it too.
- **Existing reports are backfilled once.** A data migration adds the marker to assistant rows with `model IS NULL`, no `turn-cancelled`, `tool-call` or `tool-result` block, and a first text block matching the report templates (`Done — `, `Cancelled at `, `Failed: `). The job id is taken from a `bulk-failures-table` block when there is one, else left out of the note. No runtime text matching.

## Plan — 1 slice

**Files**
- Edit `apps/api/src/services/portal.service.ts`: the marker in `notifyJobTerminal`; in `reconstructModelMessages`, an assistant row whose text block has `jobReport` becomes one user message (the note prefix + the report text); its other blocks (the failures table) stay display-only as today.
- New `apps/api/drizzle/0172_mark-job-report-messages.sql` (custom migration, + journal and snapshot): the backfill.
- New `release-notes/unreleased/1423-job-report-history-replay.md` (`kind: fix`).

**Tests**
- `portal.service.test.ts` (`getPortal`): a history of user → assistant turn → job report → user replays the report as a user note with the prefix and job id, never as an assistant message; a cancelled turn and an unmarked `model: null` reply still replay as assistant text.
- `portal.service.notify-job-terminal.test.ts`: the stored text block carries `jobReport: { jobId, status }` for completed, cancelled and failed.
- The migration against a seeded row of each kind (a report, a cancelled turn, a pre-#1179 reply with tool calls): only the report is marked.
- `npm run test:unit -- --testPathPattern 'portal.service'`, `npm run test:integration -- --testPathPattern '<migration test>'`.

## Smoke (manual, against your dev stack)

1. Run `npm run db:migrate`. In the e2e portal used for the #1427/#1428 walks, `portal_messages` rows holding "Done — …" reports now carry `jobReport` on their text block; the assistant turns and the cancelled turns don't.
2. In that portal, run a transform (*"Set run4 to amount * 3 on every ledger record, using a transform"*), wait for its report, then ask *"How many ledger records have region north?"*. The reply doesn't open with "Done — N records written"; nor does any of the next two replies.
3. Ask *"Did the last job finish?"*: the assistant answers from the report (1,500 written).
4. The transcript still shows each report as before.

## Out of scope

- Reports for jobs that aren't portal-bound (they write no message).
- Reshaping how the report renders in the transcript.
