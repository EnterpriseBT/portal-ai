import { jest } from "@jest/globals";

// #279 — in-flight tool step tracking in usePortalStream.
//
// `tool_call` opens a step, `tool_call_end` closes it by id, and every
// terminal path clears the set. The active step is the LAST element: a turn
// can have several tools open at once, the newest is what the user is shown,
// and closing it must fall back to the next still-open step rather than
// blanking the indicator.
//
// The pre-existing portal-stream test covers only the pure `streamingBlockFor`
// mapper, so driving the hook's listeners needs a capturable EventSource.

import {
  MockEventSource,
  installMockEventSource,
} from "./__mocks__/mock-event-source";

installMockEventSource();

const mockConnect = jest.fn<(path: string) => Promise<MockEventSource>>();

jest.unstable_mockModule("../api/sse.api", () => ({
  sse: { create: () => mockConnect },
}));

const { renderHook, act, waitFor } = await import("./test-utils");
const { usePortalStream, CANCEL_SETTLE_TIMEOUT_MS } =
  await import("../utils/portal-stream.util");

const PORTAL_ID = "portal-1";

const call = (toolCallId: string, toolName: string) => ({
  type: "tool_call",
  toolCallId,
  toolName,
});

const callEnd = (toolCallId: string, toolName: string) => ({
  type: "tool_call_end",
  toolCallId,
  toolName,
});

describe("usePortalStream — tool step tracking (#279)", () => {
  beforeEach(() => {
    MockEventSource.reset();
    mockConnect.mockImplementation(
      async (path: string) => new MockEventSource(`https://api.test.com${path}`)
    );
  });

  /** Render the hook and open the stream, returning the harness + the ES. */
  const startStream = async () => {
    const harness = renderHook(() => usePortalStream());
    await act(async () => {
      await harness.result.current[1].send(PORTAL_ID);
    });
    await waitFor(() => {
      expect(MockEventSource.lastInstance).not.toBeNull();
    });
    return { harness, es: MockEventSource.lastInstance! };
  };

  /** Last element — apps/web targets ES2020, so `Array.prototype.at` is not
   *  available to the type checker. */
  const last = <T>(items: T[]): T | undefined => items[items.length - 1];

  it("starts with no open steps", async () => {
    const { harness } = await startStream();
    expect(harness.result.current[0].toolSteps).toEqual([]);
  });

  it("opens a step on tool_call with the tool name and a start time", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));

    const open = harness.result.current[0].toolSteps;
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      toolCallId: "tc-1",
      toolName: "sql_query",
    });
    expect(typeof open[0]!.startedAt).toBe("number");
    expect(open[0]!.startedAt).toBeGreaterThan(0);
  });

  it("keeps the most recently started step last", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() => es.__emit("tool_call", call("tc-2", "visualize_d3")));

    const open = harness.result.current[0].toolSteps;
    expect(open.map((s) => s.toolCallId)).toEqual(["tc-1", "tc-2"]);
    expect(last(open)!.toolName).toBe("visualize_d3");
  });

  it("falls back to the next open step when the newest closes", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() => es.__emit("tool_call", call("tc-2", "visualize_d3")));
    act(() => es.__emit("tool_call_end", callEnd("tc-2", "visualize_d3")));

    const open = harness.result.current[0].toolSteps;
    expect(open).toHaveLength(1);
    expect(last(open)!.toolName).toBe("sql_query");
  });

  it("closes a step on tool_call_end", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "hypothesis_test")));
    act(() => es.__emit("tool_call_end", callEnd("tc-1", "hypothesis_test")));

    expect(harness.result.current[0].toolSteps).toEqual([]);
  });

  it("ignores tool_call_end for an unknown id", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() => es.__emit("tool_call_end", callEnd("tc-999", "sql_query")));

    expect(harness.result.current[0].toolSteps).toHaveLength(1);
  });

  it("does not duplicate a step when the same id opens twice", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));

    expect(harness.result.current[0].toolSteps).toHaveLength(1);
  });

  // Four independent terminal paths. Nothing may outlive a turn — a lingering
  // step would leave the indicator naming a tool that already stopped.
  it("clears open steps on done", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() =>
      es.__emit("done", {
        type: "done",
        portalId: PORTAL_ID,
        messageId: "m-1",
      })
    );

    expect(harness.result.current[0].toolSteps).toEqual([]);
  });

  it("keeps done's model on the finished turn, for its label (#1180)", async () => {
    const { harness, es } = await startStream();
    const model = {
      modelId: "claude-sonnet-4-6",
      displayName: "Claude Sonnet 4.6",
      account: "platform",
    };

    act(() => es.__emit("delta", { type: "delta", content: "Hi" }));
    act(() =>
      es.__emit("done", {
        type: "done",
        portalId: PORTAL_ID,
        messageId: "m-1",
        model,
      })
    );

    const finished = harness.result.current[0].localMessages.at(-1)!;
    expect(finished).toMatchObject({ id: "m-1", role: "assistant", model });
  });

  it("clears open steps on stream_error", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() =>
      es.__emit("stream_error", { type: "stream_error", message: "boom" })
    );

    expect(harness.result.current[0].toolSteps).toEqual([]);
    expect(harness.result.current[0].streamError).toBe("boom");
  });

  it("clears open steps on connection loss", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() => es.__emitError());

    expect(harness.result.current[0].toolSteps).toEqual([]);
  });

  it("clears open steps on cancel", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "visualize_d3")));
    act(() => {
      void harness.result.current[1].cancel();
    });

    expect(harness.result.current[0].toolSteps).toEqual([]);
  });

  it("starts a fresh turn with no steps carried over", async () => {
    const { harness, es } = await startStream();

    act(() => es.__emit("tool_call", call("tc-1", "sql_query")));
    act(() => {
      void harness.result.current[1].cancel();
    });

    await act(async () => {
      await harness.result.current[1].send(PORTAL_ID);
    });

    expect(harness.result.current[0].toolSteps).toEqual([]);
  });

  // #1036: the caller learns which tools the turn ran, so it can refresh what
  // they changed (a station's views after curated_view_attach), however the
  // turn ended.
  describe("onTurnEnd (#1036)", () => {
    // What the server sends for every tool. A scalar-result tool such as
    // curated_view_attach sends no `tool_result` at all, so the tool names
    // must come from here (the #1036 smoke walk found the header never
    // refreshing because they didn't).
    const result = (toolName: string) => ({
      type: "tool_call_end",
      toolCallId: `tc-${toolName}`,
      toolName,
    });

    type TurnEnd = (turn: { toolNames: ReadonlySet<string> }) => void;
    const reported = (fn: jest.Mock<TurnEnd>, call = 0) => [
      ...fn.mock.calls[call]![0].toolNames,
    ];

    const startTurn = async () => {
      const onTurnEnd = jest.fn<TurnEnd>();
      const harness = renderHook(() => usePortalStream(undefined, onTurnEnd));
      await act(async () => {
        await harness.result.current[1].send(PORTAL_ID);
      });
      const es = MockEventSource.lastInstance!;
      act(() => es.__emit("tool_call_end", result("curated_view_attach")));
      return { harness, es, onTurnEnd };
    };

    it("reports the turn's tools after a stream error", async () => {
      const { es, onTurnEnd } = await startTurn();
      act(() =>
        es.__emit("stream_error", { type: "stream_error", message: "boom" })
      );
      expect(onTurnEnd).toHaveBeenCalledTimes(1);
      expect(reported(onTurnEnd)).toEqual(["curated_view_attach"]);
    });

    it("reports the turn's tools after a lost connection", async () => {
      const { es, onTurnEnd } = await startTurn();
      act(() => es.__emitError());
      expect(onTurnEnd).toHaveBeenCalledTimes(1);
      expect(reported(onTurnEnd)).toEqual(["curated_view_attach"]);
    });

    it("reports the turn's tools after a cancel, once", async () => {
      const { harness, onTurnEnd } = await startTurn();
      act(() => {
        void harness.result.current[1].cancel();
      });
      act(() => {
        void harness.result.current[1].cancel();
      });
      expect(onTurnEnd).toHaveBeenCalledTimes(1);
      expect(reported(onTurnEnd)).toEqual(["curated_view_attach"]);
    });

    it("reports on done alongside onDone, and resets per send", async () => {
      const onDone = jest.fn<(clear: () => void) => void>();
      const onTurnEnd = jest.fn<TurnEnd>();
      const harness = renderHook(() => usePortalStream(onDone, onTurnEnd));

      await act(async () => {
        await harness.result.current[1].send(PORTAL_ID);
      });
      const first = MockEventSource.lastInstance!;
      act(() => first.__emit("tool_call_end", result("curated_view_attach")));
      act(() => first.__emit("tool_call_end", result("sql_query")));
      act(() => first.__emit("done", { type: "done", messageId: "m-1" }));

      expect(onDone).toHaveBeenCalledTimes(1);
      expect(onTurnEnd).toHaveBeenCalledTimes(1);
      expect(reported(onTurnEnd).sort()).toEqual([
        "curated_view_attach",
        "sql_query",
      ]);

      await act(async () => {
        await harness.result.current[1].send(PORTAL_ID);
      });
      const second = MockEventSource.lastInstance!;
      act(() => second.__emit("done", { type: "done", messageId: "m-2" }));

      expect(onTurnEnd).toHaveBeenCalledTimes(2);
      expect(reported(onTurnEnd, 1)).toEqual([]);
    });

    it("also counts a tool whose result arrives without a tool_call_end", async () => {
      // A job's completion result (transform_entity_records) is sent as a
      // bare tool_result.
      const onTurnEnd = jest.fn<TurnEnd>();
      const harness = renderHook(() => usePortalStream(undefined, onTurnEnd));
      await act(async () => {
        await harness.result.current[1].send(PORTAL_ID);
      });
      const es = MockEventSource.lastInstance!;
      act(() =>
        es.__emit("tool_result", {
          type: "tool_result",
          toolName: "transform_entity_records",
          result: { success: true },
        })
      );
      act(() => es.__emit("done", { type: "done", messageId: "m-1" }));
      expect(reported(onTurnEnd)).toEqual(["transform_entity_records"]);
    });
  });
});

// #1244: Cancel asks the server to stop the turn and keeps listening, so the
// partial answer it saved arrives in order; it falls back to closing locally.
describe("usePortalStream — cancelling a turn (#1244)", () => {
  type RequestCancel = (portalId: string) => Promise<unknown>;

  beforeEach(() => {
    MockEventSource.reset();
    mockConnect.mockImplementation(
      async (path: string) => new MockEventSource(`https://api.test.com${path}`)
    );
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  const start = async (requestCancel: jest.Mock<RequestCancel>) => {
    const onDone = jest.fn<(clear: () => void) => void>();
    const harness = renderHook(() =>
      usePortalStream(onDone, undefined, requestCancel)
    );
    await act(async () => {
      await harness.result.current[1].send(PORTAL_ID);
    });
    const es = MockEventSource.lastInstance!;
    act(() => es.__emit("delta", { type: "delta", content: "Checking" }));
    return { harness, es, onDone };
  };

  it("requests the cancel and keeps the stream open, marked cancelling", async () => {
    const requestCancel = jest
      .fn<RequestCancel>()
      .mockResolvedValue({ messageId: "u1" });
    const { harness, es } = await start(requestCancel);

    await act(async () => {
      void harness.result.current[1].cancel();
    });

    expect(requestCancel).toHaveBeenCalledWith(PORTAL_ID);
    expect(es.close).not.toHaveBeenCalled();
    expect(harness.result.current[0].isStreaming).toBe(true);
    expect(harness.result.current[0].isCancelling).toBe(true);
  });

  it("finalises the turn on turn_cancelled, with the partial answer and the notice", async () => {
    const requestCancel = jest.fn<RequestCancel>().mockResolvedValue({});
    const { harness, es, onDone } = await start(requestCancel);
    let settled = false;

    await act(async () => {
      void harness.result.current[1].cancel().then(() => {
        settled = true;
      });
    });
    await act(async () => {
      es.__emit("turn_cancelled", {
        type: "turn_cancelled",
        portalId: PORTAL_ID,
        messageId: "msg-c",
        model: {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          account: "platform",
        },
      });
    });

    const state = harness.result.current[0];
    // #1180: labelled live, as it will be once reloaded.
    expect(state.localMessages[0]!.model?.displayName).toBe(
      "Claude Sonnet 4.6"
    );
    expect(state.isStreaming).toBe(false);
    expect(state.isCancelling).toBe(false);
    expect(es.close).toHaveBeenCalled();
    expect(state.localMessages).toHaveLength(1);
    expect(state.localMessages[0]!.id).toBe("msg-c");
    expect(state.localMessages[0]!.blocks.map((b) => b.type)).toEqual([
      "text",
      "turn-cancelled",
    ]);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(settled).toBe(true);
  });

  it("closes locally and refetches when the server has nothing to cancel", async () => {
    const requestCancel = jest
      .fn<RequestCancel>()
      .mockRejectedValue(
        Object.assign(new Error("gone"), { code: "PORTAL_TURN_NOT_RUNNING" })
      );
    const { harness, es, onDone } = await start(requestCancel);

    await act(async () => {
      await harness.result.current[1].cancel();
    });

    expect(es.close).toHaveBeenCalled();
    expect(harness.result.current[0].isStreaming).toBe(false);
    expect(harness.result.current[0].isCancelling).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("keeps the stream when the cancel couldn't be recorded, and rejects with the error", async () => {
    // #1244 smoke walk: with Redis down the cancel answers 503 and the turn
    // runs on. Closing blanked the answer and no refetch ever came.
    const failure = Object.assign(
      new Error("The answer couldn't be cancelled right now."),
      { code: "PORTAL_TURN_CANCEL_UNAVAILABLE" }
    );
    const requestCancel = jest.fn<RequestCancel>().mockRejectedValue(failure);
    const { harness, es, onDone } = await start(requestCancel);
    let rejected: unknown;

    await act(async () => {
      await harness.result.current[1].cancel().catch((err) => {
        rejected = err;
      });
    });

    expect(rejected).toBe(failure);
    expect(es.close).not.toHaveBeenCalled();
    expect(harness.result.current[0].isStreaming).toBe(true);
    expect(harness.result.current[0].isCancelling).toBe(false);
    expect(onDone).not.toHaveBeenCalled();

    // The turn goes on streaming and ends as it would have.
    act(() => es.__emit("delta", { type: "delta", content: " more" }));
    await act(async () => {
      es.__emit("done", { type: "done", messageId: "m-1" });
    });
    expect(harness.result.current[0].isStreaming).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("lets the user cancel again after a cancel that failed", async () => {
    const requestCancel = jest
      .fn<RequestCancel>()
      .mockRejectedValueOnce(
        Object.assign(new Error("down"), {
          code: "PORTAL_TURN_CANCEL_UNAVAILABLE",
        })
      )
      .mockResolvedValueOnce({});
    const { harness } = await start(requestCancel);

    await act(async () => {
      await harness.result.current[1].cancel().catch(() => {});
    });
    await act(async () => {
      void harness.result.current[1].cancel();
    });

    expect(requestCancel).toHaveBeenCalledTimes(2);
    expect(harness.result.current[0].isCancelling).toBe(true);
  });

  it("closes locally and refetches when no end arrives in time", async () => {
    const requestCancel = jest.fn<RequestCancel>().mockResolvedValue({});
    const { harness, es, onDone } = await start(requestCancel);
    jest.useFakeTimers();

    await act(async () => {
      void harness.result.current[1].cancel();
    });
    expect(es.close).not.toHaveBeenCalled();
    await act(async () => {
      jest.advanceTimersByTime(CANCEL_SETTLE_TIMEOUT_MS);
    });

    expect(es.close).toHaveBeenCalled();
    expect(harness.result.current[0].isStreaming).toBe(false);
    expect(harness.result.current[0].isCancelling).toBe(false);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("asks the server once when cancel is pressed twice", async () => {
    const requestCancel = jest.fn<RequestCancel>().mockResolvedValue({});
    const { harness } = await start(requestCancel);

    await act(async () => {
      void harness.result.current[1].cancel();
      void harness.result.current[1].cancel();
    });

    expect(requestCancel).toHaveBeenCalledTimes(1);
  });
});
