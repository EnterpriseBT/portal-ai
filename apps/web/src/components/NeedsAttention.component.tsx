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

import { sdk } from "../api/sdk";
import {
  AttentionJobRow,
  AttentionJobRowUI,
  type AttentionJob,
} from "./AttentionJobRow.component";
import DataResult from "./DataResult.component";

export interface NeedsAttentionUIProps {
  /** Running, stalled, waiting or failed jobs, most recent first. */
  jobs: AttentionJob[];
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
  renderJob = (job) => <AttentionJobRowUI key={job.id} job={job} />,
}) => {
  if (jobs.length === 0) {
    return (
      <EmptyState
        icon={<Icon name={IconName.CheckCircle} />}
        title="All clear"
        description="None of your jobs are running, failed or waiting on you."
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
const ATTENTION_STATUSES =
  "pending,active,stalled,awaiting_confirmation,failed";

type JobRow = JobListResponsePayload["jobs"][number];

/** The same work: one type on one set of objects. */
const workKey = (job: Pick<JobRow, "type" | "lockScopes">) =>
  `${job.type}|${[...job.lockScopes].sort().join(",")}`;

/**
 * The dashboard's Needs attention on its reads (#1083): the caller's own
 * jobs (`mine=true`) that are running, stalled or waiting however old, and
 * those that failed in the last 24 hours, newest first, at most 8.
 *
 * - Each names where it ran (`include=target`). A job whose object is gone
 *   or unreadable is left out: there's nothing to act on.
 * - A failure leaves once a later run of the same work completed.
 * - Each row follows its job's stream, and one that completes or is
 *   cancelled leaves without a reload. Others appear on the next visit,
 *   since both reads refetch on every mount.
 */
export const NeedsAttention: React.FC = () => {
  // Read once per mount: the window is "since you opened the dashboard".
  const [now] = useState(() => Date.now());
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
  const attention = sdk.jobs.list(
    {
      mine: "true",
      status: ATTENTION_STATUSES,
      include: "target",
      sortBy: "created",
      sortOrder: "desc",
      limit: 20,
      offset: 0,
    },
    { refetchOnMount: "always" }
  );
  const completed = sdk.jobs.list(
    {
      mine: "true",
      status: "completed",
      sortBy: "created",
      sortOrder: "desc",
      limit: 50,
      offset: 0,
    },
    { refetchOnMount: "always" }
  );

  const handleSettled = (jobId: string) =>
    setSettled((prev) => new Set(prev).add(jobId));

  return (
    <DataResult
      results={{ attention }}
      options={{
        attention: {
          renderError: (error) => (
            <Stack spacing={1} alignItems="flex-start">
              <StatusMessage variant="error" error={error} />
              <Button variant="text" onClick={() => void attention.refetch()}>
                Retry
              </Button>
            </Stack>
          ),
        },
      }}
    >
      {(data) => {
        const rows = (data.attention as unknown as JobListResponsePayload).jobs;
        // The latest completion of each piece of work.
        const lastDone = new Map<string, number>();
        for (const done of completed.data?.jobs ?? []) {
          const key = workKey(done);
          lastDone.set(key, Math.max(lastDone.get(key) ?? 0, done.created));
        }
        const jobs: AttentionJob[] = rows
          .filter((job) => !settled.has(job.id))
          // Its object is gone or unreadable: nothing to act on.
          .filter((job) => job.lockScopes.length === 0 || job.target)
          .filter((job) => {
            if (job.status !== "failed") return true;
            const at = job.updated ?? job.completedAt ?? job.created;
            if (now - at > FAILURE_WINDOW_MS) return false;
            return (lastDone.get(workKey(job)) ?? 0) <= job.created;
          })
          .slice(0, NEEDS_ATTENTION_MAX)
          .map((job) => ({
            id: job.id,
            type: job.type,
            status: job.status,
            where: job.target?.name ?? null,
            updated: job.updated ?? job.created,
          }));
        return (
          <NeedsAttentionUI
            jobs={jobs}
            renderJob={(job) => (
              <AttentionJobRow job={job} onSettled={handleSettled} />
            )}
          />
        );
      }}
    </DataResult>
  );
};
