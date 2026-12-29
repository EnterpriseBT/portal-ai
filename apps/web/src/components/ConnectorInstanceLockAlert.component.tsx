import React from "react";

import Alert from "@mui/material/Alert";
import AlertTitle from "@mui/material/AlertTitle";
import Box from "@mui/material/Box";
import MuiLink from "@mui/material/Link";
import Typography from "@mui/material/Typography";
import { Link } from "@tanstack/react-router";

import type { RunningJobSummary } from "@portalai/core/contracts";

import { isJobWaitingToStart } from "@portalai/core/models";

import { runningJobLabel } from "../utils/running-job-label.util";
import { joinRunningJobLabels } from "../utils/running-job-label.util";
import { lockVerb } from "../utils/running-job-label.util";
import { STALE_JOB_HINT_MS } from "../utils/running-job-label.util";
import { isOlderThan } from "../utils/relative-time.util";
import { DateTimeText } from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";

export interface ConnectorInstanceLockAlertUIProps {
  /**
   * Non-terminal jobs locking this connector instance — drives the
   * alert's visibility (rendered only when non-empty) and copy
   * (lists each running job by its human-readable label + age).
   */
  runningJobs: RunningJobSummary[];
  /** The viewer's zone, for the full time on hover or focus (#1407). */
  zone: DisplayZone;
  /**
   * #769: what the jobs pause on this page, as a sentence subject ("Sync,
   * rename, … are paused"). Defaults to the connector page's actions.
   */
  paused?: string;
}

/**
 * Lock notice rendered at the top of the connector-instance detail
 * view while a `connector_sync` / `layout_plan_commit` job is in
 * flight against this instance. Tells the user which background
 * work is running, how long it has been running (#391 — the Async-Job
 * rules require the "started X ago" timestamp), and which mutations
 * (sync, rename, delete, plan edits, entity create) are paused until
 * it finishes. A job past `STALE_JOB_HINT_MS` gets a "may be stuck"
 * line linking to the job detail view, where the Cancel affordance
 * lives — because a stranded job's promise of completion will only be
 * kept by the reconciliation sweep, and the user shouldn't have to
 * wait for it. A job waiting to start (#1459) says so, with when it was
 * queued, and never gets the hint.
 *
 * Pure UI by the application-wide component file policy: takes the
 * running-jobs list via props, no SDK / SSE wiring of its own. The
 * consuming view container is responsible for fetching the list and
 * invalidating its query key on the SSE terminal event for any of the
 * listed jobs.
 */
export const ConnectorInstanceLockAlertUI: React.FC<
  ConnectorInstanceLockAlertUIProps
> = ({
  runningJobs,
  zone,
  paused = "Sync, rename, delete, plan edits, and creating new entities",
}) => {
  if (runningJobs.length === 0) return null;
  const phrase = joinRunningJobLabels(runningJobs);
  const isPlural = runningJobs.length > 1;
  // #1459: a job held back by its organization's limit isn't stuck: it
  // starts by itself when its turn comes, so it never gets the hint. One no
  // worker has picked up may be stranded, so it does, by when it was queued.
  const isStale = (j: RunningJobSummary) =>
    !isJobWaitingToStart(j) &&
    isOlderThan(j.startedAt ?? j.created, STALE_JOB_HINT_MS);
  const notStarted = (j: RunningJobSummary) =>
    j.status === "pending" && j.startedAt == null;
  const anyStale = runningJobs.some(isStale);
  return (
    <Box mb={2}>
      <Alert severity="info" variant="outlined">
        <AlertTitle>
          {phrase} {lockVerb(runningJobs)}
        </AlertTitle>
        {runningJobs.map((j) => {
          if (isJobWaitingToStart(j)) {
            return (
              <Typography key={j.id} variant="body2" component="div">
                {runningJobLabel(j)}, waiting to start (queued{" "}
                <DateTimeText
                  value={j.created}
                  zone={zone}
                  variant="relative"
                />
                )
              </Typography>
            );
          }
          const startedEpoch = j.startedAt ?? j.created;
          return (
            <Typography key={j.id} variant="body2" component="div">
              {notStarted(j) ? (
                <>
                  {runningJobLabel(j)}, not started yet (queued{" "}
                  <DateTimeText
                    value={j.created}
                    zone={zone}
                    variant="relative"
                  />
                  )
                </>
              ) : (
                <>
                  {runningJobLabel(j)} — started{" "}
                  <DateTimeText
                    value={startedEpoch}
                    zone={zone}
                    variant="relative"
                  />
                </>
              )}
              {isStale(j) && (
                <>
                  {" — this job may be stuck. "}
                  <Link to="/jobs/$jobId" params={{ jobId: j.id }}>
                    <MuiLink component="span">View job</MuiLink>
                  </Link>
                  {" to check or cancel it."}
                </>
              )}
            </Typography>
          );
        })}
        <Typography variant="body2" component="div" sx={{ mt: 1 }}>
          {paused} are paused until{" "}
          {isPlural ? "these jobs finish" : "this job finishes"}.
          {anyStale
            ? " The view refreshes automatically as job status changes."
            : ` The view will refresh automatically when ${isPlural ? "they're done" : "it's done"}.`}
        </Typography>
      </Alert>
    </Box>
  );
};
