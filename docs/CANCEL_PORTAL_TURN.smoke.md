# cancel-portal-turn — Smoke Suite

Manual smoke test for [#1244](https://github.com/EnterpriseBT/portal-ai/issues/1244): pressing Cancel in a portal now stops the answer on the server, keeps what had already completed, marks the answer as cancelled, and frees the portal for the next question. **Branch under test:** `fix/1244-cancel-portal-turn` (PR [#1245](https://github.com/EnterpriseBT/portal-ai/pull/1245), into `epic/ai-model-control`).

Run **§Preflight** once. After it, each section stands alone. Steps tagged `— backend` are a log read, a `curl`, a `redis-cli` or a DB check; `— manual` needs a human's timing or judgment; the rest a browser can drive (`/smoke-walk`).

"A long turn" below means a prompt that makes the agent run several tool steps, so there is time to press Cancel mid-answer. Use: **"For each numeric column of <entity>, give me its min, max and average, then chart each one as a separate bar chart by <name column>."** If an answer finishes before you can cancel, ask for more charts.

---

## Preflight

### Environment

- [ ] `git checkout fix/1244-cancel-portal-turn && git pull --ff-only`
- [ ] `npm install` and `npm run build --workspace=packages/core` (`portal.contract.ts` gained the cancel event, block and request schemas). No migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000); the API log is at `/tmp/api.log` (or the dev terminal).
- [ ] `redis-cli -u $REDIS_URL ping` answers `PONG` (from `apps/api/.env`) — backend

### Fixtures

- [ ] The e2e fixture org (`npm run --workspace @portalai/e2e e2e:seed`) with a station on the `data_query` toolpack, one entity with a few numeric rows, and a portal on that station. Signed in as the owner (write on the portal).
- [ ] For §6: a second member of the same org who can read but not edit the portal, and a user of another org (the e2e member fixture and any second org you hold).

### Reset between runs

- [ ] Clear the portal's conversation between sections (the "Reset" control), or open a fresh portal. Leftover locks: `redis-cli -u $REDIS_URL --scan --pattern 'portal-turn:*'` should be empty when no turn runs. Cancel flags (`portal-turn-cancel:*`) are not leftovers: each stays up to 3 minutes after its cancel and expires on its own (`pttl` ≤ 180000) — backend

---

## §1 — Cancel stops the answer and keeps what completed

- [ ] Send a long turn. While the answer is streaming (at least one tool step shown), press **Cancel**.
- [ ] The button reads **"Cancelling…"**, stays focused and can't be pressed again; the composer stays locked until the turn ends.
- [ ] Within a few seconds the answer ends with the steps that had completed, followed by the notice **"You cancelled this answer. Anything shown above it ran before you cancelled; jobs it started keep running."** The composer unlocks.
- [ ] No further tool step or text appears after the notice, and nothing new arrives in the next 60 seconds.
- [ ] API log: after the cancel, no new `ai.usage` line for that turn's next step, no `tool` start line, and **no `ai.error` with `kind: "provider_error"`** — backend
- [ ] Reload the page: the cancelled answer is still there, once, in the same place, ending with the same notice.
- [ ] DB (`db:studio` → `portal_messages`, newest row for the portal): `role = assistant`, and its `blocks` end with `{"type":"turn-cancelled","content":{"cancelledAt":…,"cancelledBy":"<your user id>"}}` — backend

## §2 — The next question goes through, and the model knows the answer was cut short

- [ ] Right after §1 settles, send **"Did you finish your last answer?"**: it is accepted (no "still answering" refusal), and the agent says the previous answer was cancelled or incomplete.
- [ ] The new question and its answer sit after the cancelled answer, in order, with no duplicate of the cancelled turn.

## §3 — Cancel before the first step

- [ ] Send a long turn and press **Cancel** immediately, before any text or tool step shows.
- [ ] The answer ends with only the cancelled notice (no steps), and the API log shows no `ai.usage` line for that turn, or exactly one for a call already in flight — backend for the log read

## §4 — A write in flight completes fully or not at all

- [ ] Ask **"Add three records to <entity>, one at a time, named Cancel-A, Cancel-B and Cancel-C."** Press **Cancel** after the first create step shows.
- [ ] The entity's records (Entities → <entity>) contain whole records only: each `Cancel-*` row that exists has every field the agent sent, and none exists that the answer didn't show as completed. Delete the `Cancel-*` rows afterwards.

## §5 — Closing the tab is not a cancel

- [ ] Send a long turn and close the tab (or navigate away) mid-answer. Wait 60 seconds and reopen the portal.
- [ ] The full answer is there, with no cancelled notice.

## §6 — Who can cancel

- [ ] As the owner, while a turn runs: `POST /api/portals/<portalId>/turn/cancel` with body `{}` answers **202** with `{ "messageId": … }`; repeating it answers 202 again — backend
- [ ] With no turn running, the same call answers **409** `PORTAL_TURN_NOT_RUNNING`, "There's no answer being generated to cancel." — backend
- [ ] A body with an extra field, e.g. `{"messageId":"x"}`, answers **400** — backend
- [ ] As a member who can read but not edit the portal: **403**, and the running turn finishes normally — backend
- [ ] As a user of another org, the same portal id: **404** — backend

## §7 — Clearing the conversation during a turn

- [ ] Send a long turn and press the conversation **Reset** while it streams: the answer is cancelled first (notice shows or the turn ends), then the conversation clears; no error toast.
- [ ] While a turn runs, `DELETE /api/portals/<portalId>/messages` answers **409** `PORTAL_TURN_IN_PROGRESS`, "This portal is still answering. Cancel the answer, then clear the conversation." — backend

## §8 — Long turns keep their lock

- [ ] Send a turn that runs past 3 minutes (ask for many charts, or many tool steps). While it runs, check `redis-cli -u $REDIS_URL pttl portal-turn:<portalId>:<msgId>` twice a minute apart: it stays positive and is refreshed toward 180000 — backend
- [ ] After 3 minutes, send another question from a second tab: it is refused as "still answering" (`PORTAL_TURN_IN_PROGRESS`), and the two answers never interleave — manual (timing)
- [ ] When the turn ends, the lock key is gone (`exists` → 0) — backend

## §9 — Cancel reaches a turn on another API instance

- [ ] Start a second API on another port against the same DB and Redis (`cd apps/api && PORT=3011 npm run start`, after `npm run build`). Send a long turn through the web app (instance :3001) and, while it runs, send the cancel `curl` to `http://localhost:3011/api/portals/<portalId>/turn/cancel`: it answers 202 and the browser shows the cancelled notice — backend
- [ ] Stop the second API by its PID afterwards — backend

## §10 — Redis down

- [ ] Send a long turn, then stop Redis (the dev compose `redis` service). Press **Cancel**: the request answers **503** `PORTAL_TURN_CANCEL_UNAVAILABLE`, "The answer couldn't be cancelled right now. Try again in a moment.", and the turn finishes as it did before this change — backend for stopping Redis
- [ ] Start Redis again; a new turn and a Cancel work normally — backend

## §11 — Help and release note

- [ ] Help → Troubleshooting: search **"cancelled answer"** finds "An answer in a portal says it was cancelled", whose fix explains what kept running.
- [ ] Help → Troubleshooting: the busy-portal entry's fix now says to press Cancel (no "wait a few minutes").
- [ ] `release-notes/unreleased/1244-cancel-portal-turn.md` reads as a user would expect (`kind: fix`) — manual

---

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org / portal / message ids):
