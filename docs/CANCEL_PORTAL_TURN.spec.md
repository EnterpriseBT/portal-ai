# Cancel a portal turn on the server — Spec

Pins the contract for a server-side portal turn cancel:
- the cancel endpoint and its Redis signal;
- the running turn's abort path and its saved answer, marked cancelled;
- the owner-held, renewed turn lock;
- the web's Cancel and Reset wiring.

Decisions come from [`docs/CANCEL_PORTAL_TURN.discovery.md`](CANCEL_PORTAL_TURN.discovery.md). Issue [#1244](https://github.com/EnterpriseBT/portal-ai/issues/1244), a child of epic #1175, built on `epic/ai-model-control`.

## Key decisions (flag for review)

1. **Cancel is an explicit request**, `POST /api/portals/:id/turn/cancel`. A client disconnect never cancels: a closed tab still gets its answer, as today.
2. **The signal crosses instances through Redis.** It is a cancel flag plus a pub/sub message. The instance running the turn aborts on the message, or on seeing the flag at a step boundary, so a missed message costs at most one step.
3. **The abort reaches the model and the tools.**
   - One `AbortSignal` goes to `AiService.stream`, and the AI SDK hands it to every tool's `execute`.
   - Read tools stop; `sql_query` already does.
   - A write already running finishes its own transaction, and no step starts after the abort.
   - Jobs a turn started keep running.
4. **A cancelled turn is saved.** It becomes an assistant row with the blocks that completed, the partial text included, plus a `turn-cancelled` block. Replays and history treat it as answered, so the question is never re-run.
5. **The turn lock has an owner and a heartbeat.** It is taken with a random token, renewed every 60s while the turn runs, and released only by its owner. A turn also aborts itself after `TURN_MAX_DURATION_MS` (15 min), which bounds the heartbeat.
6. **Clearing the conversation refuses while a turn runs.** `DELETE /api/portals/:id/messages` answers 409 `PORTAL_TURN_IN_PROGRESS`, so a cancelled answer can't land in a conversation that was just cleared. The web's Reset cancels the turn and waits for it to settle first.
7. **No refund of the agent-turn allowance.** It is counted at send. Tool charges already bill only completed calls.

## Scope

### In scope
- The cancel endpoint, its codes, OpenAPI and route-map entries, and the web SDK.
- The turn guard: owner tokens, renewal, cancel flag and channel, and `waitForAnswer` waiting while a lock is held.
- `streamResponse` abort handling, the cancelled row, the `turn_cancelled` SSE event, history reconstruction, and replay.
- The stream route: the per-turn controller, subscription, heartbeat, the max-duration cap and the owner release.
- `DELETE /messages` refusing while a turn runs.
- The web's Cancel and Reset flow and the `turn-cancelled` block renderer.
- Help copy and the release note.

### Out of scope
- Cancelling jobs a turn started, which keep their own cancel controls.
- Retrying a cancelled turn.
- Saving failed (non-cancelled) turns.
- Refunding the agent-turn allowance.
- Disconnect-triggered cancel.

## Surface

### Core contracts — `packages/core/src/contracts/portal.contract.ts`

```ts
/** #1244: the block a cancelled turn's saved answer ends with. */
export const TURN_CANCELLED_BLOCK_TYPE = "turn-cancelled" as const;
export const TurnCancelledBlockContentSchema = z.object({
  cancelledAt: z.number(),      // epoch ms
  cancelledBy: z.string(),      // the user id that sent the cancel
});
export type TurnCancelledBlockContent = z.infer<typeof TurnCancelledBlockContentSchema>;

/** #1244: SSE — the turn was cancelled and its partial answer saved. */
export const TurnCancelledEventSchema = z.object({
  type: z.literal("turn_cancelled"),
  portalId: z.string(),
  messageId: z.string(),        // the saved assistant row
});
export type TurnCancelledEvent = z.infer<typeof TurnCancelledEventSchema>;
// PortalSSEEventSchema's union gains TurnCancelledEventSchema.

export const PortalTurnCancelBodySchema = z.object({}).strict();
export const PortalTurnCancelResponsePayloadSchema = z.object({
  messageId: z.string(),        // the user message whose turn is being cancelled
});
```

- **Storage:** a block is stored as `{ type: "turn-cancelled", content: TurnCancelledBlockContent }`.
- **Rendering and pinning:** `PortalMessageBlockSchema` (`type: string`) already admits it. It is not pinnable, so it stays out of `PINNABLE_BLOCK_TYPES`.

### Error codes — `apps/api/src/constants/api-codes.constants.ts`

| Code | Status | Message (copy map beside `PORTAL_TURN_IN_PROGRESS`) |
|---|---|---|
| `PORTAL_TURN_NOT_RUNNING` | 409 | "There's no answer being generated to cancel." |
| `PORTAL_TURN_CANCEL_UNAVAILABLE` | 503 | "The answer couldn't be cancelled right now. Try again in a moment." |

`PORTAL_TURN_IN_PROGRESS` (409) is reused by `DELETE /messages`.

### Turn guard — `apps/api/src/services/portal-turn-guard.service.ts`

```ts
export const TURN_LOCK_TTL_MS = 180_000;            // unchanged: a crashed holder's backstop
export const TURN_LOCK_HEARTBEAT_MS = 60_000;
export const TURN_MAX_DURATION_MS = 15 * 60_000;    // a turn aborts itself past this
export const TURN_CANCEL_CHANNEL_PREFIX = "portal-turn-cancel:";

static turnCancelKey(portalId: string, pendingUserMessageId: string): string;
//   `portal-turn-cancel:${portalId}:${pendingUserMessageId}`

/** Returns the owner token, or null when another holder has it. Fail-open
 *  still returns a token (FAIL_OPEN_TOKEN), so the turn runs as today. */
static async acquireTurnLock(key: string): Promise<string | null>;
/** Lua compare-and-PEXPIRE. Returns false when the lock is no longer this
 *  token's. Never throws. */
static async renewTurnLock(key: string, token: string): Promise<boolean>;
/** Lua compare-and-DEL: releases only this token's lock. Never throws. */
static async releaseTurnLock(key: string, token: string): Promise<void>;

/** Sets the cancel flag (value = userId, PX TURN_LOCK_TTL_MS) and publishes
 *  `{ messageId, cancelledBy }` on `${TURN_CANCEL_CHANNEL_PREFIX}${portalId}`.
 *  Throws on Redis failure: fail-closed, and the route maps it to 503. */
static async requestCancel(portalId: string, pendingUserMessageId: string, userId: string): Promise<void>;
/** The canceller's user id, or null. Never throws (null on Redis trouble). */
static async cancelRequestedBy(portalId: string, pendingUserMessageId: string): Promise<string | null>;
```

- **`waitForAnswer`** keeps polling while the newest user row's lock is held, up to `TURN_MAX_DURATION_MS`. It stops early when the lock is gone and there's still no answer: the holder died.
- **`isTurnInProgress`** is unchanged. It is now accurate for the whole turn, because the lock is renewed.

### Cancel endpoint — `apps/api/src/routes/portal.router.ts`

`POST /api/portals/:id/turn/cancel`, body `PortalTurnCancelBodySchema` (`invalidPayload` → 400 `PORTAL_INVALID_PAYLOAD`):

1. `PortalAccessService.load(caller, id)` (unreadable → 404 `PORTAL_NOT_FOUND`), then `set.check("resource.write", …)` (→ 403 `PERMISSION_DENIED`). This is the same permission running a turn needs.
2. `newest = portalMessages.findNewest(id)`. If it isn't `role: "user"` → 409 `PORTAL_TURN_NOT_RUNNING`.
3. `requestCancel(id, newest.id, caller.userId)`. Redis failure → 503 `PORTAL_TURN_CANCEL_UNAVAILABLE`.
4. 202 `{ payload: { messageId: newest.id } }`.

A second cancel answers 202 again, so the call is idempotent. A cancel that arrives before the turn has claimed its lock is honoured: the flag is checked before the first model call.

- **`@openapi`:** tag `Portals`, `bearerAuth`, responses 202 / 400 / 403 / 404 / 409 / 503. `PortalTurnCancelResponsePayload` is registered in `src/config/swagger.config.ts`.
- **Route map** (`__tests__/config/route-authorization.map.ts`):
  ```ts
  "POST /api/portals/{id}/turn/cancel": {
    kind: "authorized",
    by: "PortalAccessService.load write (#685, #1244)",
    locks: { none: "signals the running turn; writes no entity data" },
  },
  ```

### Clearing the conversation — `DELETE /api/portals/:id/messages`

After its existing access check, the route refuses 409 `PORTAL_TURN_IN_PROGRESS` when `isTurnInProgress(id)` is true. Its route-map `by` text gains "; refuses while a turn runs (#1244)".

### Stream route — `apps/api/src/routes/portal-events.router.ts` (`/:portalId/stream`)

For the fresh-turn path, once `acquireTurnLock` returns a token:
- **Controller and cap:** create `const turn = new AbortController()`, with a `setTimeout(() => turn.abort("max_duration"), TURN_MAX_DURATION_MS)`.
- **Subscribe** a `getRedisClient().duplicate()` to `${TURN_CANCEL_CHANNEL_PREFIX}${portalId}`. A message whose `messageId === pendingUserMessageId` → `turn.abort("cancelled")`, recording `cancelledBy`. Others are ignored.
- **Heartbeat:** `setInterval(() => renewTurnLock(lockKey, token), TURN_LOCK_HEARTBEAT_MS)`.
- **Pass `abortSignal: turn.signal`** to `streamResponse`.
- **No `req`/`res` `close` handler aborts the turn.**
- **`finally`:** clear the interval and timeout, unsubscribe and `quit` the subscriber, then `releaseTurnLock(lockKey, token)`.

On the waiting path, a replayed cancelled row emits `turn_cancelled` (below).

### Turn — `apps/api/src/services/portal.service.ts`

`streamResponse`'s argument gains two fields:

```ts
abortSignal?: AbortSignal;
/** Who cancelled, read when the signal aborts with "cancelled". */
cancelledBy?: () => string | undefined;
```

- **Before the first model call:** if `cancelRequestedBy(portalId, pendingUserMessageId)` is set, abort at once and save a cancelled row holding only the `turn-cancelled` block. `pendingUserMessageId` is passed by the route.
- **Model call:** `abortSignal` is passed to `AiService.stream`. `prepareStep` wraps `narrationStepPrep()` so that each step first checks `cancelRequestedBy` and aborts when it's set.
- **Detecting the cancel:** a chunk `type: "abort"`, or an error or throw while `abortSignal.aborted`, is a cancel, not a failure.
  - For `"cancelled"` it saves the cancelled row.
  - For `"max_duration"` it keeps today's error path, `sse.sendError(AI_CALL_ERROR_MESSAGES.timeout)`, with nothing saved.
- **The cancelled row** is an assistant row like a finished turn's:
  - the current text is flushed to a `text` block;
  - orphaned tool-calls are stripped, as on the success path;
  - `storableBlocks` is applied;
  - then `{ type: "turn-cancelled", content: { cancelledAt, cancelledBy } }` is appended.
  - Dissolve precompute runs over its blocks as usual.
- **On save:** it sends `turn_cancelled` `{ portalId, messageId }` and no `done`. It logs `info` "Agent turn cancelled" `{ portalId, messageId, cancelledBy, steps }`.
- **No `ai.error` with kind `provider_error`:** `AiService`'s classification already makes it `cancelled`.
- **`reconstructModelMessages`** maps a `turn-cancelled` block to an assistant text part "(The user cancelled this answer before it finished.)". That keeps history alternating and tells the model the answer is incomplete.
- **`replayTurn`** emits `turn_cancelled` for a row that ends in a `turn-cancelled` block, after its `delta` and `tool_result` events.

### Tools

The AI SDK passes `abortSignal` in each tool's `execute` options. The wrappers built in `ToolService.buildAnalyticsTools` (`apps/api/src/services/tools.service.ts:517`) forward `options` unchanged: cost, lock, permission, input-character, handle-access and output-cap. Write tools don't read it, and a running write finishes its transaction. `sql_query` (`apps/api/src/tools/sql-query.tool.ts:78-80`) and the lock gate's admission (`apps/api/src/services/lock-gate.service.ts:175`) already honour it.

### Web

- **`sdk.portals.cancelTurn(portalId)`** (`apps/web/src/api/portals.api.ts`): `useAuthMutation<PortalTurnCancelResponsePayload, void>`, `POST /api/portals/:id/turn/cancel`.
- **`apps/web/src/utils/portal-stream.util.ts`:**
  - `cancel(): Promise<void>` sets `isCancelling`. It calls the injected `requestCancel` and keeps the EventSource open.
    - On `turn_cancelled`, it finalises the turn like `done`.
    - On 409 `PORTAL_TURN_NOT_RUNNING`, or a failure, or no terminal event within 15s, it closes locally (today's behaviour) and calls `onDone` so the portal refetches.
  - It adds a `turn_cancelled` listener.
  - The returned state gains `isCancelling`.
- **`PortalSession.component.tsx`:**
  - `handleCancel` awaits `cancel()`, and the Cancel button reads "Cancelling…" and is disabled while cancelling.
  - `handleReset` awaits `cancel()` when streaming, then resets. A 409 `PORTAL_TURN_IN_PROGRESS` from the reset shows the existing error toast.
- **New `apps/web/src/components/TurnCancelledBlock.component.tsx`:** pure UI, props `TurnCancelledBlockContent`. It renders an inline notice with the text "You cancelled this answer. Anything shown above it ran before you cancelled; jobs it started keep running." `renderWebBlock` routes `turn-cancelled` to it, and `WEB_BLOCK_TYPES` gains it.

### Help — `packages/core/src/content/troubleshooting.util.ts`

A new entry:
- **Symptom:** "An answer in a portal says it was cancelled".
- **Cause:** someone with write access to the portal pressed Cancel; it names no role.
- **Fix:** anything the answer did before the cancel stays (records it changed included), and jobs it started keep running until cancelled from their progress card. Ask the question again to get a full answer.
- **Aliases:** "portal cancel didn't undo", "cancelled answer".

## Migration
None. No schema change: the block lives in `portal_messages.blocks` (jsonb), and the lock is Redis-only.

## Seed
None.

## TDD test plan

Run from each package: `cd apps/api && npm run test:unit -- --testPathPattern=<file>` / `npm run test:integration -- --testPathPattern=<file>`; `cd apps/web && npm run test:unit -- …`; `cd packages/core && npm run test:unit -- …`.

### Core — `packages/core/src/__tests__/contracts/portal.contract.test.ts` (≈4)
- The `TurnCancelledEvent` and `TurnCancelledBlockContent` schemas parse and refuse.
- `PortalSSEEventSchema` accepts `turn_cancelled`.
- `PortalTurnCancelBodySchema` refuses an unknown key.

### API unit — `apps/api/src/__tests__/services/portal-turn-guard.service.test.ts` (≈10)
- `acquireTurnLock` returns a token, null when held, and `FAIL_OPEN_TOKEN` on a Redis error.
- `renewTurnLock` extends only its own token's lock.
- `releaseTurnLock` leaves another token's lock in place.
- `requestCancel` sets the flag with its TTL and publishes `{ messageId, cancelledBy }`, and throws on Redis failure.
- `cancelRequestedBy` returns the user id, null, or null on error.
- `waitForAnswer` keeps polling while the lock is held, and gives up once it's gone with no answer.

### API unit — `apps/api/src/__tests__/services/portal.service.test.ts` (≈9)
- `abortSignal` reaches `AiService.stream`.
- An `abort` chunk mid-turn saves a cancelled row. It holds the partial text, the completed tool-call/result pair, the orphaned call stripped, and `turn-cancelled` last. It sends `turn_cancelled` and no `done`.
- A thrown error while aborted is treated the same.
- A flag already set before the first call saves a notice-only row and makes no model call.
- `prepareStep` aborts when the flag appears between steps.
- `max_duration` takes the timeout error path and saves nothing.
- `reconstructModelMessages` maps `turn-cancelled` to the assistant text part.
- `replayTurn` emits `turn_cancelled`.

### API unit — `apps/api/src/__tests__/routes/portal-events.router.test.ts` (≈7)
- A matching channel message aborts the signal handed to `streamResponse`; another `messageId` doesn't.
- A client `close` does not abort.
- The heartbeat renews with the token on each interval.
- `finally` unsubscribes, clears the timers and releases with the token.
- The max-duration timer aborts with `"max_duration"`.

### API integration — `apps/api/src/__tests__/__integration__/routes/portal.router.integration.test.ts` (≈8)
- **Cancel:** 202 with the pending `messageId` (flag set, message published); 202 again on repeat.
- **Refusals:**
  - 409 `PORTAL_TURN_NOT_RUNNING` when the newest row is the assistant's or there are none;
  - 400 on an unknown body key;
  - 503 when Redis fails.
- **Clear:** `DELETE /messages` gives 409 `PORTAL_TURN_IN_PROGRESS` while a lock is held, and 200 after.

### API integration — `apps/api/src/__tests__/__integration__/routes/portal.router.authorization.integration.test.ts` (≈3)
- Another org's portal → 404.
- A reader with a read grant → 403 `PERMISSION_DENIED`.
- The author → 202.

The route-map guard covers the new entry automatically.

### Web — (≈9)
- **`apps/web/src/__tests__/portal-stream-tool-steps.test.ts`** (mock EventSource):
  - `cancel` calls `requestCancel` and keeps the stream open;
  - `turn_cancelled` finalises the turn;
  - a 409 closes locally;
  - a 15s timeout closes locally and calls `onDone`;
  - `isCancelling` toggles.
- **`apps/web/src/__tests__/PortalMessage.test.tsx`:** a `turn-cancelled` block renders the notice and has no pin affordance.
- **`apps/web/src/__tests__/TurnCancelledBlock.test.tsx`:** the notice text.
- **`apps/web/src/__tests__/PortalSession.test.tsx`:** Cancel shows "Cancelling…" disabled; Reset awaits cancel before resetting.

### Help — `packages/core/src/__tests__/content/help-findability.test.ts` (≈1)
"cancelled answer" finds the new entry.

**Totals ≈ 51 cases.**

## Acceptance criteria
- [ ] Clicking Cancel mid-turn stops the server's model calls within one step:
  - no tool call starts after the cancel reaches the holder;
  - the provider sees its request closed.
- [ ] A write tool running at the moment of cancel either completes fully or not at all, never partially.
- [ ] The cancelled turn appears once, in order, before any later question, with what completed and the notice "You cancelled this answer…". It survives a reload.
- [ ] No answer for the cancelled turn arrives later.
- [ ] The next question can be sent as soon as the cancelled turn settles, and the model treats the earlier answer as incomplete.
- [ ] Closing the tab mid-turn does not cancel it: the answer is there on return.
- [ ] A turn longer than 180s keeps its lock: a second send is refused with `PORTAL_TURN_IN_PROGRESS` until it ends, and no two turns overlap.
- [ ] Clearing the conversation during a turn cancels the turn first, then clears; the API refuses a clear while a turn runs.
- [ ] Cancel works when the turn runs on a different API instance from the one receiving the cancel.
- [ ] Only a caller with write on the portal can cancel (others get 403, other orgs 404).
- [ ] With Redis down, Cancel answers 503 and the turn finishes as today.
- [ ] No `ai.error` with kind `provider_error` is logged for a cancel.

## Risks & rollback
- **A lost cancel message.** The flag check at each step and before the first call bounds the delay to one step. A turn stuck inside one very long model call stops when the AI SDK honours the signal, which happens immediately for an in-flight HTTP request.
- **Heartbeat outliving its turn.** The interval is cleared in `finally`, and `TURN_MAX_DURATION_MS` caps any turn. A crashed holder's lock expires within `TURN_LOCK_TTL_MS`, as today.
- **Failure policy is split by design.**
  - The turn lock and the flag read stay fail-open, so a turn is never blocked on Redis.
  - `requestCancel` is fail-closed (503). An unrecorded cancel must not look successful, and the turn then simply finishes as before.
- **Older web clients** ignore `turn_cancelled` and the new block, because unknown events have no listener and blocks with no renderer are hidden. They still close locally on Cancel, as today.
- **Rollback** is a revert of the PR. Rows saved with a `turn-cancelled` block stay readable: the block is hidden by old clients and skipped by the old `reconstructModelMessages`.

## Files touched
- **Edit:** `packages/core/src/contracts/portal.contract.ts`, `packages/core/src/content/troubleshooting.util.ts`
- **Edit:** `apps/api/src/constants/api-codes.constants.ts`, `apps/api/src/services/portal-turn-guard.service.ts`, `apps/api/src/services/portal.service.ts`, `apps/api/src/routes/portal-events.router.ts`, `apps/api/src/routes/portal.router.ts`, `apps/api/src/config/swagger.config.ts`, `apps/api/src/__tests__/config/route-authorization.map.ts`
- **Edit:** `apps/web/src/api/portals.api.ts`, `apps/web/src/utils/portal-stream.util.ts`, `apps/web/src/components/PortalSession.component.tsx`, `apps/web/src/components/PortalMessage.component.tsx`
- **New:** `apps/web/src/components/TurnCancelledBlock.component.tsx`, its story, and `apps/web/src/__tests__/TurnCancelledBlock.test.tsx`
- **Tests:** as listed in the test plan.
- **New:** `release-notes/unreleased/1244-cancel-portal-turn.md`, `kind: fix`: "Cancelling an answer in a portal now stops it: the assistant stops working, keeps what it had done, and marks the answer as cancelled."

## Next step
`docs/CANCEL_PORTAL_TURN.plan.md` sequences this into about six TDD slices on this branch:
1. the core contracts and codes;
2. the turn guard's owner token, renewal and cancel signal;
3. `streamResponse`'s abort path, cancelled row, history and replay;
4. the stream route's controller, subscription and heartbeat;
5. the cancel endpoint and the clear refusal;
6. the web Cancel and Reset wiring with the notice block, help copy and the release note.
