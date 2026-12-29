import { jest } from "@jest/globals";
import type { UseQueryResult } from "@tanstack/react-query";
import type { JobListResponsePayload } from "@portalai/core/contracts";
import type { Job } from "@portalai/core/models";
import type { JobStreamState } from "../api/jobs.api";
import type { ApiError } from "../utils";

type ListQuery = UseQueryResult<JobListResponsePayload, ApiError>;

let currentListQuery: Partial<ListQuery> = {};
let currentStreamState: JobStreamState = {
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

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    jobs: {
      list: () => currentListQuery,
      stream: () => currentStreamState,
    },
  },
}));

const { render, screen } = await import("./test-utils");
const { JobsView } = await import("../views/Jobs.view");
const { expectEmptyListHelp, expectFilteredEmptyKeepsNoResults } =
  await import("./empty-list-help.assert");

const makeJob = (overrides: Partial<Job> = {}): Job => ({
  id: "job-1",
  organizationId: "org-1",
  type: "system_check",
  status: "completed",
  progress: 100,
  progressDetail: null,
  metadata: {},
  result: null,
  error: null,
  startedAt: 1710000000000,
  completedAt: 1710000060000,
  bullJobId: "bull-1",
  attempts: 1,
  maxAttempts: 3,
  lostExecutions: 0,
  errorDetails: null,
  lockScopes: [],
  waitingReason: null,
  created: 1710000000000,
  createdBy: "user-1",
  updated: 1710000060000,
  updatedBy: "user-1",
  deleted: null,
  deletedBy: null,
  ...overrides,
});

describe("JobsView", () => {
  beforeEach(() => {
    currentListQuery = {};
    currentStreamState = {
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
  });

  it("should display the Jobs heading", () => {
    currentListQuery = {
      data: { jobs: [], total: 0, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<JobsView />);
    expect(screen.getByRole("heading", { name: "Jobs" })).toBeInTheDocument();
  });

  it("should display empty results when no jobs exist", async () => {
    currentListQuery = {
      data: { jobs: [], total: 0, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<JobsView />);
    expect(screen.getByText("No jobs found")).toBeInTheDocument();
    expectEmptyListHelp("jobs");
    // #1059: a search that matches nothing keeps "No results".
    await expectFilteredEmptyKeepsNoResults("jobs");
  });

  it("should display job rows when jobs exist", () => {
    const job1 = makeJob({ id: "job-1", type: "system_check" });
    const job2 = makeJob({
      id: "job-2",
      type: "entity_record_clear",
      status: "pending",
    });

    currentListQuery = {
      data: { jobs: [job1, job2], total: 2, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<JobsView />);
    // #769: the type's label, not the raw string.
    expect(screen.getByText("System check")).toBeInTheDocument();
    expect(screen.getByText("Delete records")).toBeInTheDocument();
    expect(screen.queryByText("entity_record_clear")).not.toBeInTheDocument();
  });

  it("should show loading state", () => {
    currentListQuery = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
    } as Partial<ListQuery>;

    render(<JobsView />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("should display a StatusBadge for non-active jobs", () => {
    const job = makeJob({ status: "completed" });

    currentListQuery = {
      data: { jobs: [job], total: 1, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<JobsView />);
    expect(screen.getByText("Completed")).toBeInTheDocument();
  });

  // #1459: a pending job's card says why it hasn't started.
  it("says why a pending job hasn't started", () => {
    const job = makeJob({
      status: "pending",
      startedAt: null,
      completedAt: null,
      waitingReason: "org_limit",
    });

    currentListQuery = {
      data: { jobs: [job], total: 1, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<JobsView />);
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Waiting to start: your organization's other job finishes first."
      )
    ).toBeInTheDocument();
  });

  it("should display a progress bar for active jobs", () => {
    const job = makeJob({ status: "active", progress: 45 });

    currentListQuery = {
      data: { jobs: [job], total: 1, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<JobsView />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.getByText("45%")).toBeInTheDocument();
  });

  it("should show live stream progress for active jobs", () => {
    const job = makeJob({ status: "active", progress: 30 });

    currentListQuery = {
      data: { jobs: [job], total: 1, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    currentStreamState = {
      jobId: "job-1",
      status: "active",
      progress: 72,
      progressDetail: null,
      error: null,
      result: null,
      startedAt: 1710000000000,
      completedAt: null,
      waitingReason: null,
      attempts: null,
      connectionStatus: "connected",
    };

    render(<JobsView />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.getByText("72%")).toBeInTheDocument();
  });

  // #458 — cards render structured progress: determinate fraction bar when a
  // total is known, indeterminate bar when it isn't. Persisted detail on the
  // job row works with no stream connected.
  it("renders a determinate fraction bar from stream progressDetail", () => {
    const job = makeJob({ status: "active", progress: 0 });

    currentListQuery = {
      data: { jobs: [job], total: 1, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    currentStreamState = {
      jobId: "job-1",
      status: "active",
      progress: 0,
      progressDetail: { processed: 1000, total: 4000 },
      error: null,
      result: null,
      startedAt: 1710000000000,
      completedAt: null,
      waitingReason: null,
      attempts: null,
      connectionStatus: "connected",
    };

    render(<JobsView />);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "25"
    );
  });

  it("renders an indeterminate bar from persisted progressDetail with no total", () => {
    const job = makeJob({
      status: "active",
      progress: 0,
      progressDetail: { processed: 1000, total: null },
    });

    currentListQuery = {
      data: { jobs: [job], total: 1, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    render(<JobsView />);
    const bar = screen.getByRole("progressbar");
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("should show updated status badge when stream reports completion", () => {
    const job = makeJob({ status: "active", progress: 80 });

    currentListQuery = {
      data: { jobs: [job], total: 1, limit: 20, offset: 0 },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<ListQuery>;

    currentStreamState = {
      jobId: "job-1",
      status: "completed",
      progress: 100,
      progressDetail: null,
      error: null,
      result: null,
      startedAt: 1710000000000,
      completedAt: 1710000060000,
      waitingReason: null,
      attempts: null,
      connectionStatus: "closed",
    };

    render(<JobsView />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
  });
});
