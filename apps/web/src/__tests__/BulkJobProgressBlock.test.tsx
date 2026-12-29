import { jest } from "@jest/globals";

const { render, screen, fireEvent, expectNoAxeViolations } =
  await import("./test-utils");
const {
  BulkJobProgressBlockUI,
  bulkJobProgressReducer,
  progressActionFromJobEvent,
  terminalActionFromJobEvent,
  jobEventEndsStream,
  waitActionFromJobEvent,
} = await import("../components/BulkJobProgressBlock.component");

type TargetWrites = {
  targetConnectorEntityId: string;
  targetLabel: string;
  matchedBy: "record" | "key" | "column";
  recordsFilled: number;
  recordsAdded: number;
  matchColumn?: string;
  keysUnmatched?: number;
  sampleUnmatchedKeys?: string[];
};

type State = {
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  recordsProcessed: number;
  totalRecords: number;
  failureCount: number;
  droppedCount: number;
  droppedKeys: string[];
  batchDurationMsAvg: number | null;
  batchCount: number;
  phase: "computing" | "writing" | null;
  writesByTarget: TargetWrites[];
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
    writesByTarget: [],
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

// #1444: the block subscribes after the turn ends, so batches written before
// then reach it only as the count stored on the job.
describe("a count stored on the job (#1444)", () => {
  it("reads progressDetail.processed and total from a snapshot or update", () => {
    expect(
      progressActionFromJobEvent({
        status: "active",
        progressDetail: { processed: 400, total: 1500 },
      })
    ).toEqual({ kind: "progress", recordsProcessed: 400, totalRecords: 1500 });
  });

  it("reads nothing from an event without a processed count", () => {
    expect(progressActionFromJobEvent({ status: "active" })).toBeNull();
    expect(
      progressActionFromJobEvent({
        status: "active",
        progressDetail: { phase: "computing", total: 10 },
      })
    ).toBeNull();
  });

  it("seeds the count from the stored progress", () => {
    const next = bulkJobProgressReducer(makeState({ totalRecords: 1500 }), {
      kind: "progress",
      recordsProcessed: 400,
      totalRecords: 1500,
    });
    expect(next.recordsProcessed).toBe(400);
    expect(next.totalRecords).toBe(1500);
  });

  it("never lowers a count it already shows from a stored one", () => {
    const state = makeState({ recordsProcessed: 450, totalRecords: 1500 });
    expect(
      bulkJobProgressReducer(state, {
        kind: "progress",
        recordsProcessed: 400,
      }).recordsProcessed
    ).toBe(450);
  });

  // A retried attempt starts its batches over; its batch events are live.
  it("follows a batch's count down when a retry starts over", () => {
    const state = makeState({ recordsProcessed: 2000, totalRecords: 3000 });
    expect(
      bulkJobProgressReducer(state, {
        kind: "batch",
        recordsProcessed: 1000,
        totalRecords: 3000,
        batchDurationMs: 10,
      }).recordsProcessed
    ).toBe(1000);
  });

  it("keeps advancing on the batches after it", () => {
    const seeded = bulkJobProgressReducer(makeState(), {
      kind: "progress",
      recordsProcessed: 400,
      totalRecords: 1500,
    });
    const next = bulkJobProgressReducer(seeded, {
      kind: "batch",
      recordsProcessed: 450,
      totalRecords: 1500,
      batchDurationMs: 10,
    });
    expect(next.recordsProcessed).toBe(450);
  });

  it("shows the seeded count in the block", () => {
    render(
      <BulkJobProgressBlockUI
        state={makeState({ recordsProcessed: 400, totalRecords: 1500 })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.getByText("400 / 1,500 records")).toBeInTheDocument();
  });
});

describe("per-target filled and added counts (#1422)", () => {
  const summary: TargetWrites = {
    targetConnectorEntityId: "ce-summary",
    targetLabel: "loan_summary",
    matchedBy: "key",
    recordsFilled: 2,
    recordsAdded: 1,
  };
  const source: TargetWrites = {
    targetConnectorEntityId: "ce-loans",
    targetLabel: "loans",
    matchedBy: "record",
    recordsFilled: 3,
    recordsAdded: 0,
  };
  const completed = (writesByTarget: TargetWrites[]) =>
    makeState({
      status: "completed",
      recordsProcessed: 3,
      totalRecords: 3,
      writesByTarget,
    });

  it("keeps the counts from a terminal action, and the previous ones when it has none", () => {
    const next = bulkJobProgressReducer(makeState(), {
      kind: "terminal",
      status: "completed",
      writesByTarget: [summary],
    });
    expect(next.writesByTarget).toEqual([summary]);
    expect(
      bulkJobProgressReducer(next, { kind: "terminal", status: "completed" })
        .writesByTarget
    ).toEqual([summary]);
  });

  it("lists each target's counts once a job that matched by key completes", () => {
    render(
      <BulkJobProgressBlockUI
        state={completed([summary, source])}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    const items = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(items).toEqual([
      "loan_summary: 2 filled, 1 added",
      "loans: 3 filled, 0 added",
    ]);
  });

  it("lists a target filled by a column with the keys that matched none (#1441)", async () => {
    const byColumn: TargetWrites = {
      ...summary,
      matchedBy: "column",
      recordsAdded: 0,
      matchColumn: "loan",
      keysUnmatched: 1,
      sampleUnmatchedKeys: ["L9"],
    };
    const { container } = render(
      <BulkJobProgressBlockUI
        state={completed([
          byColumn,
          {
            ...byColumn,
            targetConnectorEntityId: "ce-2",
            targetLabel: "other",
            keysUnmatched: 3,
          },
          {
            ...byColumn,
            targetConnectorEntityId: "ce-3",
            targetLabel: "all",
            keysUnmatched: 0,
          },
        ])}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.getAllByRole("listitem").map((li) => li.textContent)).toEqual(
      [
        "loan_summary: 2 filled, 1 key matched no record",
        "other: 2 filled, 3 keys matched no record",
        "all: 2 filled",
      ]
    );
    await expectNoAxeViolations(container);
  });

  it("lists nothing for a job that wrote only its source, or one still running", () => {
    const { rerender } = render(
      <BulkJobProgressBlockUI
        state={completed([source])}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.queryByRole("list")).toBeNull();
    rerender(
      <BulkJobProgressBlockUI
        state={makeState({ writesByTarget: [summary] })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.queryByRole("list")).toBeNull();
  });

  it("lists the counts on a cancelled job, which keeps the batches it wrote", () => {
    render(
      <BulkJobProgressBlockUI
        state={{ ...completed([summary]), status: "cancelled" }}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(screen.getByRole("listitem")).toHaveTextContent(
      "loan_summary: 2 filled, 1 added"
    );
  });

  it("turns a terminal job event into a terminal action carrying the counts", () => {
    expect(
      terminalActionFromJobEvent({
        status: "completed",
        result: {
          recordsProcessed: 3,
          recordsFailed: 0,
          writesByTarget: [summary],
        },
      })
    ).toEqual({
      kind: "terminal",
      status: "completed",
      recordsProcessed: 3,
      recordsFailed: 0,
      droppedRecords: undefined,
      droppedKeys: undefined,
      writesByTarget: [summary],
    });
    expect(
      terminalActionFromJobEvent({ status: "active", result: null })
    ).toBeNull();
  });

  // A cancel lands first with no result; the job's counts follow when it
  // stops, so the block keeps listening while the stream says so.
  it("keeps listening after a cancel whose result is pending", () => {
    expect(
      jobEventEndsStream({
        status: "cancelled",
        result: null,
        resultPending: true,
      })
    ).toBe(false);
    expect(
      jobEventEndsStream({
        status: "cancelled",
        result: { recordsProcessed: 8, writesByTarget: [summary] },
      })
    ).toBe(true);
    expect(jobEventEndsStream({ status: "cancelled", result: null })).toBe(
      true
    );
    expect(jobEventEndsStream({ status: "completed" })).toBe(true);
    expect(jobEventEndsStream({ status: "active" })).toBe(false);
  });

  it("shows the counts a cancel's follow-up update carries", () => {
    const cancelledEarly = bulkJobProgressReducer(
      makeState(),
      terminalActionFromJobEvent({
        status: "cancelled",
        result: null,
        resultPending: true,
      })!
    );
    const settled = bulkJobProgressReducer(
      cancelledEarly,
      terminalActionFromJobEvent({
        status: "cancelled",
        result: { recordsProcessed: 8, writesByTarget: [summary] },
      })!
    );
    expect(settled).toMatchObject({
      status: "cancelled",
      recordsProcessed: 8,
      writesByTarget: [summary],
    });
  });

  // Adversarial walk: a 120-character name with no spaces ran past the card.
  it("marks each target's line as long text, so an unbroken name wraps", () => {
    render(
      <BulkJobProgressBlockUI
        state={completed([{ ...summary, targetLabel: "L".repeat(120) }])}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    expect(
      screen
        .getByText(/^L{120}: 2 filled, 1 added$/)
        .closest("[data-long-text]")
    ).not.toBeNull();
  });

  it("has no axe violations with the per-target list", async () => {
    const { container } = render(
      <BulkJobProgressBlockUI
        state={completed([summary])}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });
});

// #1459: a job held back by its organization's limit reads as queued until a
// worker starts it.
describe("queued behind the organization's limit (#1459)", () => {
  it("reads queued from a pending event with a waiting reason, and started from active", () => {
    expect(
      waitActionFromJobEvent({ status: "pending", waitingReason: "org_limit" })
    ).toEqual({ kind: "queued" });
    expect(waitActionFromJobEvent({ status: "pending" })).toBeNull();
    expect(waitActionFromJobEvent({ status: "active" })).toEqual({
      kind: "started",
    });
    expect(waitActionFromJobEvent({ status: "completed" })).toBeNull();
  });

  it("goes from queued to running when the job starts or writes a batch", () => {
    const queued = bulkJobProgressReducer(makeState(), { kind: "queued" });
    expect(queued.status).toBe("queued");
    expect(bulkJobProgressReducer(queued, { kind: "started" }).status).toBe(
      "running"
    );
    expect(
      bulkJobProgressReducer(queued, {
        kind: "batch",
        recordsProcessed: 10,
        totalRecords: 100,
        batchDurationMs: 5,
      }).status
    ).toBe("running");
    // A late queued event never moves a job back once it has written.
    const writing = bulkJobProgressReducer(makeState(), {
      kind: "batch",
      recordsProcessed: 10,
      totalRecords: 100,
      batchDurationMs: 5,
    });
    expect(bulkJobProgressReducer(writing, { kind: "queued" }).status).toBe(
      "running"
    );
  });

  it("shows Queued with when it starts, and keeps Cancel", () => {
    const onCancel = jest.fn();
    const { rerender } = render(
      <BulkJobProgressBlockUI
        state={makeState({ status: "queued" })}
        cancelling={false}
        onCancel={onCancel}
      />
    );
    expect(screen.getByText("Queued")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Starts when your organization's running bulk job finishes."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("Running")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /cancel bulk job/i }));
    expect(onCancel).toHaveBeenCalled();

    rerender(
      <BulkJobProgressBlockUI
        state={makeState({ status: "running" })}
        cancelling={false}
        onCancel={onCancel}
      />
    );
    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.queryByText("Queued")).not.toBeInTheDocument();
  });

  it("has no axe violations while queued", async () => {
    const { container } = render(
      <BulkJobProgressBlockUI
        state={makeState({ status: "queued" })}
        cancelling={false}
        onCancel={() => {}}
      />
    );
    await expectNoAxeViolations(container);
  });
});
