/**
 * #1079: the dashboard's start box starts portals through the shell's one
 * launcher, with its first question. Its errors are its own: they never reach
 * the chooser dialog and never toast.
 */
import { jest } from "@jest/globals";

import type { PortalLauncher } from "../utils/use-portal-launcher.util";

type MutateOptions = {
  toast?: unknown;
  invalidate?: unknown;
  onSuccess?: (data: unknown) => void;
};

let mockCreateError: { message: string; code: string } | null;
// The launcher creates through `mutateAsync`; each call's promise is settled
// by the test.
let mockSettle: {
  resolve: (data: unknown) => void;
  reject: (e: unknown) => void;
};
const mockMutate =
  jest.fn<(body: unknown, options: MutateOptions) => Promise<unknown>>();
const mockReset = jest.fn();
// #1139: the start box's send into an existing portal.
let mockSendError: { message: string; code: string } | null;
let mockSendPending: boolean;
let mockSendSettle: {
  resolve: (data: unknown) => void;
  reject: (e: unknown) => void;
};
const mockSend =
  jest.fn<(vars: unknown, options: MutateOptions) => Promise<unknown>>();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    stations: {
      get: () => ({ data: undefined, isPending: false, error: null }),
      list: () => ({
        data: { stations: [], total: 0 },
        isPending: false,
        isLoading: false,
      }),
    },
    portals: {
      list: () => ({ data: { portals: [] }, isPending: false }),
      create: () => ({
        mutateAsync: mockMutate,
        reset: mockReset,
        isPending: false,
        error: mockCreateError,
      }),
      sendMessageTo: () => ({
        mutateAsync: mockSend,
        isPending: mockSendPending,
        error: mockSendError,
      }),
    },
  },
  queryKeys: {
    portals: { root: ["portals"] },
    stations: { root: ["stations"] },
  },
}));

jest.unstable_mockModule("../utils/use-create-gate.util", () => ({
  useCreateGate: () => ({ kind: "allow" }),
}));

const { act, render, waitFor } = await import("./test-utils");
const { usePortalLauncher } = await import("../utils/use-portal-launcher.util");
const { hasPendingFirstTurn } =
  await import("../utils/portal-initial-message.util");

let launcher!: PortalLauncher;
const capture = (value: PortalLauncher) => {
  launcher = value;
};
const Probe = ({ onValue = capture }: { onValue?: typeof capture }) => {
  onValue(usePortalLauncher());
  return null;
};

const lastCall = () => {
  const [body, options] = mockMutate.mock.calls.at(-1)!;
  return { body, options };
};

beforeEach(() => {
  mockCreateError = null;
  mockMutate.mockReset();
  mockMutate.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        mockSettle = { resolve, reject };
      })
  );
  mockReset.mockReset();
  mockSendError = null;
  mockSendPending = false;
  mockSend.mockReset();
  mockSend.mockImplementation(
    () =>
      new Promise((resolve, reject) => {
        mockSendSettle = { resolve, reject };
      })
  );
  sessionStorage.clear();
});

describe("usePortalLauncher startBox (#1079)", () => {
  it("creates the portal with its first question and refreshes portals and station lists", () => {
    render(<Probe />);
    act(() =>
      launcher.startBox.onStart({
        stationId: "s1",
        initialMessage: "Top accounts",
      })
    );
    const { body, options } = lastCall();
    expect(body).toEqual({ stationId: "s1", initialMessage: "Top accounts" });
    // #1080: the new portal is the caller's last portal in its station, so
    // the dashboard's favorite station cards refresh even when the caller
    // leaves before the portal page records its open.
    expect(options.invalidate).toEqual([["portals"], ["stations", "list"]]);
    // The box shows its own failure; it never toasts.
    expect(options.toast).toBeUndefined();
  });

  it("opens the portal to answer an admitted question", async () => {
    const { router } = render(<Probe />);
    act(() =>
      launcher.startBox.onStart({
        stationId: "s1",
        initialMessage: "Top accounts",
      })
    );
    act(() =>
      lastCall().options.onSuccess!({
        portal: { id: "p-1" },
        initialMessage: { status: "pending" },
      })
    );
    await waitFor(() =>
      expect(router.history.location.pathname).toBe("/portals/p-1")
    );
    expect(router.history.location.state.pendingInitialMessage).toBe(true);
    expect(router.history.location.state.refusedInitialMessage).toBeUndefined();
  });

  it("opens the portal carrying a refused question", async () => {
    const { router } = render(<Probe />);
    act(() =>
      launcher.startBox.onStart({
        stationId: "s1",
        initialMessage: "Top accounts",
      })
    );
    act(() =>
      lastCall().options.onSuccess!({
        portal: { id: "p-2" },
        initialMessage: {
          status: "refused",
          code: "AGENT_TURN_LIMITED",
          message:
            "You're sending messages too quickly. Try again in a moment.",
          retryAfterSeconds: 30,
        },
      })
    );
    await waitFor(() =>
      expect(router.history.location.pathname).toBe("/portals/p-2")
    );
    expect(router.history.location.state.refusedInitialMessage).toEqual({
      prompt: "Top accounts",
      message: "You're sending messages too quickly. Try again in a moment.",
    });
  });

  // #1137 adversarial walk: Back pressed before the create answered. The
  // mark is written from the request's promise, so it lands even though the
  // box is gone, and the portal answers its question when it's next opened.
  it("remembers an admitted question for its portal, even after the caller leaves", async () => {
    const { unmount } = render(<Probe />);
    act(() =>
      launcher.startBox.onStart({
        stationId: "s1",
        initialMessage: "Top accounts",
      })
    );
    unmount();
    await act(async () =>
      mockSettle.resolve({
        portal: { id: "p-9" },
        initialMessage: { status: "pending" },
      })
    );
    expect(hasPendingFirstTurn("p-9")).toBe(true);
  });

  it("remembers nothing for a refused question or a failed start", async () => {
    render(<Probe />);
    act(() =>
      launcher.startBox.onStart({ stationId: "s1", initialMessage: "One" })
    );
    await act(async () =>
      mockSettle.resolve({
        portal: { id: "p-10" },
        initialMessage: {
          status: "refused",
          code: "AGENT_TURN_LIMITED",
          message: "Limit",
          retryAfterSeconds: 30,
        },
      })
    );
    act(() =>
      launcher.startBox.onStart({ stationId: "s1", initialMessage: "Two" })
    );
    await act(async () => mockSettle.reject(new Error("boom")));
    expect(hasPendingFirstTurn("p-10")).toBe(false);
    expect(sessionStorage.length).toBe(0);
  });

  it("keeps a start-box failure in the box, out of the chooser", () => {
    mockCreateError = { message: "Couldn't start", code: "PORTAL_FAILED" };
    const { rerender } = render(<Probe />);
    act(() =>
      launcher.startBox.onStart({
        stationId: "s1",
        initialMessage: "Top accounts",
      })
    );
    rerender(<Probe />);
    expect(launcher.startBox.serverError).toEqual(
      expect.objectContaining({ message: "Couldn't start" })
    );
    expect(launcher.chooser.serverError).toBeNull();
  });

  it("still toasts a failed launch, which the box doesn't show", () => {
    mockCreateError = { message: "Couldn't start", code: "PORTAL_FAILED" };
    const { rerender } = render(<Probe />);
    act(() => launcher.launch("s1"));
    rerender(<Probe />);
    expect(lastCall().options.toast).toEqual({
      error: "Couldn't launch the portal.",
    });
    expect(launcher.startBox.serverError).toBeNull();
  });
});

describe("usePortalLauncher startBox.onSend (#1139)", () => {
  it("sends the question into the portal, then opens it to answer", async () => {
    const { router } = render(<Probe />);
    act(() => launcher.startBox.onSend("p-5", { message: "And by region?" }));
    const [vars, options] = mockSend.mock.calls.at(-1)!;
    expect(vars).toEqual({ portalId: "p-5", message: "And by region?" });
    expect(options.toast).toBeUndefined();
    act(() => options.onSuccess!(undefined));
    await waitFor(() =>
      expect(router.history.location.pathname).toBe("/portals/p-5")
    );
    expect(router.history.location.state.pendingInitialMessage).toBe(true);
    expect(mockMutate).not.toHaveBeenCalled();
  });

  it("remembers the sent question for its portal from the request", async () => {
    const { unmount } = render(<Probe />);
    act(() => launcher.startBox.onSend("p-6", { message: "And by region?" }));
    unmount();
    await act(async () => mockSendSettle.resolve(undefined));
    expect(hasPendingFirstTurn("p-6")).toBe(true);
  });

  it("shows a refused send in the box, remembering nothing", async () => {
    mockSendError = {
      message:
        "This portal is still answering. Wait for the reply, then send again.",
      code: "PORTAL_TURN_IN_PROGRESS",
    };
    render(<Probe />);
    act(() => launcher.startBox.onSend("p-7", { message: "And by region?" }));
    await act(async () => mockSendSettle.reject(new Error("409")));
    expect(launcher.startBox.serverError).toEqual(
      expect.objectContaining({ code: "PORTAL_TURN_IN_PROGRESS" })
    );
    expect(launcher.chooser.serverError).toBeNull();
    expect(hasPendingFirstTurn("p-7")).toBe(false);
  });

  // #1139 code review: a send launches nothing, so the launch controls
  // (which read `pending`) don't say "Launching…" during one.
  it("reports a send in flight as sending, not as a launch", () => {
    mockSendPending = true;
    render(<Probe />);
    expect(launcher.startBox.sending).toBe(true);
    expect(launcher.pending).toBe(false);
  });
});
