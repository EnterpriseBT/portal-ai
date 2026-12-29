import React from "react";

import { UseQueryResult } from "@tanstack/react-query";
import {
  JobGetResponsePayload,
  JobListRequestQuery,
  JobListResponsePayload,
} from "@portalai/core/contracts";
import {
  DateTimeText,
  Box,
  DetailCard,
  Stack,
  Typography,
  StatusBadge,
  Progress,
} from "@portalai/core/ui";
import { JobModel } from "@portalai/core/models";
import type { Job, JobProgressDetail, JobStatus } from "@portalai/core/models";
import type { DisplayZone } from "@portalai/core/utils";
import { formatJobProgress } from "../utils/job-progress.util";
import { jobWaitLine, runningJobLabel } from "../utils/running-job-label.util";
import type { JobStreamState } from "../api/jobs.api";
import { sdk } from "../api/sdk";
import { ApiError } from "../utils";
import { RouterLink } from "./RouterLink.component";

export interface JobDataListProps {
  query: JobListRequestQuery;
  children: (
    data: UseQueryResult<JobListResponsePayload, ApiError>
  ) => React.ReactNode;
}

export const JobDataList = (props: JobDataListProps) => {
  const res = sdk.jobs.list(props.query);
  return props.children(res);
};

export interface JobDataItemProps {
  id: string;
  children: (
    data: UseQueryResult<JobGetResponsePayload, ApiError>
  ) => React.ReactNode;
}

export const JobDataItem = (props: JobDataItemProps) => {
  const res = sdk.jobs.get(props.id);
  return props.children(res);
};

export interface JobDataStreamProps {
  job: Job;
  children: (stream: JobStreamState) => React.ReactNode;
}

export const JobDataStream = ({ job, children }: JobDataStreamProps) => {
  const isLive = !JobModel.isTerminalStatus(job.status);
  const stream = sdk.jobs.stream(isLive ? job.id : null);
  return <>{children(stream)}</>;
};

export interface JobCardProps {
  job: Job;
  /** The zone the created time is in (#1407). */
  zone: DisplayZone;
  status?: JobStatus;
  progress?: number;
  /** Live structured progress from a stream; falls back to the row's (#458). */
  progressDetail?: JobProgressDetail | null;
  /** The title's heading level (#794): 2 directly under a page's h1. Default 3. */
  headingLevel?: 2 | 3;
  /** Live waiting reason from a stream; falls back to the row's (#1459). */
  waitingReason?: string | null;
}

export const JobCard = ({
  job,
  zone,
  status,
  progress,
  progressDetail,
  headingLevel,
  waitingReason,
}: JobCardProps) => {
  const displayStatus = status ?? job.status;
  // #1459: why a pending job hasn't started.
  const waitLine = jobWaitLine({
    status: displayStatus,
    startedAt: job.startedAt,
    waitingReason:
      waitingReason !== undefined ? waitingReason : job.waitingReason,
    created: job.created,
  });
  const displayProgress = progress ?? job.progress;
  const displayDetail = progressDetail ?? job.progressDetail;
  const display = formatJobProgress(displayDetail, displayProgress);

  return (
    <DetailCard
      title={runningJobLabel(job)}
      // #794: the card opens its job through its title's link.
      href={`/jobs/${job.id}`}
      linkComponent={RouterLink}
      headingLevel={headingLevel}
    >
      <Stack
        direction={{ xs: "column", sm: "row" }}
        alignItems={{ xs: "flex-start", sm: "center" }}
        justifyContent="space-between"
        spacing={1}
      >
        <Typography variant="body2" color="text.secondary">
          <DateTimeText value={job.created} zone={zone} variant="relative" />
        </Typography>
        <Box sx={{ width: { xs: "100%", sm: 200 } }}>
          {displayStatus === "active" ? (
            <Progress
              value={display.kind === "count" ? 0 : display.barValue}
              indeterminate={display.kind === "count"}
              showLabel={display.kind !== "count"}
              height={6}
              animated
            />
          ) : (
            <StatusBadge status={displayStatus} />
          )}
        </Box>
      </Stack>
      {waitLine && (
        <Typography variant="body2" color="text.secondary">
          {waitLine}
        </Typography>
      )}
    </DetailCard>
  );
};
