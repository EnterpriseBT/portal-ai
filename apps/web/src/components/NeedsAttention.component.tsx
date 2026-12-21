import React, { useState } from "react";

import type { JobListResponsePayload } from "@portalai/core/contracts";
import {
  Button,
  CardList,
  EmptyState,
  Icon,
  IconName,
  Stack,
  StatusMessage,
} from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import {
  AttentionJobRow,
  AttentionJobRowUI,
  type AttentionJob,
} from "./AttentionJobRow.component";
import DataResult from "./DataResult.component";
import { emptyListHelp } from "../utils/empty-list-help.util";
import { useViewerTimeZone } from "../utils/time-zone.util";

export interface NeedsAttentionUIProps {
  /** Running, stalled, waiting or failed jobs, most recent first. */
  jobs: AttentionJob[];
  /** The viewer's zone, for the default row's times (#1407). */
  zone: DisplayZone;
  /** How to render each job; defaults to the plain row. The container
   *  passes the live one (#1083). */
  renderJob?: (job: AttentionJob) => React.ReactNode;
}

/**
 * The dashboard's Needs attention (#1123): the caller's jobs that are
 * running, stalled, waiting on them or recently failed, or "All clear" when
 * there are none, so the section keeps its place.
 */
export const NeedsAttentionUI: React.FC<NeedsAttentionUIProps> = ({
  jobs,
  zone,
  renderJob = (job) => <AttentionJobRowUI key={job.id} job={job} zone={zone} />,
}) => {
  if (jobs.length === 0) {
    return (
      <EmptyState
        icon={<Icon name={IconName.CheckCircle} />}
        title="All clear"
        headingLevel={3}
        {...emptyListHelp("needsAttention")}
      />
    );
  }

  return (
    <CardList aria-label="Jobs needing attention">
      {jobs.map((job) => (
        <React.Fragment key={job.id}>{renderJob(job)}</React.Fragment>
      ))}
    </CardList>
  );
};

/** How long a failure stays in the section (#1083). */
const FAILURE_WINDOW_MS = 24 * 3600_000;
/** At most this many rows; the rest are on the Jobs page (All jobs). */
const NEEDS_ATTENTION_MAX = 8;
/** At most this many rows follow their job's stream at once. Each is an
 *  EventSource, and over HTTP/1.1 a browser holds 6 connections per origin,
 *  so more would stall the dashboard's other reads. */
const STREAMED_ROWS_MAX = 3;
/** How many of each read to fetch before the client-side rules filter. */
const READ_LIMIT = 50;
const LIVE_STATUSES = "pending,active,stalled,awaiting_confirmation";

type JobRow = JobListResponsePayload["jobs"][number];

/** The same work: one type on one set of objects. A job on nothing (a file
 *  parse, a SQL query) has no key: another run of its type is other work,
 *  so nothing supersedes its failure. */
const workKey = (job: Pick<JobRow, "type" | "lockScopes">) =>
  job.lockScopes.length === 0
    ? null
    : `${job.type}|${[...job.lockScopes].sort().join(",")}`;

const listParams = (status: string, include?: string) => ({
  mine: "true" as const,
  status,
  ...(include ? { include } : {}),
  sortBy: "created" as const,
  sortOrder: "desc" as const,
  limit: READ_LIMIT,
  offset: 0,
});

/**
 * The dashboard's Needs attention on its reads (#1083): the caller's own
 * jobs (`mine=true`) that are running, stalled or waiting however old, and
 * those that failed in the last 24 hours, newest first, at most 8.
 *
 * - Live jobs and failures are separate reads, so failures the client
 *   filters out never crowd a live job out of the fetch.
 * - Each names where it ran (`include=target`). A job whose object is gone
 *   or unreadable is left out: there's nothing to act on.
 * - A failure leaves once a later run of the same work completed (the
 *   caller's newest 50 completions). The rows wait for that read too, so a
 *   superseded failure never flashes in.
 * - The first few live rows follow their job's stream, and one that
 *   completes or is cancelled leaves without a reload. Others appear on the
 *   next visit, since every read refetches on each mount.
 */
export const NeedsAttention: React.FC = () => {
  const zone = useViewerTimeZone();
  // Read once per mount: the window is "since you opened the dashboard".
  const [now] = useState(() => Date.now());
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const live = sdk.jobs.list(listParams(LIVE_STATUSES, "target"), {
    refetchOnMount: "always",
  });
  const failed = sdk.jobs.list(listParams("failed", "target"), {
    refetchOnMount: "always",
  });
  const completed = sdk.jobs.list(listParams("completed"), {
    refetchOnMount: "always",
  });

  const handleSettled = (jobId: string) =>
    setSettled((prev) => new Set(prev).add(jobId));
  const retry = () => {
    for (const read of [live, failed, completed]) {
      if (read.isError) void read.refetch();
    }
  };
  const renderError = (error: Error) => (
    <Stack spacing={1} alignItems="flex-start">
      <StatusMessage variant="error" error={error} />
      <Button variant="text" onClick={retry}>
        Retry
      </Button>
    </Stack>
  );

  return (
    <DataResult
      results={{ live, failed, completed }}
      options={{
        live: { renderError },
        failed: { renderError },
        completed: { renderError },
      }}
    >
      {(data) => {
        const jobsOf = (read: unknown) => (read as JobListResponsePayload).jobs;
        // The latest completion of each piece of work.
        const lastDone = new Map<string, number>();
        for (const done of jobsOf(data.completed)) {
          const key = workKey(done);
          if (key)
            lastDone.set(key, Math.max(lastDone.get(key) ?? 0, done.created));
        }
        const recentFailures = jobsOf(data.failed).filter((job) => {
          const at = job.updated ?? job.completedAt ?? job.created;
          if (now - at > FAILURE_WINDOW_MS) return false;
          const key = workKey(job);
          return !key || (lastDone.get(key) ?? 0) <= job.created;
        });
        const rows = [...jobsOf(data.live), ...recentFailures]
          .filter((job) => !settled.has(job.id))
          // Its object is gone or unreadable: nothing to act on.
          .filter((job) => job.lockScopes.length === 0 || job.target)
          .sort((a, b) => b.created - a.created)
          .slice(0, NEEDS_ATTENTION_MAX);
        const streamed = new Set(
          rows
            .filter((job) => job.status !== "failed")
            .slice(0, STREAMED_ROWS_MAX)
            .map((job) => job.id)
        );
        const jobs: AttentionJob[] = rows.map((job) => ({
          id: job.id,
          type: job.type,
          status: job.status,
          where: job.target?.name ?? null,
          updated: job.updated ?? job.created,
        }));
        return (
          <NeedsAttentionUI
            zone={zone}
            jobs={jobs}
            renderJob={(job) => (
              <AttentionJobRow
                job={job}
                onSettled={handleSettled}
                stream={streamed.has(job.id)}
              />
            )}
          />
        );
      }}
    </DataResult>
  );
};
