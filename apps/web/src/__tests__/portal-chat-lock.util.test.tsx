/**
 * #845: the portal-events stream ends with `access-revoked` once the caller
 * can no longer read the portal. The hook closes its EventSource then, rather
 * than letting it reconnect into a 404.
 */
import React from "react";
import { jest } from "@jest/globals";

class FakeEventSource {
  onmessage: ((e: { data: string }) => void) | null = null;
  listeners = new Map<string, () => void>();
  close = jest.fn();
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, fn);
  }
}
let source: FakeEventSource;

jest.unstable_mockModule("../api/sse.api", () => ({
  sse: {
    create: () => async () => {
      source = new FakeEventSource();
      return source;
    },
  },
}));
jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { portals: { runningJobs: () => ({ data: { jobs: [] } }) } },
  queryKeys: {
    portals: {
      root: ["portals"],
      runningJobs: (id: string) => ["portals", "runningJobs", id],
    },
  },
}));

const { renderHook, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } =
  await import("@tanstack/react-query");
const { usePortalChatLock } = await import("../utils/portal-chat-lock.util");

let client: InstanceType<typeof QueryClient>;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={client}>{children}</QueryClientProvider>
);
beforeEach(() => {
  client = new QueryClient();
});

describe("usePortalChatLock", () => {
  it("closes the stream on access-revoked", async () => {
    renderHook(() => usePortalChatLock("p-1"), { wrapper });
    await waitFor(() =>
      expect(source?.listeners.has("access-revoked")).toBe(true)
    );
    source.listeners.get("access-revoked")!();
    expect(source.close).toHaveBeenCalled();
  });

  // #1422: a transform's report is a message the job posts when it ends,
  // often after the turn that started it, so the portal refreshes for it.
  it("refreshes the portal's messages when a transform ends", async () => {
    const spy = jest.spyOn(client, "invalidateQueries");
    renderHook(() => usePortalChatLock("p-1"), { wrapper });
    await waitFor(() => expect(source?.onmessage).not.toBeNull());
    source.onmessage!({
      data: JSON.stringify({ type: "bulk_job_terminal", jobId: "j-1" }),
    });
    expect(spy).toHaveBeenCalledWith({
      queryKey: ["portals", "get", "p-1"],
    });
    expect(spy).toHaveBeenCalledWith({
      queryKey: ["portals", "runningJobs", "p-1"],
    });
  });

  it("doesn't refresh the messages when a transform starts", async () => {
    const spy = jest.spyOn(client, "invalidateQueries");
    renderHook(() => usePortalChatLock("p-1"), { wrapper });
    await waitFor(() => expect(source?.onmessage).not.toBeNull());
    source.onmessage!({
      data: JSON.stringify({ type: "bulk_job_started", jobId: "j-1" }),
    });
    expect(spy).not.toHaveBeenCalledWith({
      queryKey: ["portals", "get", "p-1"],
    });
  });
});
