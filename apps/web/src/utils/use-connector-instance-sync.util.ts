import { useCallback, useEffect, useRef, useState } from "react";

import type { ReplayWarning } from "@portalai/core/contracts";
import { ConnectorSyncResultSchema } from "@portalai/core/models";
import type {
  JobProgressDetail,
  JobStatus,
  RepeatedSourceIds,
  SyncTruncation,
} from "@portalai/core/models";
import { useQueryClient } from "@tanstack/react-query";

import { sdk, queryKeys } from "../api/sdk";
import type { ApiError } from "./api.util";

export interface SyncRecordCounts {
  created: number;
  updated: number;
  unchanged: number;
  deleted: number;
  /** #1308: rows whose ID repeated within the sync. The parser fills it (0
   *  for results stored before it); optional for hand-built fixtures. */
  repeated?: number;
}

export interface ConnectorInstanceSyncState {
  /** HTTP POST in flight (mutation hasn't returned yet). */
  isStarting: boolean;
  /** Live job status from the SSE stream, or `null` when no job is tracked. */
  jobStatus: JobStatus | null;
  /** Live progress percent (0–100) from the SSE stream. */
  progress: number;
  /** Structured progress from the SSE stream (#458), else null. */
  progressDetail: JobProgressDetail | null;
  /** Tally rendered when a job completes successfully (else null). */
  recordCounts: SyncRecordCounts | null;
  /** #1009: regions the completed sync read past their sheet or skipped (a
   *  missing sheet), or null when none. */
  replayWarnings: ReplayWarning[] | null;
  /** #1009: warnings past the result's cap (0 when none). */
  replayWarningsOmitted: number;
  /** #1164: API endpoints the completed sync stopped at a limit, or null. */
  truncations: SyncTruncation[] | null;
  /** #1308: API endpoints whose ID field repeated in the completed sync. */
  repeatedSourceIds: RepeatedSourceIds[] | null;
  /** #1470: the completed sync couldn't remove every record the source no
   *  longer has; the next sync removes the rest. */
  removalsPending: boolean;
  /** Error message rendered on POST failure or stream failure (else null). */
  errorMessage: string | null;
  /** Click handler — fires the sync mutation. */
  onSync: () => void;
  /** Dismisses the success / failure feedback panel. */
  onDismissResult: () => void;
}

function extractRecordCounts(
  result: Record<string, unknown> | null
): SyncRecordCounts | null {
  if (!result) return null;
  const rc = (result as { recordCounts?: unknown }).recordCounts;
  if (!rc || typeof rc !== "object") return null;
  const { created, updated, unchanged, deleted, repeated } = rc as Record<
    string,
    unknown
  >;
  if (
    typeof created === "number" &&
    typeof updated === "number" &&
    typeof unchanged === "number" &&
    typeof deleted === "number"
  ) {
    return {
      created,
      updated,
      unchanged,
      deleted,
      repeated: typeof repeated === "number" ? repeated : 0,
    };
  }
  return null;
}

/**
 * #1009: the completed sync's replay warnings. Parsed rather than trusted, so
 * a malformed payload falls back to today's success instead of breaking it.
 */
function extractReplayWarnings(result: Record<string, unknown> | null): {
  replayWarnings: ReplayWarning[] | null;
  replayWarningsOmitted: number;
} {
  const none = { replayWarnings: null, replayWarningsOmitted: 0 };
  if (!result) return none;
  const warnings = ConnectorSyncResultSchema.shape.replayWarnings.safeParse(
    result.replayWarnings
  );
  if (!warnings.success || !warnings.data || warnings.data.length === 0) {
    return none;
  }
  const omitted =
    ConnectorSyncResultSchema.shape.replayWarningsOmitted.safeParse(
      result.replayWarningsOmitted
    );
  return {
    replayWarnings: warnings.data,
    replayWarningsOmitted: omitted.success ? (omitted.data ?? 0) : 0,
  };
}

/**
 * #1164: the completed sync's truncations (endpoints stopped at a page or
 * record limit). Parsed rather than trusted, like the replay warnings.
 */
function extractTruncations(
  result: Record<string, unknown> | null
): SyncTruncation[] | null {
  if (!result) return null;
  const parsed = ConnectorSyncResultSchema.shape.truncated.safeParse(
    result.truncated
  );
  return parsed.success && parsed.data && parsed.data.length > 0
    ? parsed.data
    : null;
}

/**
 * #1308: endpoints whose ID field repeated within the completed sync. Parsed
 * rather than trusted, like the truncations.
 */
function extractRepeatedSourceIds(
  result: Record<string, unknown> | null
): RepeatedSourceIds[] | null {
  if (!result) return null;
  const parsed = ConnectorSyncResultSchema.shape.repeatedSourceIds.safeParse(
    result.repeatedSourceIds
  );
  return parsed.success && parsed.data && parsed.data.length > 0
    ? parsed.data
    : null;
}

/**
 * Drives the connector-instance "Sync now" flow.
 *
 * Fires the mutation, captures the returned `jobId`, subscribes to its
 * SSE stream, latches onto an in-flight job on 409 SYNC_ALREADY_RUNNING,
 * and exposes everything callers need to render a trigger button + a
 * separate progress/result panel. State is held in one place so the
 * trigger and feedback can be placed in different parts of a layout
 * (e.g. trigger as a primary header action, feedback below the header).
 *
 * `syncEligible` is *not* an argument — the caller has it from the
 * connector instance's GET response and passes it directly to the
 * trigger UI. The hook owns only the dynamic sync state.
 */
export const useConnectorInstanceSync = (
  connectorInstanceId: string
): ConnectorInstanceSyncState => {
  const queryClient = useQueryClient();
  const syncMutation = sdk.connectorInstances.sync(connectorInstanceId);
  const [jobId, setJobId] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);

  // Live SSE — `null` jobId disables the stream.
  const stream = sdk.jobs.stream(jobId);

  // #493: re-latch onto a sync that is already running when this page
  // mounts (reload mid-sync, or first visit during a sync). The lock-state
  // query is already on the connector-instance view, so this subscription
  // is deduped by React Query — no extra request. Seeding happens at most
  // ONCE per mount (`seeded`, also set by the mutation/409 paths): after
  // the user dismisses a finished toast, a stale not-yet-refetched
  // running-jobs result must not re-open it. Render-phase adjustment
  // (guarded setState during render), not an effect — the seed is derived
  // state, and the guard flips in the same render that consumes it.
  const runningJobsQuery =
    sdk.connectorInstances.runningJobs(connectorInstanceId);
  const [seeded, setSeeded] = useState(false);
  if (!seeded && jobId === null) {
    const runningSync = runningJobsQuery.data?.runningJobs?.find(
      (j) => j.type === "connector_sync"
    );
    if (runningSync) {
      setSeeded(true);
      setJobId(runningSync.id);
    }
  }

  // Side-effect on job completion: refresh derived data so the UI
  // reflects the synced state (lastSyncAt on the instance, the records
  // list). Pure invalidation — no setState in the effect.
  const lastInvalidatedJobIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!jobId) return;
    if (stream.status !== "completed") return;
    if (lastInvalidatedJobIdRef.current === jobId) return;
    lastInvalidatedJobIdRef.current = jobId;
    queryClient.invalidateQueries({
      queryKey: queryKeys.connectorInstances.get(connectorInstanceId),
    });
    queryClient.invalidateQueries({ queryKey: queryKeys.entityRecords.root });
  }, [jobId, stream.status, queryClient, connectorInstanceId]);

  const onSync = useCallback(() => {
    setMutationError(null);
    syncMutation.mutate(undefined, {
      // Bump the jobs list so any open page picks up the new pending row.
      invalidate: [queryKeys.jobs.root],
      onSuccess: ({ jobId: newJobId }) => {
        setSeeded(true);
        setJobId(newJobId);
      },
      onError: (err: ApiError) => {
        // Single-flight: if a sync is already running for this instance,
        // the 409 carries the in-flight jobId. Latch onto its SSE stream
        // rather than show an error to the user.
        if (
          err.code === "SYNC_ALREADY_RUNNING" &&
          typeof err.details?.jobId === "string"
        ) {
          setSeeded(true);
          setJobId(err.details.jobId);
          return;
        }
        setMutationError(err.message);
      },
    });
  }, [syncMutation, setSeeded]);

  const onDismissResult = useCallback(() => {
    setMutationError(null);
    setJobId(null);
  }, []);

  // Derive surface state from the stream so we don't double-buffer it.
  const recordCounts =
    stream.status === "completed" ? extractRecordCounts(stream.result) : null;
  const { replayWarnings, replayWarningsOmitted } =
    stream.status === "completed"
      ? extractReplayWarnings(stream.result)
      : { replayWarnings: null, replayWarningsOmitted: 0 };
  const truncations =
    stream.status === "completed" ? extractTruncations(stream.result) : null;
  const repeatedSourceIds =
    stream.status === "completed"
      ? extractRepeatedSourceIds(stream.result)
      : null;
  const removalsPending =
    stream.status === "completed" && stream.result?.mirrorDegraded === true;
  const errorMessage =
    mutationError ?? (stream.status === "failed" ? stream.error : null);

  return {
    isStarting: syncMutation.isPending,
    jobStatus: stream.status,
    progress: stream.progress,
    progressDetail: stream.progressDetail,
    recordCounts,
    replayWarnings,
    replayWarningsOmitted,
    truncations,
    repeatedSourceIds,
    removalsPending,
    errorMessage,
    onSync,
    onDismissResult,
  };
};
