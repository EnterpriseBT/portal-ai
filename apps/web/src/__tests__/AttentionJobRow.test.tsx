import { jest } from "@jest/globals";

import { JOB_TYPE_LABELS } from "@portalai/core/models";

import type { JobStreamState } from "../api/jobs.api";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// #1083: the container's stream. The UI tests never touch it.
const idle: JobStreamState = {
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
let mockStream: JobStreamState = idle;
const mockStreamHook = jest.fn((_id: string | null | undefined) => mockStream);

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { jobs: { stream: mockStreamHook } },
}));

const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const { AttentionJobRow, AttentionJobRowUI } =
  await import("../components/AttentionJobRow.component");

const job = {
  id: "j1",
  type: "connector_sync" as const,
  status: "failed" as const,
  where: "Salesforce",
  updated: Date.now() - 2 * 3600_000,
};

describe("AttentionJobRowUI", () => {
  it("names the job by its label and where it ran, linking to it", async () => {
    const { container } = render(<AttentionJobRowUI zone={NY} job={job} />);
    const name = `${JOB_TYPE_LABELS.connector_sync} on Salesforce`;
    expect(screen.getByRole("heading", { level: 3, name })).toBeInTheDocument();
    expect(screen.getByRole("link", { name })).toHaveAttribute(
      "href",
      "/jobs/j1"
    );
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("2h ago")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("uses the label alone without a location", () => {
    render(
      <AttentionJobRowUI
        zone={NY}
        job={{
          ...job,
          type: "layout_plan_commit",
          where: null,
          status: "awaiting_confirmation",
        }}
      />
    );
    expect(
      screen.getByRole("link", { name: JOB_TYPE_LABELS.layout_plan_commit })
    ).toBeInTheDocument();
    expect(screen.getByText("Needs confirmation")).toBeInTheDocument();
  });
});

describe("AttentionJobRow (#1083)", () => {
  beforeEach(() => {
    mockStreamHook.mockClear();
    mockStream = idle;
  });

  const running = { ...job, status: "active" as const };

  it("streams a live job and leaves a failed one alone", () => {
    const onSettled = jest.fn();
    const { rerender } = render(
      <AttentionJobRow job={running} onSettled={onSettled} />
    );
    expect(mockStreamHook).toHaveBeenLastCalledWith("j1");

    rerender(<AttentionJobRow job={job} onSettled={onSettled} />);
    expect(mockStreamHook).toHaveBeenLastCalledWith(null);
  });

  it("doesn't stream a live job when told not to", () => {
    render(
      <AttentionJobRow job={running} onSettled={jest.fn()} stream={false} />
    );
    expect(mockStreamHook).toHaveBeenLastCalledWith(null);
    expect(screen.getByText("Running")).toBeInTheDocument();
  });

  it("shows the streamed status over the row's", () => {
    mockStream = { ...idle, jobId: "j1", status: "stalled" };
    render(<AttentionJobRow job={running} onSettled={jest.fn()} />);
    expect(screen.getByText("Stalled")).toBeInTheDocument();
  });

  it("reports a job that completes or is cancelled, once", () => {
    const onSettled = jest.fn();
    mockStream = { ...idle, jobId: "j1", status: "completed" };
    const { rerender } = render(
      <AttentionJobRow job={running} onSettled={onSettled} />
    );
    rerender(<AttentionJobRow job={running} onSettled={onSettled} />);
    expect(onSettled).toHaveBeenCalledTimes(1);
    expect(onSettled).toHaveBeenCalledWith("j1");

    const onCancelled = jest.fn();
    mockStream = { ...idle, jobId: "j1", status: "cancelled" };
    render(<AttentionJobRow job={running} onSettled={onCancelled} />);
    expect(onCancelled).toHaveBeenCalledWith("j1");
  });

  it("keeps a job that fails while streaming, now shown as failed", async () => {
    const onSettled = jest.fn();
    mockStream = {
      ...idle,
      jobId: "j1",
      status: "failed",
      completedAt: Date.now() - 60_000,
    };
    const { container } = render(
      <AttentionJobRow job={running} onSettled={onSettled} />
    );
    expect(onSettled).not.toHaveBeenCalled();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("1m ago")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});
