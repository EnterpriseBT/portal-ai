import { jest } from "@jest/globals";

import type { JobStreamState } from "../api/jobs.api";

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
const mockList = jest.fn(
  (params: { status?: string }, _options?: unknown): Query =>
    params.status === "completed" ? mockCompleted : mockAttention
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
      <NeedsAttentionUI jobs={[job("j1"), job("j2")]} />
    );
    const list = screen.getByRole("list", { name: "Jobs needing attention" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    await expectNoAxeViolations(container);
  });

  it("says All clear with nothing waiting", async () => {
    const { container } = render(<NeedsAttentionUI jobs={[]} />);
    expect(screen.getByText("All clear")).toBeInTheDocument();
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

  it("asks for the caller's own attention jobs with their targets, and recent completions", () => {
    render(<NeedsAttention />);
    const calls = mockList.mock.calls;
    const attention = calls.find(([p]) => p.status !== "completed")!;
    expect(attention[0]).toMatchObject({
      mine: "true",
      status: "pending,active,stalled,awaiting_confirmation,failed",
      include: "target",
      sortBy: "created",
      sortOrder: "desc",
    });
    expect(attention[1]).toMatchObject({ refetchOnMount: "always" });
    const completed = calls.find(([p]) => p.status === "completed")!;
    expect(completed[0]).toMatchObject({ mine: "true", sortOrder: "desc" });
    expect(completed[1]).toMatchObject({ refetchOnMount: "always" });
  });

  it("names where each job ran, or the type alone for a job on nothing", async () => {
    mockAttention = ok([
      row("a"),
      row("b", {
        type: "sql_query",
        lockScopes: [],
        target: null,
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
    expect(titles()).toEqual(["Sync on CRM run", "Sync on CRM fresh"]);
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
