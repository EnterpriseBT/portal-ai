import { jest } from "@jest/globals";

const { render, screen, fireEvent, expectNoAxeViolations } =
  await import("./test-utils");
const { BulkJobProgressBlockUI, bulkJobProgressReducer } =
  await import("../components/BulkJobProgressBlock.component");

type State = {
  status: "running" | "completed" | "failed" | "cancelled";
  recordsProcessed: number;
  totalRecords: number;
  failureCount: number;
  droppedCount: number;
  droppedKeys: string[];
  batchDurationMsAvg: number | null;
  batchCount: number;
  phase: "computing" | "writing" | null;
};

function makeState(overrides: Partial<State> = {}): State {
  return {
    status: "running",
    recordsProcessed: 0,
    totalRecords: 100,
    failureCount: 0,
    droppedCount: 0,
    droppedKeys: [],
    batchDurationMsAvg: null,
    batchCount: 0,
    phase: null,
    ...overrides,
  };
}

describe("BulkJobProgressBlockUI", () => {
  it("renders counter and progress while running", () => {
    render(
      <BulkJobProgressBlockUI
        state={makeState({ recordsProcessed: 47, totalRecords: 100 })}
        cancelling={false}
        onCancel={() => {}}
      />
    );

    expect(screen.getByText(/47 \/ 100 records/)).toBeInTheDocument();
    expect(screen.getByText(/Running/)).toBeInTheDocument();
  });

  it("renders Completed chip on terminal completed", () => {
    render(
      <BulkJobProgressBlockUI
        state={makeState({
          status: "completed",
          recordsProcessed: 100,
          totalRecords: 100,
        })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText(/Completed/)).toBeInTheDocument();
    // Cancel button hidden on terminal.
    expect(screen.queryByLabelText("Cancel bulk job")).toBeNull();
  });

  it("renders failed-count alongside counter when failures > 0", () => {
    render(
      <BulkJobProgressBlockUI
        state={makeState({
          recordsProcessed: 47,
          failureCount: 3,
        })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText(/3 failed/)).toBeInTheDocument();
  });

  it("renders dropped-count + alert when droppedCount > 0 (#98 fallback surfacing)", () => {
    render(
      <BulkJobProgressBlockUI
        state={makeState({
          status: "completed",
          recordsProcessed: 0,
          totalRecords: 100,
          droppedCount: 100,
          droppedKeys: ["c_diameter_avg_km"],
        })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText(/100 dropped/)).toBeInTheDocument();
    expect(
      screen.getByRole("alert", { name: /Dropped records detail/ })
    ).toBeInTheDocument();
    expect(screen.getByText(/c_diameter_avg_km/)).toBeInTheDocument();
  });

  it("calls onCancel when the Cancel button is clicked", () => {
    const onCancel = jest.fn();
    render(
      <BulkJobProgressBlockUI
        state={makeState({ recordsProcessed: 47 })}
        cancelling={false}
        onCancel={onCancel}
      />
    );
    fireEvent.click(screen.getByLabelText("Cancel bulk job"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("disables Cancel and shows 'Cancelling…' when cancelling is true", () => {
    render(
      <BulkJobProgressBlockUI
        state={makeState({ recordsProcessed: 47 })}
        cancelling
        onCancel={() => {}}
      />
    );
    const btn = screen.getByLabelText("Cancel bulk job");
    expect(btn).toBeDisabled();
    expect(btn.textContent).toContain("Cancelling");
  });

  it("renders Cancelled chip with the partial count when cancelled", () => {
    render(
      <BulkJobProgressBlockUI
        state={makeState({
          status: "cancelled",
          recordsProcessed: 47,
          totalRecords: 100,
        })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText(/Cancelled/)).toBeInTheDocument();
    expect(screen.getByText(/47 \/ 100 records/)).toBeInTheDocument();
  });

  it("has no axe violations while running with failures", async () => {
    const { container } = render(
      <BulkJobProgressBlockUI
        state={makeState({ recordsProcessed: 47, failureCount: 3 })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });

  it("has no axe violations when completed with dropped columns", async () => {
    const { container } = render(
      <BulkJobProgressBlockUI
        state={makeState({
          status: "completed",
          recordsProcessed: 0,
          totalRecords: 100,
          droppedCount: 100,
          droppedKeys: ["c_diameter_avg_km"],
        })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });

  // #1417: a whole-source transform computes before it writes anything.
  describe("computing phase (#1417)", () => {
    it("shows the computing label and an indeterminate bar, with no count or ETA", () => {
      render(
        <BulkJobProgressBlockUI
          state={makeState({
            phase: "computing",
            totalRecords: 1200,
            batchDurationMsAvg: 500,
          })}
          cancelling={false}
          onCancel={() => {}}
        />
      );
      expect(
        screen.getByText("Computing over 1,200 source records")
      ).toBeInTheDocument();
      expect(screen.queryByText(/\/ 1,200 records/)).toBeNull();
      expect(screen.queryByText(/ETA/)).toBeNull();
      expect(
        screen.getByRole("progressbar", { name: "Bulk transform progress" })
      ).not.toHaveAttribute("aria-valuenow");
    });

    it("keeps Cancel available while computing", () => {
      const onCancel = jest.fn();
      render(
        <BulkJobProgressBlockUI
          state={makeState({ phase: "computing" })}
          cancelling={false}
          onCancel={onCancel}
        />
      );
      const cancel = screen.getByLabelText("Cancel bulk job");
      expect(cancel).toBeEnabled();
      fireEvent.click(cancel);
      expect(onCancel).toHaveBeenCalledTimes(1);
    });

    it("shows the count once writing", () => {
      render(
        <BulkJobProgressBlockUI
          state={makeState({
            phase: "writing",
            recordsProcessed: 400,
            totalRecords: 1200,
          })}
          cancelling={false}
          onCancel={() => {}}
        />
      );
      expect(screen.getByText("400 / 1,200 records")).toBeInTheDocument();
    });

    it("has no axe violations while computing", async () => {
      const { container } = render(
        <BulkJobProgressBlockUI
          state={makeState({ phase: "computing" })}
          cancelling={false}
          onCancel={() => {}}
        />
      );
      await expectNoAxeViolations(container);
    });

    it("enters computing from an update or the snapshot, with its total", () => {
      const next = bulkJobProgressReducer(makeState({ totalRecords: 100 }), {
        kind: "phase",
        phase: "computing",
        totalRecords: 98,
      });
      expect(next).toMatchObject({ phase: "computing", totalRecords: 98 });
    });

    it("moves to writing on the first batch", () => {
      const next = bulkJobProgressReducer(makeState({ phase: "computing" }), {
        kind: "batch",
        recordsProcessed: 50,
        totalRecords: 98,
        batchDurationMs: 10,
      });
      expect(next).toMatchObject({ phase: "writing", recordsProcessed: 50 });
    });

    it("ignores a late computing update after a batch", () => {
      const state = makeState({ phase: "writing", batchCount: 1 });
      expect(
        bulkJobProgressReducer(state, { kind: "phase", phase: "computing" })
      ).toBe(state);
    });

    it("leaves a paged job's phase empty on a batch", () => {
      const next = bulkJobProgressReducer(makeState(), {
        kind: "batch",
        recordsProcessed: 10,
        totalRecords: 100,
        batchDurationMs: 10,
      });
      expect(next.phase).toBeNull();
    });
  });
});
