import { jest } from "@jest/globals";
import type { UseQueryResult, UseMutationResult } from "@tanstack/react-query";
import type {
  JobGetResponsePayload,
  JobCancelResponsePayload,
} from "@portalai/core/contracts";
import type { Job } from "@portalai/core/models";
import {
  formatInstantWithZone,
  resolveDisplayZone,
} from "@portalai/core/utils";
import type { JobStreamState } from "../api/jobs.api";
import type { ApiError } from "../utils";

type GetQuery = UseQueryResult<JobGetResponsePayload, ApiError>;

let currentGetQuery: Partial<GetQuery> = {};
let currentCancelMutation: Partial<
  UseMutationResult<JobCancelResponsePayload, ApiError, void>
> = {};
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
      get: () => currentGetQuery,
      cancel: () => currentCancelMutation,
      stream: () => currentStreamState,
    },
  },
}));

const { render, screen, fireEvent } = await import("./test-utils");
const { JobDetailView } = await import("../views/JobDetail.view");

type Capabilities = { read: boolean; write: boolean; delete: boolean };

// GET rows carry the caller's `capabilities`; `delete` is cancel (#689).
const makeJob = (
  overrides: Partial<Job> & { capabilities?: Capabilities } = {}
): Job & { capabilities: Capabilities } => ({
  capabilities: { read: true, write: false, delete: true },
  id: "job-1",
  organizationId: "org-1",
  type: "system_check",
  status: "completed",
  progress: 100,
  progressDetail: null,
  metadata: {},
  result: { status: "healthy", checks: {}, durationMs: 500 },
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

describe("JobDetailView", () => {
  beforeEach(() => {
    currentGetQuery = {};
    currentCancelMutation = {
      mutate: jest.fn() as unknown as UseMutationResult<
        JobCancelResponsePayload,
        ApiError,
        void
      >["mutate"],
      isPending: false,
    } as Partial<UseMutationResult<JobCancelResponsePayload, ApiError, void>>;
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

  it("should display loading state when query is loading", () => {
    currentGetQuery = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByText("Loading...")).toBeInTheDocument();
  });

  it("should display job type as heading", () => {
    const job = makeJob();
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(
      screen.getByRole("heading", { name: "System check" })
    ).toBeInTheDocument();
  });

  it("#769: names the type by its label in the title, breadcrumb and Type field", () => {
    const job = makeJob({ type: "bulk_geocode" });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(
      screen.getByRole("heading", { name: "Geocoding" })
    ).toBeInTheDocument();
    expect(screen.getAllByText("Geocoding").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("bulk_geocode")).not.toBeInTheDocument();
  });

  it("should display status badge", () => {
    const job = makeJob({ status: "completed" });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    // StatusBadge chip renders the status label
    const badges = screen.getAllByText("Completed");
    expect(badges.length).toBeGreaterThanOrEqual(1);
  });

  it("should display job details", () => {
    const job = makeJob();
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByText("job-1")).toBeInTheDocument();
    expect(screen.getByText("100%")).toBeInTheDocument();
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
  });

  // #1459: a page opened while the job waited fetched attempts 0; the stream
  // carries the attempt the job ran, so the page doesn't keep reading 0.
  it("shows the stream's attempt count over the first fetch's", () => {
    const job = makeJob({ status: "pending", attempts: 0, startedAt: null });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentStreamState = {
      ...currentStreamState,
      jobId: "job-1",
      status: "completed",
      progress: 100,
      startedAt: 1710000000000,
      completedAt: 1710000060000,
      attempts: 1,
      connectionStatus: "closed",
    };

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByText("1 / 3")).toBeInTheDocument();
    expect(screen.queryByText("0 / 3")).not.toBeInTheDocument();
  });

  // #1407: job times are to the second, in the viewer's zone, with the zone.
  it("shows the created time to the second in the viewer's zone", () => {
    currentGetQuery = {
      data: { job: makeJob() },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    const zone = resolveDisplayZone(
      Intl.DateTimeFormat().resolvedOptions().timeZone
    );

    render(<JobDetailView jobId="job-1" />);
    // Created and Started share the fixture's timestamp.
    expect(
      screen.getAllByText(formatInstantWithZone(1710000000000, zone, "second"))
        .length
    ).toBeGreaterThan(0);
  });

  it("should display lost executions when nonzero (#464)", () => {
    const job = makeJob({ lostExecutions: 2 });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByText("Lost executions")).toBeInTheDocument();
    expect(screen.getByText("2")).toBeInTheDocument();
  });

  it("should not display lost executions when zero (#464)", () => {
    const job = makeJob({ lostExecutions: 0 });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.queryByText("Lost executions")).not.toBeInTheDocument();
  });

  it("should not show Cancel button for terminal jobs", () => {
    const job = makeJob({ status: "completed" });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.queryByText("Cancel Job")).not.toBeInTheDocument();
  });

  it("should show Cancel button for active jobs", () => {
    const job = makeJob({ status: "active", progress: 50 });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentStreamState = {
      jobId: "job-1",
      status: "active",
      progress: 50,
      progressDetail: null,
      error: null,
      result: null,
      startedAt: 1710000000000,
      completedAt: null,
      waitingReason: null,
      attempts: null,
      connectionStatus: "connected",
    };

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByText("Cancel Job")).toBeInTheDocument();
  });

  // #689: Cancel follows the job's `capabilities.delete` (the cancel rule).
  it("hides Cancel on a job the caller can't cancel", () => {
    currentGetQuery = {
      data: {
        job: makeJob({
          status: "active",
          progress: 50,
          capabilities: { read: true, write: false, delete: false },
        }),
      },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.queryByText("Cancel Job")).not.toBeInTheDocument();
  });

  it("disables Cancel, naming why, while the cancel is in flight", async () => {
    currentGetQuery = {
      data: { job: makeJob({ status: "active", progress: 50 }) },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentCancelMutation = {
      ...currentCancelMutation,
      isPending: true,
    } as Partial<UseMutationResult<JobCancelResponsePayload, ApiError, void>>;

    render(<JobDetailView jobId="job-1" />);
    const cancel = screen.getByRole("button", { name: /cancel job/i });
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    fireEvent.mouseOver(cancel);
    expect(await screen.findByText("Cancelling…")).toBeInTheDocument();
  });

  it("should show progress bar for active jobs with stream data", () => {
    const job = makeJob({ status: "active", progress: 30 });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentStreamState = {
      jobId: "job-1",
      status: "active",
      progress: 60,
      progressDetail: null,
      error: null,
      result: null,
      startedAt: 1710000000000,
      completedAt: null,
      waitingReason: null,
      attempts: null,
      connectionStatus: "connected",
    };

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    // Progress bar label and detail row both show the percentage
    expect(screen.getAllByText("60%").length).toBeGreaterThanOrEqual(1);
  });

  // #458 — when the stream carries structured detail, the fraction replaces
  // the percent text, and an unknown total renders an indeterminate bar.
  it("shows 'X of Y records' when the stream reports a known total", () => {
    const job = makeJob({ status: "active", progress: 0 });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentStreamState = {
      jobId: "job-1",
      status: "active",
      progress: 0,
      progressDetail: { processed: 123954, total: 397960 },
      error: null,
      result: null,
      startedAt: 1710000000000,
      completedAt: null,
      waitingReason: null,
      attempts: null,
      connectionStatus: "connected",
    };

    render(<JobDetailView jobId="job-1" />);
    expect(
      screen.getAllByText("123,954 of 397,960 records").length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "31"
    );
  });

  it("shows a count and an indeterminate bar when the total is unknown", () => {
    const job = makeJob({ status: "active", progress: 0 });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    currentStreamState = {
      jobId: "job-1",
      status: "active",
      progress: 0,
      progressDetail: { processed: 123954, total: null },
      error: null,
      result: null,
      startedAt: 1710000000000,
      completedAt: null,
      waitingReason: null,
      attempts: null,
      connectionStatus: "connected",
    };

    render(<JobDetailView jobId="job-1" />);
    expect(
      screen.getAllByText("123,954 records so far").length
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole("progressbar")).not.toHaveAttribute(
      "aria-valuenow"
    );
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("renders persisted progressDetail with no stream open (#458)", () => {
    const job = makeJob({
      status: "active",
      progress: 0,
      progressDetail: { processed: 500, total: null },
    });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;
    // Stream not yet connected — the view renders from the persisted row.
    render(<JobDetailView jobId="job-1" />);
    expect(
      screen.getAllByText("500 records so far").length
    ).toBeGreaterThanOrEqual(1);
  });

  it("should display error section when job has error", () => {
    const job = makeJob({
      status: "failed",
      error: "Connection timed out",
    });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByText("Error")).toBeInTheDocument();
    expect(screen.getByText("Connection timed out")).toBeInTheDocument();
  });

  it("should display result section when job has result", () => {
    const job = makeJob({
      result: { recordsSynced: 42 },
    });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    render(<JobDetailView jobId="job-1" />);
    expect(screen.getByText("Result")).toBeInTheDocument();
    expect(screen.getByText(/recordsSynced/)).toBeInTheDocument();
  });

  it("names the Result and Metadata code blocks as focusable regions when they scroll (#799)", () => {
    // jsdom has no layout; give every element content taller than its box.
    const scroll = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollHeight"
    )!;
    Object.defineProperty(Element.prototype, "scrollHeight", {
      configurable: true,
      get: () => 500,
    });
    const job = makeJob({
      result: { recordsSynced: 42 },
      metadata: { connectorInstanceId: "ci-1" },
    });
    currentGetQuery = {
      data: { job },
      isLoading: false,
      isError: false,
      isSuccess: true,
    } as Partial<GetQuery>;

    try {
      render(<JobDetailView jobId="job-1" />);
      for (const name of ["Result", "Metadata"]) {
        expect(screen.getByRole("region", { name })).toHaveAttribute(
          "tabindex",
          "0"
        );
      }
    } finally {
      Object.defineProperty(Element.prototype, "scrollHeight", scroll);
    }
  });

  // #1308: a connector sync's notes, readable above its raw result.
  describe("sync summary (#1308)", () => {
    const syncResult = {
      recordCounts: {
        created: 2,
        updated: 0,
        unchanged: 0,
        deleted: 0,
        repeated: 1,
      },
      repeatedSourceIds: [
        {
          connectorEntityId: "e1",
          entityLabel: "Items",
          idField: "id",
          repeated: 1,
          fetched: 3,
        },
      ],
    };
    const show = (job: Job & { capabilities: Capabilities }) => {
      currentGetQuery = {
        data: { job },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;
      render(<JobDetailView jobId="job-1" />);
    };

    it("shows the repeated-ID note for a connector sync, keeping the Result", () => {
      show(makeJob({ type: "connector_sync", result: syncResult }));
      expect(screen.getByText("Sync summary")).toBeInTheDocument();
      expect(
        screen.getByText("Rows with repeated IDs were merged")
      ).toBeInTheDocument();
      expect(screen.getByText("Result")).toBeInTheDocument();
    });

    it("shows no summary for a clean connector sync", () => {
      show(
        makeJob({
          type: "connector_sync",
          result: {
            recordCounts: { created: 2, updated: 0, unchanged: 0, deleted: 0 },
          },
        })
      );
      expect(screen.queryByText("Sync summary")).not.toBeInTheDocument();
    });

    // #1470: removals of dropped records that stopped partway, for a sync
    // or a layout plan commit.
    it.each(["connector_sync", "layout_plan_commit"] as const)(
      "says some removed records are still to go after a %s",
      (type) => {
        show(
          makeJob({
            type,
            result: {
              connectorInstanceId: "ci-1",
              planId: "p-1",
              connectorEntityIds: ["e1"],
              recordCounts: {
                created: 2,
                updated: 0,
                unchanged: 0,
                deleted: 0,
                invalid: 0,
              },
              mirrorDegraded: true,
            },
          })
        );
        expect(screen.getByText("Sync summary")).toBeInTheDocument();
        expect(
          screen.getByTestId("sync-removals-pending-note")
        ).toBeInTheDocument();
      }
    );

    it("shows no summary for another job type", () => {
      show(makeJob({ type: "system_check", result: syncResult }));
      expect(screen.queryByText("Sync summary")).not.toBeInTheDocument();
    });
  });

  // #1304: a bulk action's counts and skip reasons, when the caller sees
  // its payload.
  describe("bulk action summary", () => {
    const show = (job: Job & { capabilities: Capabilities }) => {
      currentGetQuery = {
        data: { job },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;
      render(<JobDetailView jobId="job-1" />);
    };
    const bulkResult = {
      recordsProcessed: 3,
      recordsSucceeded: 2,
      recordsFailed: 0,
      recordsSkipped: 1,
      recordsInvalid: 0,
      skippedByReason: [
        {
          code: "BULK_ACTION_ROW_UNCHANGED",
          message: "Already a member of the role",
          count: 1,
          sampleIds: ["u1"],
        },
      ],
      cursor: null,
      complete: true,
    };

    it("summarises what changed and why rows were skipped", () => {
      show(
        makeJob({
          type: "bulk_action" as Job["type"],
          metadata: { actionId: "member.add_role" },
          result: bulkResult,
        })
      );
      expect(screen.getByText("Bulk action summary")).toBeInTheDocument();
      expect(
        screen.getByText("Added the role to 2 members, skipped 1")
      ).toBeInTheDocument();
      expect(
        screen.getByText("Already a member of the role")
      ).toBeInTheDocument();
    });

    it("shows none when the payload is withheld", () => {
      show(
        makeJob({
          type: "bulk_action" as Job["type"],
          metadata: {},
          result: null,
        })
      );
      expect(screen.queryByText("Bulk action summary")).toBeNull();
    });
  });

  // #1459: a pending job says why it hasn't started, beside its badge.
  describe("why a pending job hasn't started (#1459)", () => {
    const show = (job: ReturnType<typeof makeJob>) => {
      currentGetQuery = {
        data: { job },
        isLoading: false,
        isError: false,
        isSuccess: true,
      } as Partial<GetQuery>;
      render(<JobDetailView jobId="job-1" />);
    };
    const pending = {
      status: "pending" as const,
      startedAt: null,
      completedAt: null,
      result: null,
    };

    it.each([
      [
        "held back by its organization's limit",
        { waitingReason: "org_limit" as const },
        "Waiting to start: your organization's other job finishes first.",
      ],
      [
        "no worker has started",
        { created: Date.now() - 60_000 },
        "Waiting for a free worker.",
      ],
      // #1459 code review: one no worker has taken in 15 minutes may be
      // stranded, and the page says so beside its Cancel button.
      [
        "no worker has taken in over 15 minutes",
        { created: Date.now() - 60 * 60_000 },
        "Not picked up after 15 minutes, so it may be stuck. Cancel it to release its data.",
      ],
      [
        "retrying after a failed attempt",
        { startedAt: 1710000000000 },
        "Retrying after a failed attempt.",
      ],
    ])("says so for a job %s", (_label, overrides, line) => {
      show(makeJob({ ...pending, ...overrides }));
      expect(screen.getByText(line)).toBeInTheDocument();
      expect(screen.getByText("Pending")).toBeInTheDocument();
    });

    it("follows the live stream, and says nothing once the job runs", () => {
      currentStreamState = {
        ...currentStreamState,
        jobId: "job-1",
        status: "pending",
        waitingReason: "org_limit",
        attempts: null,
        connectionStatus: "connected",
      };
      show(makeJob({ ...pending }));
      expect(
        screen.getByText(
          "Waiting to start: your organization's other job finishes first."
        )
      ).toBeInTheDocument();
    });

    it("says nothing for a running job", () => {
      show(makeJob({ status: "active", completedAt: null, result: null }));
      expect(screen.queryByText(/Waiting|Retrying/)).toBeNull();
    });
  });
});
