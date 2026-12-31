import { jest } from "@jest/globals";
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { JobStreamState } from "../utils/job-stream.util";

// ── Mocks ───────────────────────────────────────────────────────────

const mockMutate =
  jest.fn<
    (
      vars: undefined,
      opts: { onSuccess: (r: { jobId: string }) => void }
    ) => void
  >();

/** Every jobId `sdk.jobs.stream` was called with, in order. */
let streamCalls: Array<string | null> = [];
let currentStream: JobStreamState;
let currentRunningJobs: {
  data?: { runningJobs: Array<{ id: string; type: string }> };
};

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    connectorInstances: {
      sync: () => ({ mutate: mockMutate, isPending: false }),
      runningJobs: () => currentRunningJobs,
    },
    jobs: {
      stream: (jobId: string | null) => {
        streamCalls.push(jobId);
        return { ...currentStream, jobId };
      },
    },
  },
  queryKeys: {
    connectorInstances: {
      root: ["connectorInstances"],
      get: (id: string) => ["connectorInstances", "get", id],
    },
    entityRecords: { root: ["entityRecords"] },
    jobs: { root: ["jobs"] },
  },
}));

const { renderHook, act, waitFor } = await import("./test-utils");

/** The hook calls useQueryClient; renderHook ships without providers. */
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
);
const { useConnectorInstanceSync } =
  await import("../utils/use-connector-instance-sync.util");

// ── Helpers ─────────────────────────────────────────────────────────

const idleStream = (): JobStreamState => ({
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
});

beforeEach(() => {
  streamCalls = [];
  mockMutate.mockReset();
  currentStream = idleStream();
  currentRunningJobs = { data: { runningJobs: [] } };
});

// ── Tests (#493) ────────────────────────────────────────────────────

describe("useConnectorInstanceSync — re-latch onto a running sync", () => {
  it("seeds the stream from a running connector_sync job on mount", async () => {
    currentRunningJobs = {
      data: { runningJobs: [{ id: "job-run-1", type: "connector_sync" }] },
    };

    renderHook(() => useConnectorInstanceSync("ci-1"), { wrapper });

    await waitFor(() => {
      expect(streamCalls).toContain("job-run-1");
    });
  });

  it("ignores running jobs of other types", async () => {
    currentRunningJobs = {
      data: { runningJobs: [{ id: "job-commit", type: "layout_plan_commit" }] },
    };

    renderHook(() => useConnectorInstanceSync("ci-1"), { wrapper });

    // Let effects flush, then assert the stream was never opened.
    await act(async () => {});
    expect(streamCalls.every((id) => id === null)).toBe(true);
  });

  it("does not seed when nothing is running", async () => {
    renderHook(() => useConnectorInstanceSync("ci-1"), { wrapper });

    await act(async () => {});
    expect(streamCalls.every((id) => id === null)).toBe(true);
  });

  it("does not re-seed from stale running-jobs data after the user dismisses", async () => {
    currentRunningJobs = {
      data: { runningJobs: [{ id: "job-run-1", type: "connector_sync" }] },
    };
    const { result, rerender } = renderHook(
      () => useConnectorInstanceSync("ci-1"),
      { wrapper }
    );
    await waitFor(() => expect(streamCalls).toContain("job-run-1"));

    // The job finishes; the user dismisses the toast; the running-jobs
    // query is still stale and would hand back the same (now finished) job.
    currentStream = { ...idleStream(), status: "completed" };
    act(() => result.current.onDismissResult());
    rerender();
    await act(async () => {});

    expect(streamCalls[streamCalls.length - 1]).toBeNull();
  });

  it("never overwrites a mutation-seeded jobId with the running-jobs result", async () => {
    mockMutate.mockImplementation((_vars, opts) =>
      opts.onSuccess({ jobId: "job-mut" })
    );
    const { result, rerender } = renderHook(
      () => useConnectorInstanceSync("ci-1"),
      { wrapper }
    );

    act(() => result.current.onSync());
    await waitFor(() => expect(streamCalls).toContain("job-mut"));

    // A refetch now reports the same run under its job id — it must not
    // displace the mutation-seeded stream.
    currentRunningJobs = {
      data: { runningJobs: [{ id: "job-other", type: "connector_sync" }] },
    };
    rerender();
    await act(async () => {});

    expect(streamCalls).not.toContain("job-other");
    expect(streamCalls[streamCalls.length - 1]).toBe("job-mut");
  });
});

// #1009: a completed sync's replay warnings ride the hook's state.
describe("useConnectorInstanceSync — replay warnings", () => {
  const counts = { created: 1, updated: 0, unchanged: 0, deleted: 0 };
  const warning = {
    kind: "sheet-missing",
    regionId: "r1",
    sheet: "Q3",
    targetEntityDefinitionId: "contacts",
    bounds: { startRow: 2, startCol: 2, endRow: 40, endCol: 6 },
    recordsAxis: "row",
  };

  it("keeps the warnings and the omitted count from a completed stream", () => {
    currentStream = {
      ...idleStream(),
      status: "completed",
      result: {
        recordCounts: counts,
        replayWarnings: [warning],
        replayWarningsOmitted: 4,
      },
    };
    const { result } = renderHook(() => useConnectorInstanceSync("ci-1"), {
      wrapper,
    });
    expect(result.current.replayWarnings).toEqual([warning]);
    expect(result.current.replayWarningsOmitted).toBe(4);
  });

  it("is null and 0 when the result carries none", () => {
    currentStream = {
      ...idleStream(),
      status: "completed",
      result: { recordCounts: counts },
    };
    const { result } = renderHook(() => useConnectorInstanceSync("ci-1"), {
      wrapper,
    });
    expect(result.current.replayWarnings).toBeNull();
    expect(result.current.replayWarningsOmitted).toBe(0);
  });

  it("is null, not a crash, when the warnings are malformed", () => {
    currentStream = {
      ...idleStream(),
      status: "completed",
      result: { recordCounts: counts, replayWarnings: [{ kind: "nonsense" }] },
    };
    const { result } = renderHook(() => useConnectorInstanceSync("ci-1"), {
      wrapper,
    });
    expect(result.current.replayWarnings).toBeNull();
    expect(result.current.recordCounts).toEqual({ ...counts, repeated: 0 });
  });
});

// #1164: a completed sync's truncations (endpoints stopped at a limit).
describe("useConnectorInstanceSync — truncations", () => {
  const counts = { created: 30, updated: 0, unchanged: 0, deleted: 0 };
  const truncation = {
    connectorEntityId: "e1",
    entityLabel: "Issues",
    limit: "maxPages",
    value: 3,
    pagesFetched: 3,
    recordsImported: 30,
  };

  it("keeps the truncations from a completed stream", () => {
    currentStream = {
      ...idleStream(),
      status: "completed",
      result: { recordCounts: counts, truncated: [truncation] },
    };
    const { result } = renderHook(() => useConnectorInstanceSync("ci-1"), {
      wrapper,
    });
    expect(result.current.truncations).toEqual([truncation]);
  });

  it("is null when the result carries none, or malformed ones", () => {
    for (const truncated of [undefined, [{ limit: "nope" }]]) {
      currentStream = {
        ...idleStream(),
        status: "completed",
        result: { recordCounts: counts, truncated },
      };
      const { result } = renderHook(() => useConnectorInstanceSync("ci-1"), {
        wrapper,
      });
      expect(result.current.truncations).toBeNull();
    }
  });
});

// #1308: rows whose ID repeated within the sync, and where.
describe("useConnectorInstanceSync — repeated source ids", () => {
  const counts = { created: 2, updated: 0, unchanged: 0, deleted: 0 };
  const entry = {
    connectorEntityId: "e1",
    entityLabel: "Items",
    idField: "id",
    repeated: 1,
    fetched: 3,
  };
  const complete = (result: Record<string, unknown>) => {
    currentStream = { ...idleStream(), status: "completed", result };
    return renderHook(() => useConnectorInstanceSync("ci-1"), { wrapper })
      .result.current;
  };

  it("reads the repeated count", () => {
    expect(
      complete({ recordCounts: { ...counts, repeated: 1 } }).recordCounts
    ).toEqual({ ...counts, repeated: 1 });
  });

  it("treats a missing repeated count as 0 (results stored before it)", () => {
    expect(complete({ recordCounts: counts }).recordCounts).toEqual({
      ...counts,
      repeated: 0,
    });
  });

  it("keeps valid entries, and is null when they're absent or malformed", () => {
    expect(
      complete({ recordCounts: counts, repeatedSourceIds: [entry] })
        .repeatedSourceIds
    ).toEqual([entry]);
    for (const repeatedSourceIds of [undefined, [], [{ repeated: 1 }]]) {
      expect(
        complete({ recordCounts: counts, repeatedSourceIds }).repeatedSourceIds
      ).toBeNull();
    }
  });

  // #1470: a sync whose removal of dropped records stopped partway.
  it("says removals are still to go only when the result says so", () => {
    expect(
      complete({ recordCounts: counts, mirrorDegraded: true }).removalsPending
    ).toBe(true);
    for (const mirrorDegraded of [undefined, false, "true"]) {
      expect(
        complete({ recordCounts: counts, mirrorDegraded }).removalsPending
      ).toBe(false);
    }
  });
});
