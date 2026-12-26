import { useState, useRef, useEffect, useCallback } from "react";

import type {
  PortalMessageResponse,
  PortalMessageBlock,
  DeltaEvent,
  ToolCallEvent,
  ToolCallEndEvent,
  ToolResultEvent,
  DoneEvent,
  StreamErrorEvent,
  TurnCancelledEvent,
  TurnCancelledBlockContent,
} from "@portalai/core/contracts";
import { TURN_CANCELLED_BLOCK_TYPE } from "@portalai/core/contracts";

import { sse } from "../api/sse.api";

// --- Types ---

/**
 * #1244: how long a requested cancel may take to end the stream before the
 * client stops waiting, closes it and refetches the portal.
 */
export const CANCEL_SETTLE_TIMEOUT_MS = 15_000;

/** #1244: the cancel's refusal when the turn had already ended. */
const TURN_NOT_RUNNING_CODE = "PORTAL_TURN_NOT_RUNNING";

/**
 * A tool call currently in flight (#279). Opened by a `tool_call` event and
 * closed by the matching `tool_call_end`.
 */
export interface ToolStep {
  toolCallId: string;
  toolName: string;
  /** Epoch ms, captured in the event handler — never during render. */
  startedAt: number;
}

export interface PortalStreamState {
  streamingBlocks: PortalMessageBlock[] | null;
  isStreaming: boolean;
  streamError: string | null;
  localMessages: PortalMessageResponse[];
  /**
   * Tool calls open right now, oldest first — so the **last** element is the
   * one the user is shown. A turn can run several tools concurrently; when the
   * newest closes, the one before it becomes current again rather than the
   * indicator going blank.
   */
  toolSteps: ToolStep[];
  /** #1244: a cancel was requested and the turn hasn't ended yet. */
  isCancelling: boolean;
}

/** #1036: what a finished turn did, passed to `onTurnEnd`. */
export interface PortalStreamTurn {
  /** Every tool whose result arrived during the turn. */
  toolNames: ReadonlySet<string>;
}

export interface PortalStreamActions {
  /** Opens the turn's stream. Resolves false when it couldn't be opened,
   *  having said so through `streamError` (#1421 code review). */
  send: (portalId: string) => Promise<boolean>;
  /**
   * #1244: ask the server to stop the turn, keeping the stream open so the
   * partial answer it saves arrives in order. Resolves once the turn has
   * ended, however it ended. Rejects with the server's error when the cancel
   * couldn't be recorded: the turn runs on, the stream stays open and the
   * caller says so. Without a `requestCancel`, closes locally.
   */
  cancel: () => Promise<void>;
  addLocalMessage: (msg: PortalMessageResponse) => void;
  removeLocalMessage: (id: string) => void;
  clearLocalMessages: () => void;
}

/**
 * Map a `tool_result` SSE payload to the display block to render, or `null`
 * when the result has no display shape. Charts route by the result's `type`
 * (the server tags it): `d3` for a visualize_d3 success, `data-table` for its
 * codegen fallback — so the fallback (which shares the toolName) renders as a
 * table, not an empty d3 widget.
 */
export function streamingBlockFor(
  _toolName: string,
  result: Record<string, unknown> | null
): PortalMessageBlock | null {
  if (result == null || typeof result !== "object") return null;
  const type = result["type"];

  if (type === "d3") return { type: "d3", content: result };
  if (type === "data-table") return { type: "data-table", content: result };
  if (type === "mutation-result")
    return { type: "mutation-result", content: result };
  // #1049: platform_help's verbatim help entries.
  if (type === "help") return { type: "help", content: result };
  // #847: an invitation, without its link.
  if (type === "invitation") return { type: "invitation", content: result };
  return null;
}

// --- Hook ---

/**
 * Manages the SSE stream for a portal session.
 *
 * - Opens a stream to receive assistant responses after a message is sent.
 * - Accumulates streaming blocks (text, d3, data-table, mutation-result).
 * - Finalises the assistant message into `localMessages` on `done`.
 * - Handles `stream_error` and connection loss.
 * - Cleans up EventSource on cancel or unmount.
 *
 * @param onDone - Optional callback invoked after a stream completes.
 *   Receives `clearLocalMessages` so the caller can clear optimistic messages
 *   after refetching server data without a circular dependency.
 * @param onTurnEnd - #1036: invoked once per turn however it ended — done, a
 *   stream error, a lost connection or a cancel — with the tools whose results
 *   arrived. A tool's write commits when its result does, so a turn that
 *   failed later still changed what it changed; the caller refreshes that.
 * @param requestCancel - #1244: asks the server to cancel the portal's
 *   running turn. Rejects when it couldn't: with `PORTAL_TURN_NOT_RUNNING`
 *   when the turn already ended, otherwise because the cancel wasn't
 *   recorded.
 */
export const usePortalStream = (
  onDone?: (clearLocalMessages: () => void) => void,
  onTurnEnd?: (turn: PortalStreamTurn) => void,
  requestCancel?: (portalId: string) => Promise<unknown>
): [PortalStreamState, PortalStreamActions] => {
  const createSSEConnection = sse.create();

  const [localMessages, setLocalMessages] = useState<PortalMessageResponse[]>(
    []
  );
  const [streamingBlocks, setStreamingBlocks] = useState<
    PortalMessageBlock[] | null
  >(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [toolSteps, setToolSteps] = useState<ToolStep[]>([]);
  const [isCancelling, setIsCancelling] = useState(false);

  // Keep a ref to the latest streaming blocks so the done handler can
  // read the current value without stale closure issues.
  const streamingBlocksRef = useRef<PortalMessageBlock[]>([]);
  // #1036: the tools this turn ran, reported once to onTurnEnd. Collected
  // from `tool_call_end`, which the server sends for every tool: `tool_result`
  // only comes for a result with a display shape, so a scalar-result tool
  // (curated_view_attach) never sends one. Found in the #1036 smoke walk.
  const turnToolNamesRef = useRef<Set<string>>(new Set());
  const turnEndedRef = useRef(true);
  const esRef = useRef<EventSource | null>(null);
  const onDoneRef = useRef(onDone);
  const onTurnEndRef = useRef(onTurnEnd);
  const requestCancelRef = useRef(requestCancel);
  // #1244: the running turn's portal, and a pending cancel's settle state.
  const portalIdRef = useRef<string | null>(null);
  const cancellingRef = useRef<Promise<void> | null>(null);
  const settleRef = useRef<(() => void) | null>(null);
  const rejectCancelRef = useRef<((err: unknown) => void) | null>(null);
  const cancelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    requestCancelRef.current = requestCancel;
  }, [requestCancel]);

  useEffect(() => {
    onDoneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    onTurnEndRef.current = onTurnEnd;
  }, [onTurnEnd]);

  /** Report the turn once, whichever of done/error/lost/cancel ends it. */
  const endTurn = useCallback(() => {
    if (turnEndedRef.current) return;
    turnEndedRef.current = true;
    onTurnEndRef.current?.({ toolNames: turnToolNamesRef.current });
  }, []);

  /** #1244: the turn has ended; release anyone waiting on a cancel. */
  const settle = useCallback(() => {
    if (cancelTimerRef.current) {
      clearTimeout(cancelTimerRef.current);
      cancelTimerRef.current = null;
    }
    setIsCancelling(false);
    const resolve = settleRef.current;
    settleRef.current = null;
    rejectCancelRef.current = null;
    resolve?.();
  }, []);

  const closeLocally = useCallback(() => {
    endTurn();
    esRef.current?.close();
    esRef.current = null;
    setIsStreaming(false);
    setStreamingBlocks(null);
    streamingBlocksRef.current = [];
    setToolSteps([]);
    settle();
  }, [endTurn, settle]);

  const addLocalMessage = useCallback((msg: PortalMessageResponse) => {
    setLocalMessages((prev) => [...prev, msg]);
  }, []);

  const removeLocalMessage = useCallback((id: string) => {
    setLocalMessages((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const clearLocalMessages = useCallback(() => {
    setLocalMessages([]);
  }, []);

  /** #1244: stop waiting on the server: close, and let the portal refetch. */
  const giveUpOnCancel = useCallback(() => {
    if (!esRef.current) return settle();
    closeLocally();
    onDoneRef.current?.(clearLocalMessages);
  }, [closeLocally, settle, clearLocalMessages]);

  /** #1244: the cancel wasn't recorded; the turn and its stream go on. */
  const failCancel = useCallback((err: unknown) => {
    const reject = rejectCancelRef.current;
    settleRef.current = null;
    rejectCancelRef.current = null;
    setIsCancelling(false);
    reject?.(err);
  }, []);

  const cancel = useCallback((): Promise<void> => {
    const portalId = portalIdRef.current;
    const request = requestCancelRef.current;
    if (!esRef.current || !portalId || !request) {
      closeLocally();
      return Promise.resolve();
    }
    if (cancellingRef.current) return cancellingRef.current;

    setIsCancelling(true);
    const settled = new Promise<void>((resolve, reject) => {
      settleRef.current = resolve;
      rejectCancelRef.current = reject;
    }).finally(() => {
      cancellingRef.current = null;
    });
    cancellingRef.current = settled;

    request(portalId).then(
      () => {
        // The turn may already have ended while the request was in flight.
        if (!settleRef.current) return;
        cancelTimerRef.current = setTimeout(
          giveUpOnCancel,
          CANCEL_SETTLE_TIMEOUT_MS
        );
      },
      (err: unknown) => {
        // The turn ended on its own while the request was in flight.
        if (!settleRef.current) return;
        // Nothing running (it just finished): stop waiting, and show what
        // the server has.
        if (
          (err as { code?: unknown } | null)?.code === TURN_NOT_RUNNING_CODE
        ) {
          giveUpOnCancel();
          return;
        }
        // The cancel wasn't recorded, so the turn runs on: keep showing it
        // and let the caller report the failure. Closing here blanked the
        // answer, and with Redis down no refetch ever brought it back
        // (#1244 smoke walk).
        failCancel(err);
      }
    );
    return settled;
  }, [closeLocally, giveUpOnCancel, failCancel]);

  const send = useCallback(
    async (portalId: string) => {
      setStreamError(null);

      let es: EventSource;
      try {
        es = await createSSEConnection(
          `/api/sse/portals/${encodeURIComponent(portalId)}/stream`
        );
      } catch {
        // #1421 code review: the message is stored but no answer will come,
        // so say so instead of leaving the feed silent.
        setStreamError("Couldn't start the answer. Please try again.");
        return false;
      }

      streamingBlocksRef.current = [];
      portalIdRef.current = portalId;
      turnToolNamesRef.current = new Set();
      turnEndedRef.current = false;
      setStreamingBlocks([]);
      setIsStreaming(true);
      setToolSteps([]);
      esRef.current = es;

      es.addEventListener("delta", (e: MessageEvent) => {
        const data = JSON.parse(e.data) as DeltaEvent;
        setStreamingBlocks((prev) => {
          const blocks = prev ?? [];
          const last = blocks[blocks.length - 1];
          let next: PortalMessageBlock[];
          if (last?.type === "text") {
            next = [
              ...blocks.slice(0, -1),
              { type: "text", content: String(last.content) + data.content },
            ];
          } else {
            next = [...blocks, { type: "text", content: data.content }];
          }
          streamingBlocksRef.current = next;
          return next;
        });
      });

      // #279 step lifecycle. Filter-then-append keeps the newest step last and
      // makes a repeated id idempotent rather than stacking duplicates.
      es.addEventListener("tool_call", (e: MessageEvent) => {
        const data = JSON.parse(e.data) as ToolCallEvent;
        setToolSteps((prev) => [
          ...prev.filter((s) => s.toolCallId !== data.toolCallId),
          {
            toolCallId: data.toolCallId,
            toolName: data.toolName,
            startedAt: Date.now(),
          },
        ]);
      });

      es.addEventListener("tool_call_end", (e: MessageEvent) => {
        const data = JSON.parse(e.data) as ToolCallEndEvent;
        turnToolNamesRef.current.add(data.toolName);
        setToolSteps((prev) =>
          prev.filter((s) => s.toolCallId !== data.toolCallId)
        );
      });

      es.addEventListener("tool_result", (e: MessageEvent) => {
        const data = JSON.parse(e.data) as ToolResultEvent;
        const result = data.result as Record<string, unknown> | null;
        // A job's completion result arrives with no tool_call_end, so it
        // counts here too.
        turnToolNamesRef.current.add(data.toolName);

        const block = streamingBlockFor(data.toolName, result);

        if (block) {
          setStreamingBlocks((prev) => {
            const next = [...(prev ?? []), block];
            streamingBlocksRef.current = next;
            return next;
          });
        }
      });

      es.addEventListener("done", (_e: MessageEvent) => {
        const doneData = JSON.parse(_e.data) as DoneEvent;
        es.close();
        esRef.current = null;

        // Finalise assistant message into local state.
        const finalBlocks = streamingBlocksRef.current;
        if (finalBlocks.length > 0) {
          const assistantMsg: PortalMessageResponse = {
            id: doneData.messageId,
            portalId,
            organizationId: "",
            role: "assistant",
            blocks: finalBlocks,
            created: Date.now(),
            // #1180: the label shows on the live turn without a reload; an
            // older API sends no model.
            model: doneData.model ?? null,
          };
          setLocalMessages((prev) => [...prev, assistantMsg]);
        }

        streamingBlocksRef.current = [];
        setStreamingBlocks(null);
        setIsStreaming(false);
        setToolSteps([]);

        endTurn();
        settle();
        onDoneRef.current?.(clearLocalMessages);
      });

      // #1244: the server stopped the turn and saved what completed. Show
      // it with the notice, as the stored row will read after the refetch.
      es.addEventListener("turn_cancelled", (e: MessageEvent) => {
        const data = JSON.parse(e.data) as TurnCancelledEvent;
        es.close();
        esRef.current = null;

        const notice: TurnCancelledBlockContent = {
          cancelledAt: Date.now(),
          cancelledBy: "",
        };
        const assistantMsg: PortalMessageResponse = {
          id: data.messageId,
          portalId,
          organizationId: "",
          role: "assistant",
          blocks: [
            ...streamingBlocksRef.current,
            { type: TURN_CANCELLED_BLOCK_TYPE, content: notice },
          ],
          created: Date.now(),
          // #1180: labelled live as it will be once reloaded; an older API
          // sends no model.
          model: data.model ?? null,
        };
        setLocalMessages((prev) => [...prev, assistantMsg]);

        streamingBlocksRef.current = [];
        setStreamingBlocks(null);
        setIsStreaming(false);
        setToolSteps([]);

        endTurn();
        settle();
        onDoneRef.current?.(clearLocalMessages);
      });

      es.addEventListener("stream_error", (e: MessageEvent) => {
        const data = JSON.parse(e.data) as StreamErrorEvent;
        endTurn();
        es.close();
        esRef.current = null;
        setIsStreaming(false);
        setStreamingBlocks(null);
        streamingBlocksRef.current = [];
        setToolSteps([]);
        settle();
        setStreamError(data.message);
      });

      es.onerror = () => {
        endTurn();
        es.close();
        esRef.current = null;
        setIsStreaming(false);
        setStreamingBlocks(null);
        streamingBlocksRef.current = [];
        setToolSteps([]);
        settle();
        setStreamError("Connection to the server was lost. Please try again.");
      };
      return true;
    },
    [createSSEConnection, clearLocalMessages, endTurn, settle]
  );

  // Cleanup EventSource on unmount.
  useEffect(() => {
    return () => {
      esRef.current?.close();
      if (cancelTimerRef.current) clearTimeout(cancelTimerRef.current);
    };
  }, []);

  return [
    {
      streamingBlocks,
      isStreaming,
      streamError,
      localMessages,
      toolSteps,
      isCancelling,
    },
    { send, cancel, addLocalMessage, removeLocalMessage, clearLocalMessages },
  ];
};
