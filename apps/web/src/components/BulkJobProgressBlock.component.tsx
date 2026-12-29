import React, { useEffect, useReducer, useRef } from "react";
import {
  Box,
  LinearProgress,
  List,
  ListItem,
  Typography,
  Button,
  Stack,
  Chip,
} from "@mui/material";
import CancelIcon from "@mui/icons-material/CancelOutlined";

import type { BulkTransformTargetWrites } from "@portalai/core/models";

import { sdk } from "../api/sdk";
import { sse } from "../api/sse.api";

// ── Types ──────────────────────────────────────────────────────────────

export interface BulkJobProgressContent {
  jobId: string;
  expectedRecords: number;
  /** Reserved for the live-chart variant (Phase 2 follow-up). */
  viewKind?: "histogram" | "bar" | "paginated-table";
  /** Column name to chart against; reserved for the live-chart variant. */
  columnRef?: string;
  /** #1417: the job computes over every source record before it writes,
   *  so it opens in the computing phase. */
  wholeSource?: boolean;
}

/** #1417: a whole-source transform's phase; null for a paged job. */
export type BulkJobPhase = "computing" | "writing" | null;

/** #1459: `queued` while the job waits for its organization's running bulk
 *  job, until a worker starts it. */
type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

interface State {
  status: JobStatus;
  recordsProcessed: number;
  totalRecords: number;
  failureCount: number;
  /** Records the tool dispatch succeeded for but the upsert dropped
   *  because the return-value keys didn't exist on the target's
   *  wide table (#98). Surfaced inline so silent column-name drift
   *  is visible to the user. */
  droppedCount: number;
  droppedKeys: string[];
  batchDurationMsAvg: number | null;
  batchCount: number;
  /** #1417: while `computing`, nothing is written yet and there is no
   *  count to show; the bar is indeterminate. */
  phase: BulkJobPhase;
  /** #1422: per target, how many records the job filled and added, from
   *  its terminal result. */
  writesByTarget: BulkTransformTargetWrites[];
}

/** #1422 / #1441: one target's counts. A target filled by a column never
 *  adds a record, so it reads its keys that matched none instead. */
function targetWritesLine(w: BulkTransformTargetWrites): string {
  const filled = `${w.targetLabel}: ${w.recordsFilled.toLocaleString()} filled`;
  if (w.matchedBy !== "column") {
    return `${filled}, ${w.recordsAdded.toLocaleString()} added`;
  }
  const unmatched = w.keysUnmatched ?? 0;
  return unmatched > 0
    ? `${filled}, ${unmatched.toLocaleString()} ${unmatched === 1 ? "key" : "keys"} matched no record`
    : filled;
}

type Action =
  | {
      kind: "batch";
      recordsProcessed: number;
      totalRecords: number;
      batchDurationMs: number;
      failureCount?: number;
    }
  | {
      kind: "terminal";
      status: "completed" | "failed" | "cancelled";
      /** Carried in the snapshot's `result` envelope when the widget
       *  mounts after the job already finished. Backfills the counts
       *  the live `job:batch` stream would have delivered. */
      recordsProcessed?: number;
      recordsFailed?: number;
      totalRecords?: number;
      droppedRecords?: number;
      droppedKeys?: string[];
      writesByTarget?: BulkTransformTargetWrites[];
    }
  | { kind: "cancel-requested" }
  /** #1459: the job waits for its organization's running bulk job, then
   *  starts, from the snapshot or an `update`. */
  | { kind: "queued" }
  | { kind: "started" }
  /** #1417: the job's reported phase, from an `update` event or the
   *  snapshot's `progressDetail`. */
  | { kind: "phase"; phase: "computing" | "writing"; totalRecords?: number }
  /** #1444: the count stored on the job, from the snapshot or an `update`.
   *  Batches written before the block subscribed reach it only this way. */
  | { kind: "progress"; recordsProcessed: number; totalRecords?: number };

export type BulkJobProgressAction = Action;

export function bulkJobProgressReducer(state: State, action: Action): State {
  switch (action.kind) {
    case "phase":
      // A batch already written means the job is past computing, so a late
      // `computing` (a held update flushed after a batch) can't move it back.
      if (action.phase === "computing" && state.batchCount > 0) return state;
      return {
        ...state,
        phase: action.phase,
        totalRecords: action.totalRecords ?? state.totalRecords,
      };
    case "progress":
      // A stored count can trail the batch events (it's read on connect),
      // so it never lowers what the block shows.
      return {
        ...state,
        recordsProcessed: Math.max(
          state.recordsProcessed,
          action.recordsProcessed
        ),
        totalRecords: action.totalRecords ?? state.totalRecords,
      };
    case "queued":
      // Only a job that hasn't written can be waiting: a late event never
      // moves a running job back.
      return state.status === "running" && state.batchCount === 0
        ? { ...state, status: "queued" }
        : state;
    case "started":
      return state.status === "queued"
        ? { ...state, status: "running" }
        : state;
    case "batch":
      return {
        ...state,
        status: state.status === "queued" ? "running" : state.status,
        phase: state.phase === null ? null : "writing",
        // Live and in order, so it's taken as given: a retried attempt
        // starts its batches over (#1444 review).
        recordsProcessed: action.recordsProcessed,
        totalRecords: action.totalRecords,
        failureCount: action.failureCount ?? state.failureCount,
        batchDurationMsAvg:
          state.batchCount === 0
            ? action.batchDurationMs
            : (state.batchDurationMsAvg! * state.batchCount +
                action.batchDurationMs) /
              (state.batchCount + 1),
        batchCount: state.batchCount + 1,
      };
    case "terminal":
      return {
        ...state,
        status: action.status,
        // Only overwrite counters when the terminal payload carries
        // them — `job:*` terminal events from the live stream don't,
        // but the recovery `snapshot` does (via the job's `result`).
        recordsProcessed: action.recordsProcessed ?? state.recordsProcessed,
        totalRecords: action.totalRecords ?? state.totalRecords,
        failureCount: action.recordsFailed ?? state.failureCount,
        droppedCount: action.droppedRecords ?? state.droppedCount,
        droppedKeys: action.droppedKeys ?? state.droppedKeys,
        writesByTarget: action.writesByTarget ?? state.writesByTarget,
      };
    case "cancel-requested":
      // Optimistic: show "Cancelling…" until the terminal event lands.
      return state;
  }
}

/** A job event's payload: the recovery `snapshot`, or an `update`. */
export interface BulkJobEventPayload {
  status: string;
  /** #1459: why a `pending` job hasn't started. */
  waitingReason?: string | null;
  /** The progress stored on the job (#1417 phase, #1444 count). */
  progressDetail?: {
    processed?: number;
    total?: number | null;
    phase?: string;
  } | null;
  /** #1422: a cancelled transform's result is still to come. */
  resultPending?: boolean;
  result?: {
    recordsProcessed?: number;
    recordsFailed?: number;
    droppedRecords?: number;
    droppedKeys?: string[];
    writesByTarget?: BulkTransformTargetWrites[];
  } | null;
}

/**
 * Whether a job event ends the block's stream: a terminal one, unless it's a
 * cancel whose result is still to come (#1422). A cancel marks the job
 * cancelled at once; the job's counts follow when it stops.
 */
export function jobEventEndsStream(payload: BulkJobEventPayload): boolean {
  return terminalActionFromJobEvent(payload) !== null && !payload.resultPending;
}

/**
 * #1459: whether a job event says the job is waiting for its organization's
 * running bulk job (`queued`) or has started (`started`); null otherwise.
 */
export function waitActionFromJobEvent(
  payload: BulkJobEventPayload
): BulkJobProgressAction | null {
  if (payload.status === "pending" && payload.waitingReason) {
    return { kind: "queued" };
  }
  return payload.status === "active" ? { kind: "started" } : null;
}

/**
 * The terminal action a job event carries, or null while the job runs. The
 * snapshot of a finished job and the live terminal `update` (#1422) both
 * carry the job's result, so the counts land without a reload.
 */
/**
 * The count stored on the job, from a snapshot or an `update` event (#1444),
 * or null when the event carries none.
 */
export function progressActionFromJobEvent(
  payload: BulkJobEventPayload
): BulkJobProgressAction | null {
  const processed = payload.progressDetail?.processed;
  if (typeof processed !== "number") return null;
  const total = payload.progressDetail?.total;
  return {
    kind: "progress",
    recordsProcessed: processed,
    ...(typeof total === "number" ? { totalRecords: total } : {}),
  };
}

export function terminalActionFromJobEvent(
  payload: BulkJobEventPayload
): Action | null {
  if (
    payload.status !== "completed" &&
    payload.status !== "failed" &&
    payload.status !== "cancelled"
  ) {
    return null;
  }
  return {
    kind: "terminal",
    status: payload.status,
    recordsProcessed: payload.result?.recordsProcessed,
    recordsFailed: payload.result?.recordsFailed,
    droppedRecords: payload.result?.droppedRecords,
    droppedKeys: payload.result?.droppedKeys,
    writesByTarget: payload.result?.writesByTarget,
  };
}

// ── UI (pure) ──────────────────────────────────────────────────────────

export interface BulkJobProgressBlockUIProps {
  state: State;
  cancelling: boolean;
  onCancel: () => void;
}

export const BulkJobProgressBlockUI: React.FC<BulkJobProgressBlockUIProps> = ({
  state,
  cancelling,
  onCancel,
}) => {
  const pct =
    state.totalRecords > 0
      ? Math.min(
          100,
          Math.round((state.recordsProcessed / state.totalRecords) * 100)
        )
      : 0;

  const etaSeconds =
    state.batchDurationMsAvg != null && state.totalRecords > 0
      ? Math.max(
          0,
          Math.round(
            ((state.totalRecords - state.recordsProcessed) *
              state.batchDurationMsAvg) /
              1000 /
              Math.max(1, state.batchCount === 0 ? 1 : 1)
          )
        )
      : null;

  const computing = state.status === "running" && state.phase === "computing";

  const queued = state.status === "queued";
  // Cancel stays while the job waits or runs.
  const live = queued || state.status === "running";

  const statusChip = (() => {
    if (queued) return <Chip size="small" label="Queued" />;
    if (state.status === "running")
      return <Chip size="small" label="Running" color="info" />;
    if (state.status === "completed")
      return <Chip size="small" label="Completed" color="success" />;
    if (state.status === "cancelled")
      return <Chip size="small" label="Cancelled" color="warning" />;
    return <Chip size="small" label="Failed" color="error" />;
  })();

  return (
    <Box
      data-testid="bulk-job-progress-block"
      sx={{
        p: 2,
        border: "1px solid",
        borderColor: "divider",
        borderRadius: 1,
        maxWidth: 540,
      }}
    >
      <Stack direction="row" justifyContent="space-between" alignItems="center">
        <Typography variant="subtitle2">Bulk transform</Typography>
        {statusChip}
      </Stack>

      {queued && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>
          {"Starts when your organization's running bulk job finishes."}
        </Typography>
      )}

      {computing ? (
        <LinearProgress
          variant="indeterminate"
          sx={{ mt: 1.5, mb: 1 }}
          aria-label="Bulk transform progress"
        />
      ) : (
        <LinearProgress
          variant="determinate"
          value={pct}
          sx={{ mt: 1.5, mb: 1 }}
          aria-label="Bulk transform progress"
        />
      )}

      <Stack direction="row" spacing={2} alignItems="baseline">
        <Typography variant="body2">
          {computing
            ? `Computing over ${state.totalRecords.toLocaleString()} source records`
            : `${state.recordsProcessed.toLocaleString()} / ${state.totalRecords.toLocaleString()} records`}
        </Typography>
        {state.failureCount > 0 && (
          <Typography variant="caption" color="error">
            {state.failureCount.toLocaleString()} failed
          </Typography>
        )}
        {state.droppedCount > 0 && (
          <Typography variant="caption" color="warning.main">
            {state.droppedCount.toLocaleString()} dropped
          </Typography>
        )}
        {state.status === "running" && !computing && etaSeconds != null && (
          <Typography variant="caption" color="text.secondary">
            ETA ~{etaSeconds}s
          </Typography>
        )}
      </Stack>

      {state.droppedCount > 0 && (
        <Box
          sx={{
            mt: 1.5,
            p: 1.25,
            border: "1px solid",
            borderColor: "warning.light",
            borderRadius: 1,
            bgcolor: "warning.light",
            color: "warning.contrastText",
          }}
          role="alert"
          aria-label="Dropped records detail"
        >
          <Typography variant="caption" component="div">
            <strong>{state.droppedCount.toLocaleString()} records</strong> were
            dropped because the tool returned keys that aren&rsquo;t
            wide-columns on the target.
          </Typography>
          {state.droppedKeys.length > 0 && (
            <Typography
              variant="caption"
              component="div"
              sx={{ mt: 0.5, fontFamily: "monospace" }}
            >
              Dropped keys: {state.droppedKeys.join(", ")}
            </Typography>
          )}
        </Box>
      )}

      {/* #1422: a cancelled or failed job keeps the batches it wrote. */}
      {!live &&
        state.writesByTarget.some(
          (w) => w.matchedBy === "key" || w.matchedBy === "column"
        ) && (
          <List dense disablePadding aria-label="Records written per entity">
            {state.writesByTarget.map((w) => (
              <ListItem key={w.targetConnectorEntityId} disablePadding>
                {/* A name can be 120 characters with no spaces. */}
                <Typography variant="caption" data-long-text>
                  {targetWritesLine(w)}
                </Typography>
              </ListItem>
            ))}
          </List>
        )}

      {live && (
        <Box sx={{ mt: 1.5 }}>
          <Button
            size="small"
            color="warning"
            startIcon={<CancelIcon />}
            onClick={onCancel}
            disabled={cancelling}
            aria-label="Cancel bulk job"
          >
            {cancelling ? "Cancelling…" : "Cancel"}
          </Button>
        </Box>
      )}
    </Box>
  );
};

// ── Container ──────────────────────────────────────────────────────────

export interface BulkJobProgressBlockProps {
  content: BulkJobProgressContent;
}

const INITIAL: State = {
  status: "running",
  recordsProcessed: 0,
  totalRecords: 0,
  failureCount: 0,
  droppedCount: 0,
  droppedKeys: [],
  batchDurationMsAvg: null,
  batchCount: 0,
  phase: null,
  writesByTarget: [],
};

export const BulkJobProgressBlock: React.FC<BulkJobProgressBlockProps> = ({
  content,
}) => {
  const [state, dispatch] = useReducer(bulkJobProgressReducer, {
    ...INITIAL,
    totalRecords: content.expectedRecords,
    phase: content.wholeSource ? "computing" : null,
  });
  const cancelMutation = sdk.jobs.cancel(content.jobId);
  const connect = sse.create();
  const esRef = useRef<EventSource | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const es = await connect(`/api/sse/jobs/${content.jobId}/events`);
      if (cancelled) {
        es.close();
        return;
      }
      esRef.current = es;

      es.addEventListener("job:batch", (event) => {
        try {
          const payload = JSON.parse((event as MessageEvent).data);
          dispatch({
            kind: "batch",
            recordsProcessed: payload.recordsProcessed ?? 0,
            totalRecords: payload.totalRecords ?? 0,
            batchDurationMs: payload.batchDurationMs ?? 0,
            failureCount: payload.failureCount,
          });
        } catch {
          // ignore malformed events
        }
      });

      // #1417: a whole-source transform reports its phase on the job's
      // `update` events: computing first, then writing.
      es.addEventListener("update", (event) => {
        try {
          const payload = JSON.parse(
            (event as MessageEvent).data
          ) as BulkJobEventPayload;
          const phase = payload.progressDetail?.phase;
          if (phase === "computing" || phase === "writing") {
            dispatch({
              kind: "phase",
              phase,
              totalRecords: payload.progressDetail?.total ?? undefined,
            });
          }
          // #1422: the live terminal update carries the job's result.
          const wait = waitActionFromJobEvent(payload);
          if (wait) dispatch(wait);
          const progress = progressActionFromJobEvent(payload);
          if (progress) dispatch(progress);
          const terminal = terminalActionFromJobEvent(payload);
          if (terminal) dispatch(terminal);
          if (jobEventEndsStream(payload)) es.close();
        } catch {
          // ignore malformed events
        }
      });

      const handleTerminal =
        (status: "completed" | "failed" | "cancelled") => () => {
          dispatch({ kind: "terminal", status });
          es.close();
        };
      es.addEventListener("job:completed", handleTerminal("completed"));
      es.addEventListener("job:failed", handleTerminal("failed"));
      es.addEventListener("job:cancelled", handleTerminal("cancelled"));

      // Recovery snapshot — server sends this on connect and, for
      // jobs that already reached terminal, immediately closes. Without
      // this listener the close would trip EventSource auto-reconnect
      // (server sets retry: 0) → infinite reconnect loop on every
      // portal reopen with a failed/completed job in history.
      //
      // For terminal snapshots we backfill the record counters from
      // `result` (BulkTransformResultSchema: recordsProcessed,
      // recordsFailed) so the post-reload widget doesn't render as
      // "Completed — 0 / N records".
      es.addEventListener("snapshot", (event) => {
        try {
          const payload = JSON.parse(
            (event as MessageEvent).data
          ) as BulkJobEventPayload;
          const phase = payload.progressDetail?.phase;
          if (phase === "computing" || phase === "writing") {
            dispatch({
              kind: "phase",
              phase,
              totalRecords: payload.progressDetail?.total ?? undefined,
            });
          }
          const wait = waitActionFromJobEvent(payload);
          if (wait) dispatch(wait);
          const progress = progressActionFromJobEvent(payload);
          if (progress) dispatch(progress);
          const terminal = terminalActionFromJobEvent(payload);
          if (terminal) dispatch(terminal);
          if (jobEventEndsStream(payload)) es.close();
        } catch {
          // ignore malformed snapshots
        }
      });
    })();

    return () => {
      cancelled = true;
      esRef.current?.close();
      esRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [content.jobId]);

  const handleCancel = React.useCallback(() => {
    if (cancelMutation.isPending) return;
    dispatch({ kind: "cancel-requested" });
    // Fire-and-forget: the worker-side cancel propagation will
    // surface the terminal event regardless of whether the request
    // succeeded — a failed POST here doesn't block the SSE path.
    cancelMutation.mutate(undefined);
  }, [cancelMutation]);

  return (
    <BulkJobProgressBlockUI
      state={state}
      cancelling={cancelMutation.isPending}
      onCancel={handleCancel}
    />
  );
};
