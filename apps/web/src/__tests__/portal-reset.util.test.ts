import { jest } from "@jest/globals";

import {
  clearPortalConversation,
  RESET_RETRY_INTERVAL_MS,
} from "../utils/portal-reset.util";

const refusal = (code: string, status = 409) =>
  Object.assign(new Error(code), { code, status });
const inProgress = () => refusal("PORTAL_TURN_IN_PROGRESS");

/** A clock that `sleep` advances, so the deadline is deterministic. */
const fakeClock = () => {
  let t = 0;
  const sleep = jest.fn(async (ms: number) => {
    t += ms;
  });
  return { sleep, now: () => t };
};

describe("clearPortalConversation (#1244)", () => {
  it("clears once and never cancels when no turn is running", async () => {
    const clear = jest.fn(async () => undefined);
    const cancel = jest.fn(async () => undefined);

    await clearPortalConversation({ clear, cancel, ...fakeClock() });

    expect(clear).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("cancels a turn another tab started, then clears once it has ended", async () => {
    const clear = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(inProgress())
      .mockRejectedValueOnce(inProgress())
      .mockResolvedValueOnce(undefined);
    const cancel = jest.fn(async () => ({ messageId: "u1" }));
    const clock = fakeClock();

    await clearPortalConversation({ clear, cancel, ...clock });

    expect(cancel).toHaveBeenCalledTimes(1);
    expect(clear).toHaveBeenCalledTimes(3);
    expect(clock.sleep).toHaveBeenCalledWith(RESET_RETRY_INTERVAL_MS);
    // The cancel goes in before any retry of the clear.
    expect(cancel.mock.invocationCallOrder[0]).toBeLessThan(
      clear.mock.invocationCallOrder[1]
    );
  });

  it("clears when the turn ended before the cancel reached it", async () => {
    const clear = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(inProgress())
      .mockResolvedValueOnce(undefined);
    const cancel = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValue(refusal("PORTAL_TURN_NOT_RUNNING"));

    await clearPortalConversation({ clear, cancel, ...fakeClock() });

    expect(clear).toHaveBeenCalledTimes(2);
  });

  it("rejects with the cancel's error, clearing nothing, when the cancel can't be recorded", async () => {
    const unavailable = refusal("PORTAL_TURN_CANCEL_UNAVAILABLE", 503);
    const clear = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValue(inProgress());
    const cancel = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValue(unavailable);

    await expect(
      clearPortalConversation({ clear, cancel, ...fakeClock() })
    ).rejects.toBe(unavailable);
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it("rejects with any other refusal of the clear without cancelling", async () => {
    const denied = refusal("PERMISSION_DENIED", 403);
    const clear = jest.fn<() => Promise<unknown>>().mockRejectedValue(denied);
    const cancel = jest.fn(async () => undefined);

    await expect(
      clearPortalConversation({ clear, cancel, ...fakeClock() })
    ).rejects.toBe(denied);
    expect(cancel).not.toHaveBeenCalled();
  });

  it("gives up with the refusal when the turn hasn't ended by the deadline", async () => {
    const clear = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValue(inProgress());
    const cancel = jest.fn(async () => ({ messageId: "u1" }));

    await expect(
      clearPortalConversation({
        clear,
        cancel,
        ...fakeClock(),
        timeoutMs: 1000,
        intervalMs: 250,
      })
    ).rejects.toMatchObject({ code: "PORTAL_TURN_IN_PROGRESS" });
    // The first try, then one every 250 ms up to the 1 s deadline.
    expect(clear).toHaveBeenCalledTimes(5);
  });
});
