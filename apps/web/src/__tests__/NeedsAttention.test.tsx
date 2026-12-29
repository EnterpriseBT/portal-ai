import { jest } from "@jest/globals";

import type { JobStreamState } from "../api/jobs.api";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// #1083: the container's reads and each row's stream. The UI tests never
// touch them.
type Query = {
  data?: unknown;
  isLoading: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: Error | null;
  refetch: () => void;
};
const mockRefetch = jest.fn();
let mockAttention: Query;
let mockCompleted: Query;
// The container reads live jobs, failures and completions separately; the
// tests seed one attention list and the mock splits it by status.
const byStatus = (read: Query, keep: (status: string) => boolean): Query =>
  read.data
    ? {
        ...read,
        data: {
          ...(read.data as { jobs: { status: string }[] }),
          jobs: (read.data as { jobs: { status: string }[] }).jobs.filter((j) =>
            keep(j.status)
          ),
        },
      }
    : read;
const mockList = jest.fn(
  (params: { status?: string }, _options?: unknown): Query =>
    params.status === "completed"
      ? mockCompleted
      : params.status === "failed"
        ? byStatus(mockAttention, (s) => s === "failed")
        : byStatus(mockAttention, (s) => s !== "failed")
);
const idleStream: JobStreamState = {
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
let mockStreams: Record<string, Partial<JobStreamState>> = {};
const mockStream = jest.fn(
  (id: string | null | undefined): JobStreamState =>
    id && mockStreams[id]
      ? { ...idleStream, jobId: id, ...mockStreams[id] }
      : idleStream
);

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { jobs: { list: mockList, stream: mockStream } },
}));

const { expectNoAxeViolations, render, screen, within } =
  await import("./test-utils");
const { expectEmptyListHelp } = await import("./empty-list-help.assert");
const userEvent = (await import("@testing-library/user-event")).default;
const { NeedsAttention, NeedsAttentionUI } =
  await import("../components/NeedsAttention.component");

const job = (id: string) => ({
  id,
  type: "revalidation" as const,
  status: "stalled" as const,
  where: `Entity ${id}`,
  updated: Date.now(),
});

describe("NeedsAttentionUI", () => {
  it("lists each job", async () => {
    const { container } = render(
      <NeedsAttentionUI zone={NY} jobs={[job("j1"), job("j2")]} />
    );
    const list = screen.getByRole("list", { name: "Jobs needing attention" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    await expectNoAxeViolations(container);
  });

  it("says All clear with nothing waiting", async () => {
    const { container } = render(<NeedsAttentionUI zone={NY} jobs={[]} />);
    expect(screen.getByText("All clear")).toBeInTheDocument();
    // #1148: its sentence and a link to Help.
    expectEmptyListHelp("needsAttention");
    // #1150: under the section's h2, not beside it.
    expect(
      screen.getByRole("heading", { level: 3, name: "All clear" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).toBeNull();
    await expectNoAxeViolations(container);
  });
});

// ── Container (#1083) ────────────────────────────────────────────────

const HOUR = 3600_000;
const ok = (jobs: unknown[]): Query => ({
  data: { jobs, total: jobs.length, limit: 20, offset: 0 },
  isLoading: false,
  isError: false,
  isSuccess: true,
  error: null,
  refetch: mockRefetch,
});

const row = (
  id: string,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
  id,
  type: "connector_sync",
  status: "failed",
  lockScopes: [`instance:c-${id}`],
  target: { kind: "connector_instance", id: `c-${id}`, name: `CRM ${id}` },
  created: Date.now() - HOUR,
  updated: Date.now() - HOUR,
  completedAt: Date.now() - HOUR,
  ...overrides,
});

const titles = () =>
  within(screen.getByRole("list", { name: "Jobs needing attention" }))
    .getAllByRole("heading", { level: 3 })
    .map((h) => h.textContent);

describe("NeedsAttention (#1083)", () => {
  beforeEach(() => {
    mockList.mockClear();
    mockStream.mockClear();
    mockRefetch.mockClear();
    mockStreams = {};
    mockAttention = ok([]);
    mockCompleted = ok([]);
  });

  it("asks separately for the caller's live jobs and failures with their targets, and their completions", () => {
    render(<NeedsAttention />);
    const call = (status: string) =>
      mockList.mock.calls.find(([p]) => p.status === status)!;
    const live = call("pending,active,stalled,awaiting_confirmation");
    expect(live[0]).toMatchObject({
      mine: "true",
      include: "target",
      sortBy: "created",
      sortOrder: "desc",
    });
    expect(live[1]).toMatchObject({ refetchOnMount: "always" });
    expect(call("failed")[0]).toMatchObject({
      mine: "true",
      include: "target",
    });
    expect(call("failed")[1]).toMatchObject({ refetchOnMount: "always" });
    const completed = call("completed");
    expect(completed[0]).toMatchObject({ mine: "true", sortOrder: "desc" });
    expect(completed[0]).not.toHaveProperty("include");
    expect(completed[1]).toMatchObject({ refetchOnMount: "always" });
  });

  it("keeps an old live job however many failures are filtered out", () => {
    mockAttention = ok([
      ...Array.from({ length: 30 }, (_, i) =>
        row(`stale${i}`, {
          created: Date.now() - 30 * HOUR,
          updated: Date.now() - 30 * HOUR,
        })
      ),
      row("stuck", {
        status: "stalled",
        created: Date.now() - 72 * HOUR,
        updated: Date.now() - 72 * HOUR,
      }),
    ]);
    render(<NeedsAttention />);
    expect(titles()).toEqual(["Sync on CRM stuck"]);
  });

  it("names where each job ran, or the type alone for a job on nothing", async () => {
    mockAttention = ok([
      row("a"),
      // Older than "a" on purpose: rows sort newest first, and two
      // Date.now() reads a millisecond apart flipped them in CI.
      row("b", {
        type: "sql_query",
        lockScopes: [],
        target: null,
        created: Date.now() - 2 * HOUR,
      }),
    ]);
    const { container } = render(<NeedsAttention />);
    expect(titles()).toEqual(["Sync on CRM a", "Query"]);
    await expectNoAxeViolations(container);
  });

  it("keeps running jobs of any age and drops failures past 24 hours", () => {
    mockAttention = ok([
      row("run", {
        status: "active",
        created: Date.now() - 72 * HOUR,
        updated: Date.now() - 72 * HOUR,
      }),
      row("fresh"),
      row("stale", {
        updated: Date.now() - 25 * HOUR,
        completedAt: Date.now() - 25 * HOUR,
      }),
    ]);
    render(<NeedsAttention />);
    expect(titles()).toEqual(["Sync on CRM fresh", "Sync on CRM run"]);
  });

  it("drops a job whose object is gone or unreadable", () => {
    mockAttention = ok([row("gone", { target: null }), row("here")]);
    render(<NeedsAttention />);
    expect(titles()).toEqual(["Sync on CRM here"]);
  });

  it("drops a failure a later run of the same work completed", () => {
    mockAttention = ok([row("old"), row("other")]);
    mockCompleted = ok([
      {
        id: "later",
        type: "connector_sync",
        status: "completed",
        lockScopes: ["instance:c-old"],
        created: Date.now() - HOUR / 2,
      },
      // Same scope, but earlier than the failure: doesn't supersede it.
      {
        id: "earlier",
        type: "connector_sync",
        status: "completed",
        lockScopes: ["instance:c-other"],
        created: Date.now() - 2 * HOUR,
      },
    ]);
    render(<NeedsAttention />);
    expect(titles()).toEqual(["Sync on CRM other"]);
  });

  it("never treats another run of a job on nothing as the fix", () => {
    const unscoped = { type: "sql_query", lockScopes: [], target: null };
    mockAttention = ok([row("q", unscoped)]);
    mockCompleted = ok([
      {
        id: "other-query",
        type: "sql_query",
        status: "completed",
        lockScopes: [],
        created: Date.now(),
      },
    ]);
    render(<NeedsAttention />);
    expect(titles()).toEqual(["Query"]);
  });

  it("shows no rows until the completions load", () => {
    mockAttention = ok([row("maybe-fixed")]);
    mockCompleted = {
      data: undefined,
      isLoading: true,
      isError: false,
      isSuccess: false,
      error: null,
      refetch: mockRefetch,
    };
    render(<NeedsAttention />);
    expect(screen.queryByText("Sync on CRM maybe-fixed")).toBeNull();
  });

  it("offers Retry when the completions can't load", async () => {
    mockAttention = ok([row("maybe-fixed")]);
    mockCompleted = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new Error("boom"),
      refetch: mockRefetch,
    };
    render(<NeedsAttention />);
    expect(screen.queryByText("Sync on CRM maybe-fixed")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("streams only the first 3 live rows", () => {
    mockAttention = ok(
      Array.from({ length: 5 }, (_, i) =>
        row(`live${i}`, {
          status: "active",
          created: Date.now() - i * HOUR,
        })
      )
    );
    render(<NeedsAttention />);
    const streamed = mockStream.mock.calls
      .map(([id]) => id)
      .filter((id): id is string => !!id);
    expect(new Set(streamed)).toEqual(new Set(["live0", "live1", "live2"]));
  });

  it("shows at most 8", () => {
    mockAttention = ok(Array.from({ length: 11 }, (_, i) => row(`j${i}`)));
    render(<NeedsAttention />);
    expect(titles()).toHaveLength(8);
  });

  it("says All clear with nothing qualifying", () => {
    mockAttention = ok([row("gone", { target: null })]);
    render(<NeedsAttention />);
    expect(screen.getByText("All clear")).toBeInTheDocument();
  });

  it("drops a row whose job completes while shown", () => {
    mockAttention = ok([row("live", { status: "active" }), row("stays")]);
    mockStreams = { live: { status: "completed", completedAt: Date.now() } };
    render(<NeedsAttention />);
    expect(titles()).toEqual(["Sync on CRM stays"]);
  });

  it("offers Retry when the jobs can't load", async () => {
    mockAttention = {
      data: undefined,
      isLoading: false,
      isError: true,
      isSuccess: false,
      error: new Error("boom"),
      refetch: mockRefetch,
    };
    const { container } = render(<NeedsAttention />);
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockRefetch).toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });
});
