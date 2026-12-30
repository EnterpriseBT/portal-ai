import {
  Box,
  GatedButton,
  Icon,
  DateTimeText,
  IconName,
  MetadataList,
  PageHeader,
  PageSection,
  Progress,
  Stack,
  StatusBadge,
  Typography,
} from "@portalai/core/ui";
import CancelIcon from "@mui/icons-material/Cancel";
import {
  BulkActionMetadataSchema,
  BulkActionResultSchema,
  ConnectorSyncResultSchema,
  JobModel,
  LayoutPlanCommitJobResultSchema,
} from "@portalai/core/models";
import { useNavigate } from "@tanstack/react-router";

import { JobDataStream } from "../components/Job.component";
import DataResult from "../components/DataResult.component";
import { JobDataItem } from "../components/Job.component";
import { HighlightedCode } from "../components/HighlightedCode.component";
import { SyncResultSummaryUI } from "../components/SyncResultSummary.component";
import { BulkActionSummaryUI } from "../components/BulkActionSummary.component";
import { sdk } from "../api/sdk";
import { formatJobProgress } from "../utils/job-progress.util";
import { jobWaitLine, runningJobLabel } from "../utils/running-job-label.util";
import { decideActionGate } from "../utils/action-gate.util";
import { useViewerTimeZone } from "../utils/time-zone.util";

interface JobDetailViewProps {
  jobId: string;
}

export const JobDetailView = ({ jobId }: JobDetailViewProps) => {
  const navigate = useNavigate();
  const zone = useViewerTimeZone();
  // #1407: to the second, in the viewer's zone, with the zone.
  const formatDate = (timestamp: number | null) =>
    timestamp ? (
      <DateTimeText value={timestamp} zone={zone} precision="second" />
    ) : (
      "—"
    );
  const { mutate: cancel, isPending: isCancelling } = sdk.jobs.cancel(jobId);

  return (
    <JobDataItem id={jobId}>
      {(response) => (
        <DataResult pageTitle="Job" results={{ jobResponse: response }}>
          {({ jobResponse }) => (
            <JobDataStream job={jobResponse.job}>
              {(stream) => {
                const job = jobResponse.job;
                const hasStreamData = stream.status !== null;
                const status = (hasStreamData ? stream.status : job.status)!;
                const progress = hasStreamData ? stream.progress : job.progress;
                // #458: fraction when a total is known, count-without-percent
                // when it isn't, plain percent for detail-less job types.
                const progressDisplay = formatJobProgress(
                  hasStreamData ? stream.progressDetail : job.progressDetail,
                  progress
                );
                const error = hasStreamData ? stream.error : job.error;
                const result = hasStreamData ? stream.result : job.result;
                // #1308: a connector sync's limit and repeated-ID notes.
                const syncResult =
                  job.type === "connector_sync"
                    ? ConnectorSyncResultSchema.safeParse(result)
                    : null;
                // #1470: a layout plan commit's removals still to go.
                const commitResult =
                  job.type === "layout_plan_commit"
                    ? LayoutPlanCommitJobResultSchema.safeParse(result)
                    : null;
                const syncNotes = syncResult?.success
                  ? {
                      truncations: syncResult.data.truncated ?? [],
                      repeatedSourceIds:
                        syncResult.data.repeatedSourceIds ?? [],
                      removalsPending: syncResult.data.mirrorDegraded === true,
                    }
                  : commitResult?.success
                    ? {
                        truncations: [],
                        repeatedSourceIds: [],
                        removalsPending:
                          commitResult.data.mirrorDegraded === true,
                      }
                    : null;
                const hasSyncNotes =
                  !!syncNotes &&
                  (syncNotes.truncations.length > 0 ||
                    syncNotes.repeatedSourceIds.length > 0 ||
                    syncNotes.removalsPending);
                // #1304: a bulk action's counts and skip reasons. A caller
                // who isn't the job's creator gets no metadata or result.
                const bulkAction =
                  job.type === "bulk_action"
                    ? {
                        meta: BulkActionMetadataSchema.pick({
                          actionId: true,
                        }).safeParse(job.metadata),
                        result: BulkActionResultSchema.safeParse(result),
                      }
                    : null;
                const bulkSummary =
                  bulkAction?.meta.success && bulkAction.result.success
                    ? {
                        actionId: bulkAction.meta.data.actionId,
                        result: bulkAction.result.data,
                      }
                    : null;
                const startedAt = hasStreamData
                  ? stream.startedAt
                  : job.startedAt;
                const completedAt = hasStreamData
                  ? stream.completedAt
                  : job.completedAt;
                const isTerminal = JobModel.isTerminalStatus(status);
                // #1459: why a pending job hasn't started, beside its badge.
                const waitLine = jobWaitLine({
                  status,
                  startedAt,
                  waitingReason: hasStreamData
                    ? stream.waitingReason
                    : job.waitingReason,
                  created: job.created,
                });
                // #689: `capabilities.delete` is the cancel rule (the job's
                // creator, or unconditional job control).
                const cancelGate = decideActionGate({
                  allowed: job.capabilities.delete,
                  blocked: isCancelling ? "Cancelling…" : null,
                });

                return (
                  <Stack spacing={3}>
                    <PageHeader
                      breadcrumbs={[
                        { label: "Dashboard", href: "/" },
                        { label: "Jobs", href: "/jobs" },
                        { label: runningJobLabel(job) },
                      ]}
                      onNavigate={(href) => navigate({ to: href })}
                      title={runningJobLabel(job)}
                      icon={<Icon name={IconName.Work} />}
                      primaryAction={
                        !isTerminal && cancelGate.kind !== "hide" ? (
                          <GatedButton
                            variant="contained"
                            color="error"
                            startIcon={<CancelIcon />}
                            onClick={() => cancel()}
                            gate={cancelGate}
                          >
                            Cancel Job
                          </GatedButton>
                        ) : undefined
                      }
                    >
                      <MetadataList
                        direction="vertical"
                        layout="responsive"
                        items={[
                          {
                            label: "Status",
                            value: (
                              <Box>
                                <StatusBadge status={status} />
                                {waitLine && (
                                  <Typography
                                    variant="body2"
                                    color="text.secondary"
                                  >
                                    {waitLine}
                                  </Typography>
                                )}
                              </Box>
                            ),
                          },
                          { label: "Job ID", value: job.id, variant: "mono" },
                          { label: "Type", value: runningJobLabel(job) },
                          {
                            label: "Progress",
                            value: progressDisplay.label,
                          },
                          { label: "Created", value: formatDate(job.created) },
                          { label: "Started", value: formatDate(startedAt) },
                          {
                            label: "Completed",
                            value: formatDate(completedAt),
                          },
                          {
                            label: "Attempts",
                            // #1459: from the stream like the status, so a
                            // page opened while the job waited shows the
                            // attempt it ran, not the first fetch's 0.
                            value: `${stream.attempts ?? job.attempts} / ${job.maxAttempts}`,
                          },
                          // Shown only when nonzero (#464): zero is the common
                          // case, so a row that appears at all IS the signal
                          // that an execution was killed and redone.
                          ...(job.lostExecutions > 0
                            ? [
                                {
                                  label: "Lost executions",
                                  value: String(job.lostExecutions),
                                },
                              ]
                            : []),
                        ]}
                      />
                    </PageHeader>

                    {status === "active" && (
                      <Progress
                        value={
                          progressDisplay.kind === "count"
                            ? 0
                            : progressDisplay.barValue
                        }
                        indeterminate={progressDisplay.kind === "count"}
                        showLabel={progressDisplay.kind !== "count"}
                        height={10}
                        color="info"
                        animated
                      />
                    )}

                    {error && (
                      <PageSection
                        title="Error"
                        icon={<Icon name={IconName.Error} />}
                        variant="outlined"
                      >
                        <Typography
                          variant="body2"
                          color="error.main"
                          sx={{
                            fontFamily: "monospace",
                            whiteSpace: "pre-wrap",
                          }}
                        >
                          {error}
                        </Typography>
                      </PageSection>
                    )}

                    {hasSyncNotes && syncNotes && (
                      <PageSection title="Sync summary" variant="outlined">
                        <SyncResultSummaryUI {...syncNotes} />
                      </PageSection>
                    )}

                    {bulkSummary && (
                      <PageSection
                        title="Bulk action summary"
                        variant="outlined"
                      >
                        <BulkActionSummaryUI {...bulkSummary} />
                      </PageSection>
                    )}

                    {result && Object.keys(result).length > 0 && (
                      <PageSection title="Result" variant="outlined">
                        <HighlightedCode
                          label="Result"
                          code={JSON.stringify(result, null, 2)}
                          language="json"
                        />
                      </PageSection>
                    )}

                    {job.metadata && Object.keys(job.metadata).length > 0 && (
                      <PageSection title="Metadata" variant="outlined">
                        <HighlightedCode
                          label="Metadata"
                          code={JSON.stringify(job.metadata, null, 2)}
                          language="json"
                        />
                      </PageSection>
                    )}
                  </Stack>
                );
              }}
            </JobDataStream>
          )}
        </DataResult>
      )}
    </JobDataItem>
  );
};
