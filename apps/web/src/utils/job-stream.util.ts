import { useEffect, useRef, useState } from "react";

import { JobModel } from "@portalai/core/models";
import type { JobProgressDetail, JobStatus } from "@portalai/core/models";
import type {
  JobSnapshotEvent,
  JobUpdateEvent,
} from "@portalai/core/contracts";

import { sse } from "../api/sse.api";

// --- Types ---

type ConnectionStatus =
  | "idle"
  | "connecting"
  | "connected"
  | "error"
  | "closed";

export interface JobStreamState {
  jobId: string | null;
  status: JobStatus | null;
  progress: number;
  /** Structured progress (#458) — null until the job reports one. */
  progressDetail: JobProgressDetail | null;
  error: string | null;
  result: Record<string, unknown> | null;
  startedAt: number | null;
  completedAt: number | null;
  /** #1459: why a `pending` job hasn't started; null once it runs. */
  waitingReason: string | null;
  /** #1459: the job's attempt count, 1-based; null until the stream names
   *  one (an older server's snapshot omits it). */
  attempts: number | null;
  connectionStatus: ConnectionStatus;
}

const INITIAL_STATE: JobStreamState = {
  jobId: null,
  status: null,
  progress: 0,
  progressDetail: null,
  error: null,
  result: null,
  startedAt: null,
  completedAt: null,
  waitingReason: null,
  attempts: null,
  connectionStatus: "idle",
};

const RECONNECT_DELAY_MS = 3000;

// --- Hook ---

/**
 * Subscribes to real-time SSE updates for a given job.
 *
 * - On connect, receives a `snapshot` event with the current job state.
 * - Receives `update` events as the job progresses.
 * - Auto-closes when the job reaches a terminal state.
 * - Auto-reconnects on network errors.
 * - Cleans up EventSource on unmount or when `jobId` changes.
 *
 * Pass `null` or `undefined` as `jobId` to disable the stream.
 */
export const useJobStream = (
  jobId: string | null | undefined
): JobStreamState => {
  const createSSEConnection = sse.create();
  const [state, setState] = useState<JobStreamState>(INITIAL_STATE);

  // Refs for stable access inside async/event callbacks
  const eventSourceRef = useRef<EventSource | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectRef = useRef(createSSEConnection);
  // Synchronous "we've already seen a terminal event" flag. The
  // snapshot / update handlers flip this before the server-side close
  // triggers `onerror`; without it, React's setState lag lets a
  // reconnect race through before the state reflects the terminal
  // status — producing an endless snapshot/close/reconnect loop.
  const terminatedRef = useRef(false);

  useEffect(() => {
    connectRef.current = createSSEConnection;
  }, [createSSEConnection]);

  useEffect(() => {
    if (!jobId) return;

    let cancelled = false;

    const closeEventSource = () => {
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }
    };

    const clearReconnect = () => {
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };

    // Reset for a fresh subscription. `jobId` change → useEffect
    // re-runs and we're starting from scratch against a new job.
    terminatedRef.current = false;

    const openStream = async () => {
      closeEventSource();
      clearReconnect();

      if (cancelled) return;
      // Bail out if a terminal event already arrived — guards against
      // a scheduled reconnect that races a terminal status the hook
      // already saw on a prior connection.
      if (terminatedRef.current) return;

      let es: EventSource;
      try {
        es = await connectRef.current(
          `/api/sse/jobs/${encodeURIComponent(jobId)}/events`
        );
      } catch {
        if (!cancelled) {
          setState((prev) => ({ ...prev, connectionStatus: "error" }));
        }
        return;
      }

      if (cancelled) {
        // The hook unmounted while the connect (a token fetch) was in
        // flight — the EventSource was created for a consumer that no
        // longer exists. Close it, or its native auto-reconnect (the
        // server sets retry: 0) hammers the API forever from a zombie
        // detached from every view (#391 smoke finding).
        es.close();
        return;
      }

      eventSourceRef.current = es;

      es.addEventListener("snapshot", (e: MessageEvent) => {
        if (cancelled) return;
        const data: JobSnapshotEvent = JSON.parse(e.data);
        setState({
          jobId: data.jobId,
          status: data.status,
          progress: data.progress,
          progressDetail: data.progressDetail ?? null,
          error: data.error,
          result: data.result,
          startedAt: data.startedAt,
          completedAt: data.completedAt,
          waitingReason: data.waitingReason ?? null,
          attempts: data.attempts ?? null,
          connectionStatus: "connected",
        });

        if (JobModel.isTerminalStatus(data.status)) {
          terminatedRef.current = true;
          es.close();
          eventSourceRef.current = null;
          setState((prev) => ({ ...prev, connectionStatus: "closed" }));
        }
      });

      es.addEventListener("update", (e: MessageEvent) => {
        if (cancelled) return;
        const data: JobUpdateEvent = JSON.parse(e.data);
        setState((prev) => {
          // Don't let a stale "active" progress event regress from a later status
          const status =
            prev.status === "awaiting_confirmation" && data.status === "active"
              ? prev.status
              : data.status;
          // Same monotonic clamp as `progress` (#458): SSE events can arrive
          // out of order after a reconnect, and a stale lower count would
          // walk the meter backwards.
          const progressDetail =
            data.progressDetail != null &&
            data.progressDetail.processed >=
              (prev.progressDetail?.processed ?? -1)
              ? data.progressDetail
              : prev.progressDetail;
          return {
            ...prev,
            status,
            progress:
              data.progress > prev.progress ? data.progress : prev.progress,
            progressDetail,
            error: data.error ?? prev.error,
            result: data.result ?? prev.result,
            // An update names the reason when a job is held back; a later
            // pending one keeps it, and any other status clears it.
            waitingReason:
              data.waitingReason !== undefined
                ? data.waitingReason
                : status === "pending"
                  ? prev.waitingReason
                  : null,
            // Only an update that starts an attempt names its count.
            attempts: data.attempts ?? prev.attempts,
            connectionStatus: "connected",
          };
        });

        if (JobModel.isTerminalStatus(data.status)) {
          terminatedRef.current = true;
          es.close();
          eventSourceRef.current = null;
          setState((prev) => ({ ...prev, connectionStatus: "closed" }));
        }
      });

      // Listen for custom job:recommendations event — merges recommendations
      // into the result so the upload workflow can access them immediately.
      es.addEventListener("job:recommendations", (e: MessageEvent) => {
        if (cancelled) return;
        const data = JSON.parse(e.data);
        if (data.recommendations) {
          setState((prev) => ({
            ...prev,
            result: {
              ...(prev.result ?? {}),
              recommendations: data.recommendations,
            },
            connectionStatus: "connected",
          }));
        }
      });

      es.onerror = () => {
        es.close();
        eventSourceRef.current = null;
        if (cancelled) return;

        // Sync ref check beats the setState-lag race. If a terminal
        // snapshot/update already arrived (server closes the stream
        // immediately after sending the terminal event), we must not
        // reconnect — the close itself triggers onerror, and prev.state
        // may not yet reflect "failed" at this point.
        if (terminatedRef.current) {
          setState((prev) => ({ ...prev, connectionStatus: "closed" }));
          return;
        }

        setState((prev) => {
          if (prev.status && JobModel.isTerminalStatus(prev.status)) {
            return { ...prev, connectionStatus: "closed" };
          }
          reconnectTimerRef.current = setTimeout(() => {
            openStream();
          }, RECONNECT_DELAY_MS);
          return { ...prev, connectionStatus: "error" };
        });
      };
    };

    openStream();

    return () => {
      cancelled = true;
      clearReconnect();
      closeEventSource();
    };
  }, [jobId]);

  if (!jobId) return INITIAL_STATE;

  // Derive "connecting" status: jobId is set but no snapshot received yet
  if (state.connectionStatus === "idle") {
    return { ...state, connectionStatus: "connecting" };
  }

  return state;
};

// ---------------------------------------------------------------------------
// Imperative variant
// ---------------------------------------------------------------------------

export interface JobCompletionResult {
  result: Record<string, unknown> | null;
}

/** The job itself ended `failed` or `cancelled` (#887), as opposed to the
 *  stream dropping or the wait being aborted, where its outcome is unknown.
 *  The message is the job's `error`. */
export class JobFailedError extends Error {
  constructor(
    message: string,
    readonly status: "failed" | "cancelled",
    /** #1458: the structured details of the error, e.g. the refused files. */
    readonly details: Record<string, unknown> | null = null
  ) {
    super(message);
    this.name = "JobFailedError";
  }
}

/**
 * Imperative wait-for-job — opens an SSE stream and resolves on the
 * job's terminal status. Used inside async callbacks (e.g. the
 * file-upload workflow's `parseFile`) where a hook is not available.
 * Caller passes the auth-aware `connect` factory from `sse.create()`.
 *
 * Resolves with the job's `result` payload on `completed`, rejects
 * with a `JobFailedError` carrying the `error` string on `failed` / `cancelled`. Honors `signal`
 * for cancellation; on abort the EventSource is closed and the
 * promise rejects with an AbortError.
 *
 * `onProgress` (optional) fires for every active/pending intermediate
 * event with the job's current `progress` percent — used by the
 * file-upload workflow to surface the parse job's mid-flight progress
 * after the S3 PUT has already reached 100%.
 */
export async function awaitJobCompletion(
  connect: (path: string) => Promise<EventSource>,
  jobId: string,
  options: { signal?: AbortSignal; onProgress?: (percent: number) => void } = {}
): Promise<JobCompletionResult> {
  const { signal, onProgress } = options;
  if (signal?.aborted) {
    throw new DOMException("Job wait aborted", "AbortError");
  }

  const es = await connect(`/api/sse/jobs/${encodeURIComponent(jobId)}/events`);

  // The abort may have landed WHILE connect was awaiting the token — after
  // the entry check above, but before the listener below could exist. An
  // already-aborted signal never fires its event, so without this re-check
  // the promise would never settle and the EventSource would leak, natively
  // auto-reconnecting (retry: 0) forever (#391 smoke finding).
  if (signal?.aborted) {
    es.close();
    throw new DOMException("Job wait aborted", "AbortError");
  }

  return new Promise<JobCompletionResult>((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      if (settled) return;
      settled = true;
      es.close();
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const onAbort = () => {
      cleanup();
      reject(new DOMException("Job wait aborted", "AbortError"));
    };

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const handleEvent = (e: MessageEvent) => {
      let data: {
        status?: string;
        progress?: number;
        result?: Record<string, unknown> | null;
        error?: string | null;
        errorDetails?: Record<string, unknown> | null;
      };
      try {
        data = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!data.status) return;

      if (data.status === "completed") {
        cleanup();
        resolve({ result: data.result ?? null });
      } else if (data.status === "failed" || data.status === "cancelled") {
        cleanup();
        reject(
          new JobFailedError(
            data.error ??
              (data.status === "cancelled" ? "Job cancelled" : "Job failed"),
            data.status,
            data.errorDetails ?? null
          )
        );
      } else if (onProgress && typeof data.progress === "number") {
        // Intermediate active/pending/awaiting_confirmation events
        // carry the job's current `progress`. Forward to the caller
        // so they can drive a mid-flight UI bar (parse step, commit
        // step, etc.). Promise stays unresolved until the terminal
        // event arrives.
        onProgress(data.progress);
      }
    };

    es.addEventListener("snapshot", handleEvent);
    es.addEventListener("update", handleEvent);
    es.onerror = () => {
      // EventSource auto-reconnects on transient errors; only reject if the
      // promise hasn't already settled. The caller's onProgress hook can
      // surface the connection state if needed.
      if (settled) return;
      cleanup();
      reject(new Error("SSE connection error while waiting for job"));
    };
  });
}
