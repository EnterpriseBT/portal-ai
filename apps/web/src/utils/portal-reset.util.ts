import { CANCEL_SETTLE_TIMEOUT_MS } from "./portal-stream.util";

/** The clear's refusal while a turn runs (#1244). */
const TURN_IN_PROGRESS_CODE = "PORTAL_TURN_IN_PROGRESS";
/** The cancel's refusal when the turn had already ended (#1244). */
const TURN_NOT_RUNNING_CODE = "PORTAL_TURN_NOT_RUNNING";

/** How often a clear refused by a running turn is tried again. */
export const RESET_RETRY_INTERVAL_MS = 250;

const codeOf = (err: unknown): unknown =>
  (err as { code?: unknown } | null)?.code;

export interface ClearPortalConversationOptions {
  /** Clears the conversation on the server (`DELETE …/messages`). */
  clear: () => Promise<unknown>;
  /** Asks the server to stop the portal's running turn. */
  cancel: () => Promise<unknown>;
  /** Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  timeoutMs?: number;
  intervalMs?: number;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * #1244: clears a portal's conversation, stopping a turn this page doesn't
 * know about first. A turn started in another tab (or on another device)
 * makes the clear answer 409 `PORTAL_TURN_IN_PROGRESS`; the user asked to
 * reset, so cancel that turn and clear once it has ended and saved. A turn
 * that ended meanwhile (the cancel's `PORTAL_TURN_NOT_RUNNING`) just lets
 * the next try through. Rejects with the server's error when the clear is
 * refused for any other reason, when the cancel can't be recorded, or when
 * the turn hasn't ended within `CANCEL_SETTLE_TIMEOUT_MS`.
 */
export async function clearPortalConversation({
  clear,
  cancel,
  sleep = defaultSleep,
  now = Date.now,
  timeoutMs = CANCEL_SETTLE_TIMEOUT_MS,
  intervalMs = RESET_RETRY_INTERVAL_MS,
}: ClearPortalConversationOptions): Promise<void> {
  try {
    await clear();
    return;
  } catch (err) {
    if (codeOf(err) !== TURN_IN_PROGRESS_CODE) throw err;
  }

  try {
    await cancel();
  } catch (err) {
    if (codeOf(err) !== TURN_NOT_RUNNING_CODE) throw err;
  }

  const deadline = now() + timeoutMs;
  for (;;) {
    await sleep(intervalMs);
    try {
      await clear();
      return;
    } catch (err) {
      if (codeOf(err) !== TURN_IN_PROGRESS_CODE || now() >= deadline) {
        throw err;
      }
    }
  }
}
