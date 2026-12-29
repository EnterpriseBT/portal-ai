import {
  CardList,
  Icon,
  IconName,
  EmptyState,
  PageHeader,
  Stack,
} from "@portalai/core/ui";
import { JOB_TYPE_LABELS } from "@portalai/core/models";
import type { JobListRequestQuery } from "@portalai/core/contracts";
import { useNavigate } from "@tanstack/react-router";

import { JobDataStream } from "../components/Job.component";
import DataResult from "../components/DataResult.component";
import { EmptyResults } from "../components/EmptyResults.component";
import { emptyListHelp } from "../utils/empty-list-help.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { JobCard, JobDataList } from "../components/Job.component";
import {
  PaginationToolbar,
  usePagination,
} from "../components/PaginationToolbar.component";
import { SyncTotal } from "../components/SyncTotal.component";

export const JobsView = () => {
  const navigate = useNavigate();
  const zone = useViewerTimeZone();

  const pagination = usePagination({
    defaultSortBy: "created",
    defaultSortOrder: "desc",
    limit: 5,
    sortFields: [
      { field: "created", label: "Created" },
      { field: "type", label: "Type" },
      { field: "status", label: "Status" },
    ],
    filters: [
      {
        type: "multi-select",
        field: "status",
        label: "Status",
        options: [
          { label: "Pending", value: "pending" },
          { label: "Active", value: "active" },
          { label: "Completed", value: "completed" },
          { label: "Failed", value: "failed" },
          { label: "Cancelled", value: "cancelled" },
        ],
      },
      {
        type: "multi-select",
        field: "type",
        label: "Type",
        // #769: every job type, by the same name the app shows elsewhere.
        options: Object.entries(JOB_TYPE_LABELS).map(([value, label]) => ({
          label,
          value,
        })),
      },
    ],
  });

  return (
    <Stack spacing={4}>
      <PageHeader
        breadcrumbs={[{ label: "Dashboard", href: "/" }, { label: "Jobs" }]}
        onNavigate={(href) => navigate({ to: href })}
        title="Jobs"
        icon={<Icon name={IconName.Work} />}
      />
      <Stack spacing={2}>
        <PaginationToolbar {...pagination.toolbarProps} />
        <JobDataList query={pagination.queryParams as JobListRequestQuery}>
          {(response) => (
            <SyncTotal
              total={response.data?.total}
              setTotal={pagination.setTotal}
            >
              <DataResult results={{ jobs: response }}>
                {({ jobs }) =>
                  jobs.total === 0 ? (
                    pagination.isFiltered ? (
                      <EmptyResults />
                    ) : (
                      <EmptyState
                        icon={<Icon name={IconName.Work} />}
                        title="No jobs found"
                        {...emptyListHelp("jobs")}
                      />
                    )
                  ) : (
                    <CardList aria-label="Jobs">
                      {jobs.jobs.map((job) => (
                        <JobDataStream key={job.id} job={job}>
                          {(stream) => (
                            <JobCard
                              job={job}
                              zone={zone}
                              headingLevel={2}
                              status={stream.status ?? undefined}
                              progress={
                                stream.status !== null
                                  ? stream.progress
                                  : undefined
                              }
                              progressDetail={
                                stream.status !== null
                                  ? stream.progressDetail
                                  : undefined
                              }
                              waitingReason={
                                stream.status !== null
                                  ? stream.waitingReason
                                  : undefined
                              }
                            />
                          )}
                        </JobDataStream>
                      ))}
                    </CardList>
                  )
                }
              </DataResult>
            </SyncTotal>
          )}
        </JobDataList>
      </Stack>
    </Stack>
  );
};
