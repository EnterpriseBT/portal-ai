# Cancel a portal turn on the server — Discovery

**Issue:** [EnterpriseBT/portal-ai#1244](https://github.com/EnterpriseBT/portal-ai/issues/1244)

**Why this exists.** A portal's **Cancel** button stops only the browser. The server runs the turn to the end: it keeps calling the model, keeps running tools (writes included), and saves the answer. The #1176 adversarial walk measured it: a turn cancelled 6.6s in ran for another 194s, through 3 steps and a `sql_query`, then saved its answer. That answer appeared in the transcript *after* the user's next question. The next turn started 0.3s before the cancelled one finished.

The real harm is that **a user can't stop a write they've watched the agent start**. They also pay for tokens and metered tools they asked to stop, and get a confusing transcript. This is the server-side cancel that makes the button mean what it says: stop the model, run no further steps, settle the turn visibly, and free the portal for the next question.

## The current shape

Citations are on `epic/ai-model-control` at `7b6d5c60` (#1176 merged), the branch this fix builds on (Decision 1). `main` still has the pre-#1172 model call.

### The stream route — `apps/api/src/routes/portal-events.router.ts`

| Piece | Where | Behaviour |
|---|---|---|
| Pending turn | `:108-132` | `getPortal` loads the history. If the newest row is `assistant`, `replayTurn` replays it and the model is never called (`:115-119`). If it's `user`, that row's id is `pendingUserMessageId` (`:132`). |
| Who may run it | `:128` | `canRunTurn = callerSet.can("resource.write", portal)` |
| Turn lock | `portal-turn-guard.service.ts:16, 52-76` | The key is `portal-turn:<portalId>:<pendingUserMessageId>`, **one per message**. Taken with `SET NX PX 180_000`, never renewed; fails open if Redis is down. |
| Losers | `:146-158`, guard `:173-188` | A caller that misses the lock polls `waitForAnswer` (1s × up to ~180s) and replays the answer. |
| Release | `:235-239`, guard `:151-160` | `finally` → `releaseTurnLock`, an unconditional `DEL` with no owner check. |
| Client gone | — | The stream route has **no** `close` handler; only `/events` has one (`:354`). |

**Why two turns overlapped:** `POST /:id/messages` refuses a send only while `isTurnInProgress` holds (`portal.router.ts:895-906`, guard `:87-105`). That check reads the newest user row's lock, which **expires after 180s whether or not the turn is still running**. A turn longer than that loses its lock, a new send passes, and the old turn's answer lands with `created = now` (`portal.service.ts:1361`). Messages are ordered by `created` (`portal-messages.repository.ts:33`), so it shows up after the new question.

### The turn itself — `PortalService.streamResponse`

- **Model call** (`portal.service.ts:1263-1272`): the call goes through `AiService.stream` with `stopWhen: [stepCountIs(10), endsOnSelfContainedBlocks]`, and the turn passes no `abortSignal`, though `AiService.stream` already takes one and combines it with its timeout (`ai.service.ts:619-636`). A failure after the caller's own abort classifies as `AiCallError` kind `cancelled` ("The request was cancelled.", `ai.service.ts:540-550`).
- **On error:** an `error` chunk or a throw → `sse.sendError(…)` and `return`, **saving nothing** (`:1296-1330`). The user row stays unanswered, and nothing records that the turn failed.
- **On success:** remove orphaned tool-calls (`:1338`) → save the assistant row (`:1361`) → dissolve precompute → `done`.
- **Message model:** `PortalMessageSchema` is `role: "user" | "assistant"` + `blocks: record[]` (`packages/core/src/models/portal-message.model.ts:13-22`). There is no status, and no cancelled or error block.
- **Precedent:** `notifyJobTerminal` already writes an assistant row for a job that was cancelled (`portal.service.ts:1043`).

### Tools under a turn

- **Wrappers:** `ToolService.buildAnalyticsTools` (`tools.service.ts:517`, wrappers `:1110-1191`) stacks the cost, lock, permission, input-character, handle-access and output-cap gates.
- **Each write is atomic per call:** the lock gate runs it inside `JobLockService.withUnlocked`, one transaction (`lock-gate.service.ts:175-180`). Calls that already finished stay committed.
- **`abortSignal` today:** only `sql_query` reads it (`sql-query.tool.ts:78-80`), plus the lock gate's admission. The bulk executor passes a never-aborted signal (`tools.service.ts:381`).
- **Job-starting tools** (`transform-entity-records`, `bulk-geocode-records`, async `sql_query`) start a job that outlives the turn. That job has its own cancel route (`POST /api/jobs/:id/cancel`, `jobs.router.ts:349-440`).

### Abort plumbing that already exists

- **Per-request signal:** `requestContextMiddleware` (`middleware/request-context.middleware.ts:14-35`, mounted globally at `app.ts:60`) gives every request an `AbortController`. It aborts with `client_gone` on `res.on("close")` before the response has finished, and exposes it via `requestContext`.
- **DB cancellation** (`db/request-cancellation.util.ts:101-170`) cuts only work that hasn't started (`"before-start"`), so a running turn's queries are untouched.
- **`SseUtil.closed`** is set only by `end()` or `sendError()`, never by a disconnect. Writes after a disconnect go to a dead socket.

### Web — `apps/web/src/utils/portal-stream.util.ts`, `PortalSession.component.tsx`

- **`cancel`** (`:145-153`) calls `endTurn`, closes the EventSource and clears streaming state. It makes **no API call**, and no turn-cancel endpoint or SDK call exists.
- **Errors:** `stream_error` / `onerror` end the turn with an error and **don't reconnect** (`:275-296`). A finished answer is replayed only by a later stream GET.
- **`handleReset`** (`:573-584`) cancels locally, then calls `resetMessages` (`PortalService.resetPortal`, `portal.service.ts:1169`) while the server turn may still be running.

### Cost

- **Agent turns** count at send time, in `POST /messages`, via `AgentTurnCeilingService.checkAdmission` (`portal.router.ts:915-926`; `agent-turn-ceiling.service.ts:39-80`).
- **Tool charges** commit per successful call (`cost-gate.service.ts:358-361`). Jobs charge when they succeed.

## The design space

### Decision 1 — Which branch the fix is built on (decided)

**Built on `epic/ai-model-control`** (the user's call, 2026-12-09), as a child of epic #1175.
- `AiService.stream` already takes `abortSignal` and classifies the caller's abort as `cancelled`, so the abort path is written once, against the API that ships.
- Building on `main` would mean threading a signal into a bare `streamText` the epic deletes, then resolving ~200 conflicting lines in `portal.service.ts`.
- The cost is that the fix reaches production with the epic rather than sooner. The bug is old, not a regression.

### Decision 2 — What triggers a server-side cancel

- **A. Client disconnect.** Abort when the stream request closes (`requestContext`'s `client_gone`).
  - The smallest change.
  - But a closed tab, a laptop lid, a flaky network or a proxy idle-out would all cancel a turn the user wanted. Today those turns finish and wait for them.
- **B. An explicit cancel request.** `POST /api/portals/:id/turn/cancel` (web Cancel and Reset call it).
  - It marks the running turn cancelled in Redis and notifies the instance holding it.
  - The holder's controller aborts.
  - Disconnects keep today's "finish in the background" behaviour.
- **C. Both.**

| | A disconnect | B explicit | C both |
|---|---|---|---|
| Closing the tab keeps the answer | ✗ | ✓ | ✗ |
| Works across API instances | ✓ (same instance) | needs Redis signal | needs Redis signal |
| Intent is unambiguous | ✗ | ✓ | ✗ |

**Lean: B.** Cancel is an intent, not a symptom. The holder may be on another ECS task, so the request writes a cancel flag next to the turn lock and publishes on a Redis channel. The portal events SSE already uses a Redis subscriber (`portal-events.router.ts:345-348`). The holder also checks the flag between steps, which covers a missed message.

### Decision 3 — How far the abort reaches

- **A. Model stream only.** It stops tokens. A tool already running finishes, and no further step starts.
- **B. Model and tools.** The signal also goes to each tool's `execute`. A tool that can stop safely, such as a read (`sql_query` already does), stops. A write tool ignores it and finishes its transaction.
- **C. Abort writes mid-flight.** This risks half-applied work across non-transactional side effects (webhooks, job enqueue).

**Lean: B.** Every write is already one transaction per call, so "finish the call in progress, start nothing after it" is the consistent rule. Reads stop at once. Jobs a turn started keep running and are cancelled from their own job controls; the cancelled-turn notice says so when the turn started one.

### Decision 4 — What a cancelled turn leaves in the transcript

- **A. Nothing.** The user row stays unanswered, and the next send leaves two user rows in a row. A later stream GET would also **re-run the cancelled question**, because the newest row is `user`.
- **B. An assistant row marked cancelled.** It holds what completed: text so far, the tool calls that ran and their results, so writes that landed are visible. A `cancelled` notice block ends it. This settles the turn: replays show it, and the next question follows it in order.
- **C. Delete the user row.** This hides writes that happened.

**Lean: B.** The user must be able to see what ran before they pressed Cancel. A new block type in `@portalai/core` (`{ type: "notice", kind: "cancelled" }`, rendered by the web) is a contract change, following `notifyJobTerminal`'s precedent of writing an assistant row for a terminal state. The orphaned-tool-call strip on the success path (`:1338`) applies here too.

### Decision 5 — The turn lock

**The 180s fixed TTL is why turns overlapped.** It needs to fix both the overlap and the out-of-order answer.

- **A. Renew it.** Refresh the lock with a heartbeat while the turn runs (e.g. every 30s, TTL 90s). Release only if still the owner (compare-and-delete with a per-turn token).
- **B. Raise the TTL.** This only moves the cliff.

**Lean: A.** A crashed holder still frees the portal within one TTL. A live one never loses its lock mid-turn. An owner token stops a late `finally` from releasing someone else's lock, which per-message keys only avoid by accident.

## Tradeoff comparison

|  | D1 epic (decided) | D2 explicit cancel | D3 model + tools | D4 cancelled row | D5 renewed lock |
|---|---|---|---|---|---|
| Contract change | — | new endpoint + SDK | tool `execute` options | core message block | — |
| Cross-instance | — | Redis flag + pub/sub | — | — | Redis |
| Spread to spec | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. **Branch:** `fix/1244-cancel-portal-turn` off `epic/ai-model-control`, PR back into the epic; #1244 is a sub-issue of epic #1175.
2. **Endpoint:** add `POST /api/portals/:id/turn/cancel`.
   - Authorization: an org-scoped load, then `resource.write` on the portal, the same as running a turn.
   - It sets `portal-turn-cancel:<portalId>:<pendingUserMessageId>` and publishes on a per-portal Redis channel.
   - It answers `202` when a turn was running, and `409 PORTAL_TURN_NOT_RUNNING` otherwise.
   - Web exposes it as `sdk.portals.cancelTurn`.
3. **Holder:** the stream route gives each turn an `AbortController`.
   - It aborts on the cancel channel message, or when the flag is seen between steps.
   - It passes the signal to `AiService.stream` and to every tool's `execute`.
   - The client disconnecting does **not** abort.
4. **Tools:** read-only tools honour the signal. Write tools finish their transaction. No step starts after the abort. `ToolService`'s wrappers forward the signal unchanged.
5. **Cancelled answer:** save an assistant row with the blocks that completed, plus a `cancelled` notice block. Send a `cancelled` SSE event, release the lock, and log `ai.error` kind `cancelled`, not `provider_error`.
6. **Turn lock:** while a turn runs, its lock is renewed by heartbeat. It's released only by its owner token. The TTL now only bounds a crashed holder.
7. **Web:**
   - Cancel calls `cancelTurn`, then shows the cancelled state when the event (or the replayed row) arrives.
   - Reset cancels and waits for the turn to settle before resetting.
   - The notice block renders as "Cancelled".

## Open questions

1. **Should a cancelled turn give back its agent-turn allowance?** It's counted at send. Lean: no. Caps are generous (`feedback_monetization_is_capability_tiering`), a refund path adds abuse surface, and tool charges already only bill completed calls.
2. **What if Cancel arrives before the turn has started** (the lock isn't held yet)? Lean: the flag still set means the holder settles as cancelled before its first model call. The endpoint answers `202` if the newest row is an unanswered user message.
3. **Should the cancelled row keep partial assistant text** (mid-sentence)? Lean: yes, followed by the notice. It is what the user saw stream, and dropping it would make the transcript disagree with the screen.
4. **Should Cancel also cancel jobs the turn started?** Lean: no. They're independent work with their own lock and cancel controls. The notice names them so the user can cancel from the job.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: the cancel signal goes through Redis (flag + pub/sub), so it reaches the holding ECS task. The lock heartbeat plus owner token removes both the overlap and the stale release. Cancelling twice is idempotent (the flag is set once, and the second request answers `202` or `409`).
- **Accuracy & auditability.** Lean: the cancelled row is the record. It names who cancelled and when, in the notice block's metadata. `ai.error` kind `cancelled` keeps it out of provider-error alerting.
- **Failure modes.**
  - If Redis is down, the cancel endpoint answers `503`, fail-closed for the cancel itself. That is safe: the turn finishes as it does today.
  - The turn lock keeps its existing fail-open.
  - A missed pub/sub message is caught by the between-steps flag check, at worst one step late.
- **Scale & unbounded growth.** Lean: one subscriber per running turn, on a per-portal channel, unsubscribed in `finally`. The flag carries the lock's TTL, so nothing accumulates.
- **Multi-tenancy.** Lean: the endpoint loads the portal org-scoped (unreadable → 404, no write → 403). Channel and flag keys are per portal and message, so one org can't signal another's turn.
- **Contract stability.**
  - The `cancelled` notice block joins the message block union in core.
  - The SSE stream gains a `cancelled` event.
  - Both are additive, and older clients treat unknown blocks as they do today (to be confirmed in spec).
- **Data lifecycle.** N/A because a cancelled row is an ordinary assistant message, and portal reset and deletion already cover it.

## What this doesn't decide

- **Cancelling a running job from the portal.** Jobs have their own cancel route and lock; tying them to a turn is a separate product decision.
- **Resuming or retrying a cancelled turn.** The user can ask again; a "retry" affordance is a separate feature.
- **Persisting failed (non-cancelled) turns.** Today an errored turn saves nothing. Decision 4's notice block could carry errors too, but that changes error UX and belongs in its own ticket.
- **Agent-turn allowance refunds.** Open question 1 leans no; a change needs its own monetization decision.

## Next step

`docs/CANCEL_PORTAL_TURN.spec.md` pins the following:
- the cancel endpoint and its codes;
- the Redis key and channel shapes;
- the lock heartbeat and owner token;
- the `cancelled` block and SSE event;
- the tool-signal rule.

`docs/CANCEL_PORTAL_TURN.plan.md` slices it, each slice landing with its own tests:
1. lock renewal + owner release;
2. the core block type;
3. the holder's abort path with the cancelled row;
4. the cancel endpoint with Redis signalling;
5. the web Cancel/Reset wiring;
6. help and troubleshooting copy and the release note.
