# Retry failed only starts a turn — Condensed design (#1421)

**Issue:** [EnterpriseBT/portal-ai#1421](https://github.com/EnterpriseBT/portal-ai/issues/1421) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The bulk-failures block's **Retry failed only** posts its retry message (`POST /api/portals/:id/messages`) and stops. Nothing opens `/api/sse/portals/:id/stream`, so no turn runs. The button stays on "Retrying…", and the message sits unanswered until the user types something else. The composer's send adds the optimistic message, posts it, then calls `streamActions.send(portalId)`, and it handles the turn limit and refusals. The block is rendered deep in the transcript and can't reach any of that. This change routes the retry through the session's own send, so a retry behaves exactly like a typed message. `apps/web` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Retry container | `apps/web/src/components/BulkFailuresTableBlock.component.tsx:223` | reads `portalId` from route params, `sendMessage.mutate`, latches `submitted` forever |
| Retry button | `BulkFailuresTableBlock.component.tsx:99` | raw `Button`, `disabled={retrying \|\| …}` |
| Retry text | `apps/web/src/utils/bulk-failures-retry.util.ts` (`retryFailedMessage`) | unchanged |
| Block dispatch | `apps/web/src/components/PortalMessage.component.tsx:31` (`renderWebBlock`) | used for persisted (`:273`) and streaming (`PortalSession.component.tsx:149`) blocks |
| Composer send | `apps/web/src/components/PortalSession.component.tsx:623` (`handleSubmit`) | optimistic message → `sendMessage.mutateAsync` → `streamActions.send`; `AGENT_TURN_LIMITED` → notice, other refusals → toast |
| Composer lock | `PortalSession.component.tsx` (`chatLock`: read-only → job → station) | the composer honours it, the retry button doesn't |
| Context precedent | `apps/web/src/utils/portal-launcher.context.ts` | `createContext` + throwing `use…` hook |

## Decision — how the block reaches the session's send

- **A. Thread a callback** `PortalSessionUI` → `PortalMessage` → `renderWebBlock(block, ctx)` → block. That's three signatures plus the streaming call site, just to deliver one function.
- **B. A portal-session context** (`PortalSessionSendContext`), provided by `PortalSession` around its UI and read by the block's container. It follows the `PortalLauncherContext` precedent.

**Chosen: B.** The block's container is already the wiring half of its file (Component File Policy), so reading a context there is allowed. `renderWebBlock` stays pure. The context value is `{ send(message): Promise<boolean>, lock: { locked, reason }, isStreaming }`:

- `send` is `handleSubmit`'s body, split out as `sendTurn(message, { restoreDraft })`. The composer calls it with `restoreDraft: true`. The retry doesn't, because the composer was never cleared for it.
- It returns `false` when the send is refused (turn limit or another refusal). Those still go through the same notice or toast as a typed message.
- Outside a provider (a pinned result, Storybook), the hook returns `null` and the container hides the button. The failures table is already unpinnable (`PortalMessage.component.tsx:244`), so this is only a guard.

**Button state.** The UI component's `retrying: boolean` becomes `retryGate: ActionGate`, rendered through `GatedButton`. A raw `disabled` would leave a dead button with no reason. The gate's states:

- `disable("Retrying…")` while the send is in flight.
- `disable(<lock reason>)` while the composer is locked.
- `disable("Wait for the current answer to finish")` while a turn streams.
- `hide` after a successful send. The retry has become a user message in the transcript, so the button goes away rather than inviting a second retry of the same keys.
- On a refused send, the gate returns to `allow` so the user can try again.

## Plan — 1 slice

**Files**
- new `apps/web/src/utils/portal-session-send.context.ts`: the context, its value type, and `usePortalSessionSend()` (returns `null` outside a provider).
- edit `apps/web/src/components/PortalSession.component.tsx`: split out `sendTurn`, and wrap the `PortalSessionUI` render in the provider (value memoised on `sendTurn`, `chatLock` and `isStreaming`).
- edit `apps/web/src/components/BulkFailuresTableBlock.component.tsx`: the container uses the context, drops `useParams`, `sdk` and `as never`, and computes `retryGate`. The UI takes `retryGate` through `GatedButton`.
- release note `release-notes/unreleased/1421-retry-failed-only.md`, `kind: fix`.

**Tests** (`npm run test:unit -w @portalai/web -- --testPathPattern '(BulkFailuresTableBlock|PortalSession)'`)
- `apps/web/src/__tests__/BulkFailuresTableBlock.test.tsx`: the UI renders each gate (allow, disable with its reason, hide), and axe passes on the disabled state.
- `apps/web/src/__tests__/PortalSession.test.tsx`: the regression test. A transcript holding a failures block, then clicking **Retry failed only**, posts the retry message and then calls the stream's `send` (the existing mocks in that file). Also: a turn-limit refusal shows the turn-limit notice and re-enables the button, and a job lock disables it with the composer's reason.

## Smoke (manual, against your dev stack)

1. In a portal on a station with `loans`, ask: "Add a number column bad to loans and fill it with the text 'n/a' for every record (expression 'n/a' AS bad)." A **Per-record failures** table appears.
2. Click **Retry failed only**. The retry message appears at once as your message, the typing indicator shows, and the assistant streams a reply that re-calls `transform_entity_records` scoped to the failed keys. The button is gone once the message is sent.
3. Reload. The retry message is followed by the assistant's reply, with no orphaned message at the end.
4. Start a new failing transform, and while the assistant is still answering, look at an earlier failures table's button. It is disabled and its tooltip says to wait for the current answer.
5. With the org at its agent-turn limit (lower it locally), click **Retry failed only**. The turn-limit notice shows, as it would for a typed message, and the button can be pressed again.
6. Keyboard: Tab to the button, press Enter, and confirm it behaves as in step 2.

## Out of scope

- The retry message's wording and the agent's handling of it (`retryFailedMessage`, `transform_entity_records`): both already work once a turn runs.
- #1422 (added vs filled counts on cross-entity writes).
