import { createContext, useContext } from "react";

/**
 * #1421: the portal session's own send, for something in its transcript that
 * sends a message on the user's behalf (Retry failed only). Going through it
 * makes that message the same as a typed one: it shows at once, its turn
 * streams, and a refusal (the turn limit, a lost permission) is reported the
 * way the composer reports it.
 */
export interface PortalSessionSend {
  /** Sends `message` and runs its turn. Resolves false when it was refused. */
  send: (message: string) => Promise<boolean>;
  /** Why the composer can't send right now (a running job, read-only, a
   *  station gone), or null. Anything that sends follows the same lock. */
  lockReason: string | null;
  /** An answer is streaming, so a new message would be refused. */
  isStreaming: boolean;
}

export const PortalSessionSendContext = createContext<PortalSessionSend | null>(
  null
);

/** The enclosing portal session's send, or null outside one (a pinned result,
 *  a story), where nothing can send. */
export function usePortalSessionSend(): PortalSessionSend | null {
  return useContext(PortalSessionSendContext);
}
