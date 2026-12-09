# Cancel a portal turn on the server — Plan

**TDD-sequenced implementation of the server-side portal turn cancel:**
- the shared contracts;
- the turn guard's owner-held, renewed lock and its cancel signal;
- `streamResponse`'s abort path and cancelled answer;
- the stream route's per-turn controller;
- the cancel endpoint;
- the web's Cancel and Reset flow.

Spec: `docs/CANCEL_PORTAL_TURN.spec.md`. Discovery: `docs/CANCEL_PORTAL_TURN.discovery.md`. Issue: #1244 (epic #1175). It builds on the epic's `AiService.stream`, which already accepts `abortSignal`, classifies a caller's abort as `cancelled` (#1172) and forwards `onAbort`. It also relies on AI SDK 6's `abort` stream part, which hands the signal to tool `execute`.

There are six slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `fix/1244-cancel-portal-turn` / PR #1245**, one feature and one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests from each package (never invoke jest directly — `feedback_use_npm_test_scripts`), touched files only:

```bash
cd packages/core && npm run test:unit -- --testPathPattern=<file>
cd apps/api && npm run test:unit -- --testPathPattern=<file>
cd apps/api && npm run test:integration -- --testPathPattern=<file>
cd apps/web && npm run test:unit -- --testPathPattern=<file>
```

Each slice:
1. write failing tests;
2. make the smallest change that greens them;
3. run them, focused;
4. at the boundary, run `npm run lint && npm run type-check` in each touched package, and `npm run build` after the core change (`feedback_core_model_change_run_full_build`);
5. move to the next slice.

Sequencing rationale:
- **Slice 1 — contracts and codes.** Leaf types every later slice imports. It changes shipped source, so it carries the release note.
- **Slice 2 — turn guard.** Owner tokens, renewal, the cancel flag and channel. Pure Redis logic with no turn behaviour. It changes `acquireTurnLock`'s return type, so the stream route's two call sites move with it to keep the tree compiling.
- **Slice 3 — `streamResponse`.** The abort path and cancelled row, history and replay, driven by a signal the tests abort directly. Nothing triggers a cancel in production yet.
- **Slice 4 — the stream route.** The controller, subscription, heartbeat and max-duration cap. After this slice a published cancel message stops a turn end to end on the server.
- **Slice 5 — the cancel endpoint and the clear refusal.** The public way in, plus its authorization and the route map.
- **Slice 6 — web.** Cancel and Reset, the notice block, help copy. Here the user-visible behaviour arrives.

There is no migration and no seed: the block lives in jsonb, and the lock and signal are Redis-only.

---

## Slice 1 — Contracts and error codes

The shared shapes and the two new codes. Nothing uses them yet.

**Files**

- Edit: `packages/core/src/contracts/portal.contract.ts`:
  - `TURN_CANCELLED_BLOCK_TYPE`, `TurnCancelledBlockContentSchema`;
  - `TurnCancelledEventSchema`, added to `PortalSSEEventSchema`;
  - `PortalTurnCancelBodySchema` (`.strict()`), `PortalTurnCancelResponsePayloadSchema`, and their types.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: `PORTAL_TURN_NOT_RUNNING` and `PORTAL_TURN_CANCEL_UNAVAILABLE`, with their copy entries beside `PORTAL_TURN_IN_PROGRESS`.
- New: `release-notes/unreleased/1244-cancel-portal-turn.md`, `kind: fix`, with the spec's sentence.
- Edit: `packages/core/src/__tests__/contracts/portal.contract.test.ts`.

**Steps**

1. **Tests** (spec, Core ≈4): the block content and event parse and refuse; the SSE union accepts `turn_cancelled`; the cancel body refuses an unknown key. Run; they fail.
2. **Implement** the schemas and codes, then add the release note. Green.
3. Lint, type-check, `npm run build` (core ripples to web and site), and `npm run lint:release-notes`.

**Done when:** the core contract cases pass. `strict-request-bodies.test.ts` stays green with the new body schema. The release-note lint passes.

**Risk:** none.

---

## Slice 2 — Turn guard: owner token, renewal, cancel signal

The lock becomes owner-held and renewable. Cancel can be requested and read.

**Files**

- Edit: `apps/api/src/services/portal-turn-guard.service.ts`:
  - `TURN_LOCK_HEARTBEAT_MS`, `TURN_MAX_DURATION_MS`, `TURN_CANCEL_CHANNEL_PREFIX`, `FAIL_OPEN_TOKEN`;
  - `acquireTurnLock` now returns `string | null`;
  - `renewTurnLock` (Lua compare-and-PEXPIRE);
  - `releaseTurnLock(key, token)` (Lua compare-and-DEL);
  - `turnCancelKey`, `requestCancel` (fail-closed), `cancelRequestedBy` (fail-open);
  - `waitForAnswer` polls while the lock is held, up to `TURN_MAX_DURATION_MS`.
- Edit: `apps/api/src/routes/portal-events.router.ts`: the existing acquire and release use the token (`acquired = token !== null`; `releaseTurnLock(lockKey, token)`). There is no behaviour change yet.
- Edit: `apps/api/src/__tests__/services/portal-turn-guard.service.test.ts`, and the router test's guard mock (the new signatures).

**Steps**

1. **Tests** (spec, turn guard ≈10):
   - acquire returns a token, `null`, or `FAIL_OPEN_TOKEN`;
   - renew and release only for the matching token;
   - `requestCancel` sets the flag and TTL, publishes, and throws on Redis failure;
   - `cancelRequestedBy` returns a user, `null`, or `null` on error;
   - `waitForAnswer` keeps waiting while the lock is held, and stops once it's gone.

   Run; they fail.
2. **Implement** the guard, then adapt the route's two call sites. Green, including the existing `portal-events.router.test.ts`.
3. Lint and type-check.

**Done when:** the guard cases pass and every existing stream-route test passes unchanged.

**Risk:** the guard test mocks the Redis client by hand (`set` / `del` / `exists`, `portal-turn-guard.service.test.ts:16-17`), so the Lua scripts never execute in unit tests. The mock gains `eval` and `publish`. The tests assert the script is called with the key and token, and simulate its 0/1 result. The compare-and-act semantics themselves are covered by the slice 5 integration test against real Redis: a release with the wrong token leaves the lock, so `DELETE /messages` still refuses.

---

## Slice 3 — `streamResponse` abort path and cancelled answer

A turn whose signal aborts saves a cancelled answer instead of failing. History and replay understand it.

**Files**

- Edit: `apps/api/src/services/portal.service.ts`:
  - `streamResponse` gains `abortSignal`, `cancelledBy` and `pendingUserMessageId`;
  - the flag is checked before the first call;
  - `prepareStep` wraps `narrationStepPrep()` with the per-step flag check;
  - `abort` chunks and errors raised while aborted go to `saveCancelledTurn`: flush text, strip orphans, `storableBlocks`, add the `turn-cancelled` block, run the dissolve precompute, send `turn_cancelled`, and log "Agent turn cancelled";
  - `max_duration` → the timeout error path;
  - `reconstructModelMessages` maps the block to its assistant text part;
  - `replayTurn` emits `turn_cancelled`.
- Edit: `apps/api/src/routes/portal-events.router.ts`: pass `pendingUserMessageId` (the signal arrives in slice 4).
- Edit: `apps/api/src/__tests__/services/portal.service.test.ts`.

**Steps**

1. **Tests** (spec, `portal.service` ≈9):
   - the signal reaches `AiService.stream`;
   - an `abort` chunk saves a cancelled row with partial text, the completed pair and the orphan stripped, notice last, `turn_cancelled` and no `done`;
   - a thrown error while aborted is handled the same way;
   - a pre-set flag saves a notice-only row and makes no model call;
   - the between-steps flag aborts;
   - `max_duration` saves nothing and sends the timeout copy;
   - reconstruction and replay handle the block.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the service cases pass, and the existing `streamResponse`, replay and reconstruction tests are unchanged.

**Risk:** the AI SDK may end `fullStream` with an `abort` part or throw, depending on where the abort lands. Both paths are tested. `onAbort` replaces `onFinish` there, so `ai.usage` isn't logged for a cancelled turn. That's acceptable, and the plan notes it in the PR.

---

## Slice 4 — Stream route: per-turn controller, cancel subscription, heartbeat

A published cancel message (or the flag) now stops a running turn on whichever instance holds it. The lock is renewed for the turn's whole life.

**Files**

- Edit: `apps/api/src/routes/portal-events.router.ts`:
  - an `AbortController` per turn, with a max-duration `setTimeout`;
  - a `getRedisClient().duplicate()` subscribed to the portal's cancel channel, which matches the `messageId` and records `cancelledBy`;
  - a heartbeat `setInterval(renewTurnLock)`;
  - `abortSignal` and `cancelledBy` passed to `streamResponse`;
  - `finally` cleans up, then releases with the token;
  - no `close` handler aborts the turn.
- Edit: `apps/api/src/__tests__/routes/portal-events.router.test.ts`.

**Steps**

1. **Tests** (spec, router ≈7):
   - a matching message aborts the signal handed to `streamResponse`, and another `messageId` doesn't;
   - a client `close` doesn't abort;
   - the heartbeat renews with the token on fake timers;
   - `finally` unsubscribes, clears both timers and releases with the token;
   - max-duration aborts with `"max_duration"`.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the router cases pass. The server half is complete: a cancel published by hand (`PUBLISH portal-turn-cancel:<portalId> …`) stops a live turn.

**Risk:** a subscriber leak if a throw skips cleanup. All setup happens after the `try` opens, and the `finally` test covers the leak.

---

## Slice 5 — Cancel endpoint and the clear refusal

The authorized way in, plus the rule that a turn's answer can't land in a conversation that was just cleared.

**Files**

- Edit: `apps/api/src/routes/portal.router.ts`:
  - `POST /:id/turn/cancel`: access, then write check, then `findNewest`, then `requestCancel`, then 202, or 409 / 503, with an `@openapi` block;
  - `DELETE /:id/messages` refuses 409 `PORTAL_TURN_IN_PROGRESS` while `isTurnInProgress`.
- Edit: `apps/api/src/config/swagger.config.ts`: register `PortalTurnCancelResponsePayload`.
- Edit: `apps/api/src/__tests__/config/route-authorization.map.ts`: the new entry, and the `DELETE /messages` `by` text.
- Edit: `apps/api/src/__tests__/__integration__/routes/portal.router.integration.test.ts`, `…/portal.router.authorization.integration.test.ts`.

**Steps**

1. **Tests** (spec, integration ≈8 + authorization ≈3):
   - 202 with the pending `messageId`, the flag and the publish, and again on repeat;
   - 409 when nothing is pending;
   - 400 on an unknown key;
   - 503 when Redis fails;
   - `DELETE` returns 409 while a lock is held, then 200 after;
   - another org gets 404, a reader 403, the author 202.

   Run; they fail.
2. **Implement.** Green, including the route-map guard.
3. Lint and type-check.

**Done when:** the endpoint and authorization cases pass and the route-map guard is green.

**Risk:** none. The endpoint only signals; slice 4 does the stopping.

---

## Slice 6 — Web Cancel and Reset, the notice block, help copy

The user-facing behaviour.

**Files**

- Edit: `apps/web/src/api/portals.api.ts`: `cancelTurn(portalId)`.
- Edit: `apps/web/src/utils/portal-stream.util.ts`:
  - `cancel()` is async: it requests the cancel, keeps the stream open, and sets `isCancelling`;
  - a `turn_cancelled` listener;
  - a 409, an error or a 15s timeout falls back to closing locally and calling `onDone`.
- Edit: `apps/web/src/components/PortalSession.component.tsx`: wire `requestCancel`; "Cancelling…" disabled; Reset awaits the cancel, then resets.
- New: `apps/web/src/components/TurnCancelledBlock.component.tsx` (pure UI), plus `apps/web/src/stories/TurnCancelledBlock.component.stories.tsx` (rendering the pure component).
- Edit: `apps/web/src/components/PortalMessage.component.tsx`: route `turn-cancelled` in `renderWebBlock`, and add it to `WEB_BLOCK_TYPES`.
- Edit: `packages/core/src/content/troubleshooting.util.ts`: the "An answer in a portal says it was cancelled" entry.
- Tests:
  - `apps/web/src/__tests__/portal-stream-tool-steps.test.ts`, `PortalMessage.test.tsx`, `PortalSession.test.tsx`;
  - new `apps/web/src/__tests__/TurnCancelledBlock.test.tsx`;
  - `packages/core/src/__tests__/content/help-findability.test.ts`.

**Steps**

1. **Tests** (spec, Web ≈9 + Help ≈1):
   - cancel requests and keeps the stream open; `turn_cancelled` finalises the turn;
   - a 409 closes locally; the timeout closes and calls `onDone`; `isCancelling` toggles;
   - the notice renders and has no pin;
   - Cancelling… is disabled; Reset awaits the cancel;
   - "cancelled answer" finds the help entry.

   Run; they fail.
2. **Implement.** Green.
3. Lint and type-check (web and core), and `npm run lint:web-bundle`.

**Done when:** the web and help cases pass, and the full flow works against the dev stack: Cancel mid-turn shows "Cancelling…", then the partial answer with the notice, in order, and a reload keeps it.

**Risk:** `apps/web` partial module mocks break on new exports (`project_web_partial_module_mocks`). Add `cancelTurn` to the SDK mocks the session tests use.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Core contracts, codes, release note | Core contract tests; `build`; `lint:release-notes` |
| 2 | Owner-token lock, renewal, cancel flag and channel | Guard tests; existing router tests unchanged |
| 3 | `streamResponse` abort → cancelled row, history, replay | Service tests |
| 4 | Stream route controller, subscription, heartbeat, cap | Router tests; a manual publish stops a live turn |
| 5 | `POST /turn/cancel`, the `DELETE /messages` refusal | Integration and authorization tests; route-map guard |
| 6 | Web Cancel/Reset, notice block, help copy | Web and help tests; bundle budget; dev-stack check |

## Cross-slice notes

- **The core dist goes stale after slice 1.** Rebuild core before the API or web tests pick up the new contracts (`project_stale_core_dist_after_branch_switch`), and restart the API dev server for any manual check (`project_api_dev_server_stale_core`).
- **The epic conflict surface is `portal.service.ts`.** Keep the slice 3 changes local to `streamResponse`, `saveCancelledTurn`, `reconstructModelMessages` and `replayTurn`, so a later merge from the epic stays mechanical.
- **Doc sync in this PR:**
  - the troubleshooting entry (slice 6);
  - the release note (slice 1);
  - `PORTAL_TURN_NOT_RUNNING` / `PORTAL_TURN_CANCEL_UNAVAILABLE` copy (slice 1).

  No tool description, system prompt or glossary term changes. If `faq.util.ts` describes Cancel, re-check it in slice 6.
- **Manual walk later:** the cross-instance cancel needs two API processes against one Redis. That belongs in the smoke doc, not a unit test.

## Next step

Implementation starts on `fix/1244-cancel-portal-turn` with slice 1, tests first, one commit per slice, once this plan is confirmed.
