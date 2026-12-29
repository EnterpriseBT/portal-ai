import { jest } from "@jest/globals";

import type { RunningJobSummary } from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { ConnectorInstanceLockAlertUI } =
  await import("../components/ConnectorInstanceLockAlert.component");

// Keep the `jest` import live so eslint doesn't trim it — used by the
// test runner's setup hooks for jest-dom matcher registration.
void jest;

function job(overrides: Partial<RunningJobSummary> = {}): RunningJobSummary {
  return {
    id: "job-1",
    type: "layout_plan_commit",
    status: "active",
    startedAt: 1_700_000_000_000,
    created: 1_700_000_000_000,
    lockScopes: ["instance:ci-1"],
    waitingReason: null,
    ...overrides,
  };
}

describe("ConnectorInstanceLockAlertUI", () => {
  it("renders nothing when there are no running jobs", () => {
    const { container } = render(
      <ConnectorInstanceLockAlertUI zone={NY} runningJobs={[]} />
    );
    expect(container.firstChild).toBeNull();
  });

  it("shows a singular alert title for a single layout_plan_commit job", () => {
    render(<ConnectorInstanceLockAlertUI zone={NY} runningJobs={[job()]} />);
    expect(screen.getByText(/Import is running/i)).toBeInTheDocument();
    // Singular verb form on the body too.
    expect(screen.getByText(/until this job finishes/i)).toBeInTheDocument();
  });

  it("joins multiple running jobs with 'and' and switches to plural", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          job({ id: "j1", type: "layout_plan_commit" }),
          job({ id: "j2", type: "connector_sync" }),
        ]}
      />
    );
    expect(
      screen.getByText(/Import and Sync are running/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/until these jobs finish/i)).toBeInTheDocument();
  });

  it("uses oxford-comma form when three or more jobs are listed", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          job({ id: "j1", type: "layout_plan_commit" }),
          job({ id: "j2", type: "connector_sync" }),
          job({ id: "j3", type: "revalidation" }),
        ]}
      />
    );
    expect(
      screen.getByText(/Import, Sync, and Revalidation are running/i)
    ).toBeInTheDocument();
  });

  it("falls back to the raw type string for unknown job types", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[job({ type: "future_kind" })]}
      />
    );
    expect(screen.getByText(/future_kind is running/i)).toBeInTheDocument();
  });
});

// ── Age line + stuck hint (#391) ─────────────────────────────────────

describe("ConnectorInstanceLockAlertUI — age + stuck hint (#391)", () => {
  it("shows 'started X ago' for a fresh job, with no stuck hint", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[job({ startedAt: Date.now() - 2 * 60_000 })]}
      />
    );
    // #1407: one relative wording; the time is its own (focusable) element.
    expect(screen.getByText("2m ago")).toBeInTheDocument();
    expect(screen.getByText(/started/i)).toBeInTheDocument();
    expect(screen.queryByText(/may be stuck/i)).not.toBeInTheDocument();
  });

  it("adds the stuck hint and a View-job link once a job passes the hint threshold", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          job({ id: "job-stuck", startedAt: Date.now() - 20 * 60_000 }),
        ]}
      />
    );
    expect(screen.getByText(/may be stuck/i)).toBeInTheDocument();
    const link = screen.getByRole("link", { name: /view job/i });
    expect(link).toHaveAttribute("href", "/jobs/job-stuck");
  });

  it("hints only the stale job in a mixed list", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          job({
            id: "fresh",
            type: "connector_sync",
            startedAt: Date.now() - 60_000,
          }),
          job({
            id: "old",
            type: "layout_plan_commit",
            startedAt: Date.now() - 60 * 60_000,
          }),
        ]}
      />
    );
    expect(screen.getAllByText(/may be stuck/i)).toHaveLength(1);
    expect(screen.getByRole("link", { name: /view job/i })).toHaveAttribute(
      "href",
      "/jobs/old"
    );
  });

  it("falls back to `created` when startedAt is null", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          job({ startedAt: null, created: Date.now() - 5 * 60_000 }),
        ]}
      />
    );
    // #1407: one relative wording; the time is its own (focusable) element.
    expect(screen.getByText("5m ago")).toBeInTheDocument();
    expect(screen.getByText(/started/i)).toBeInTheDocument();
  });

  it("has no axe violations with a fresh and a stuck job", async () => {
    const { container } = render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          job({
            id: "fresh",
            type: "connector_sync",
            startedAt: Date.now() - 60_000,
          }),
          job({
            id: "old",
            type: "layout_plan_commit",
            startedAt: Date.now() - 60 * 60_000,
          }),
        ]}
      />
    );
    await expectNoAxeViolations(container);
  });
});

// ── Waiting to start (#1459) ────────────────────────────────────────

describe("ConnectorInstanceLockAlertUI — waiting to start (#1459)", () => {
  const waiting = (overrides: Partial<RunningJobSummary> = {}) =>
    job({
      id: "waiting",
      type: "bulk_transform",
      status: "pending",
      startedAt: null,
      waitingReason: "org_limit",
      ...overrides,
    });

  it("says a job that hasn't started is waiting to start, with when it was queued", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[waiting({ created: Date.now() - 3 * 60_000 })]}
      />
    );
    expect(
      screen.getByText(/Bulk transform is waiting to start/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Bulk transform, waiting to start/)
    ).toHaveTextContent("Bulk transform, waiting to start (queued 3m ago)");
    expect(screen.queryByText(/is running/i)).not.toBeInTheDocument();
  });

  it("gives a waiting job no stuck hint, however long it has waited", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[waiting({ created: Date.now() - 60 * 60_000 })]}
      />
    );
    expect(screen.queryByText(/may be stuck/i)).not.toBeInTheDocument();
  });

  // #1459 code review: a job no worker has picked up isn't known to start by
  // itself. Past the hint's age it gets the stuck hint and the way to cancel.
  it("gives a job no worker has picked up the stuck hint once it's old", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          waiting({ waitingReason: null, created: Date.now() - 60 * 60_000 }),
        ]}
      />
    );
    expect(screen.getByText(/Bulk transform is running/i)).toBeInTheDocument();
    expect(screen.getByText(/Bulk transform, not started/)).toHaveTextContent(
      /queued 1h ago\) — this job may be stuck/
    );
    expect(screen.getByText("View job")).toBeInTheDocument();
  });

  it("gives a recently queued job no worker has picked up no stuck hint", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[
          waiting({ waitingReason: null, created: Date.now() - 3 * 60_000 }),
        ]}
      />
    );
    expect(screen.getByText(/Bulk transform, not started/)).toHaveTextContent(
      "Bulk transform, not started yet (queued 3m ago)"
    );
    expect(screen.queryByText(/may be stuck/i)).not.toBeInTheDocument();
  });

  it("titles a running and a waiting job as running", () => {
    render(
      <ConnectorInstanceLockAlertUI
        zone={NY}
        runningJobs={[job({ id: "j1", type: "connector_sync" }), waiting()]}
      />
    );
    expect(
      screen.getByText(/Sync and Bulk transform are running/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Bulk transform, waiting to start/)
    ).toBeInTheDocument();
  });
});
