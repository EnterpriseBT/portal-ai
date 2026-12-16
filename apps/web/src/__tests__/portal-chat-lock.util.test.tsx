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
    portals: { runningJobs: (id: string) => ["portals", "runningJobs", id] },
  },
}));

const { renderHook, waitFor } = await import("@testing-library/react");
const { QueryClient, QueryClientProvider } =
  await import("@tanstack/react-query");
const { usePortalChatLock } = await import("../utils/portal-chat-lock.util");

const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>
    {children}
  </QueryClientProvider>
);

describe("usePortalChatLock", () => {
  it("closes the stream on access-revoked", async () => {
    renderHook(() => usePortalChatLock("p-1"), { wrapper });
    await waitFor(() =>
      expect(source?.listeners.has("access-revoked")).toBe(true)
    );
    source.listeners.get("access-revoked")!();
    expect(source.close).toHaveBeenCalled();
  });
});
