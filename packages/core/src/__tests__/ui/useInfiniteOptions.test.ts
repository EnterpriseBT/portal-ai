import { renderHook, act, waitFor } from "@testing-library/react";
import { jest } from "@jest/globals";

import { useInfiniteOptions } from "../../ui/searchable-select/useInfiniteOptions";

import type {
  FetchPageParams,
  FetchPageResult,
  SelectOption,
} from "../../ui/searchable-select/types";

// ── Helpers ──────────────────────────────────────────────────────────

interface PendingCall {
  params: FetchPageParams;
  resolve: (result: FetchPageResult) => void;
  reject: (err: Error) => void;
}

/** A fetchPage whose answers the test hands out one by one. */
function makeControlledFetch() {
  const calls: PendingCall[] = [];
  const fetchPage = jest.fn(
    (params: FetchPageParams) =>
      new Promise<FetchPageResult>((resolve, reject) => {
        calls.push({ params, resolve, reject });
      })
  );
  return { fetchPage, calls };
}

function items(from: number, to: number): SelectOption[] {
  const out: SelectOption[] = [];
  for (let i = from; i <= to; i++) {
    const label = `Item ${String(i).padStart(3, "0")}`;
    out.push({ value: label, label });
  }
  return out;
}

const MATCHING_19 = [
  { value: "Item 019", label: "Item 019" },
  { value: "Item 119", label: "Item 119" },
];

let observerCallback: IntersectionObserverCallback;
let observeMock: jest.Mock;
let disconnectMock: jest.Mock;
const realObserver = globalThis.IntersectionObserver;

beforeEach(() => {
  observeMock = jest.fn();
  disconnectMock = jest.fn();
  globalThis.IntersectionObserver = jest.fn(
    (cb: IntersectionObserverCallback) => {
      observerCallback = cb;
      return {
        observe: observeMock,
        disconnect: disconnectMock,
        unobserve: jest.fn(),
      };
    }
  ) as unknown as typeof IntersectionObserver;
});

afterEach(() => {
  globalThis.IntersectionObserver = realObserver;
});

function scrollToEnd() {
  observerCallback(
    [{ isIntersecting: true } as IntersectionObserverEntry],
    {} as IntersectionObserver
  );
}

/** Opens the list, answers page 0, and starts loading page 1. */
async function openAndStartNextPage(
  fetchPage: (p: FetchPageParams) => Promise<FetchPageResult>,
  calls: PendingCall[]
) {
  const hook = renderHook(() =>
    useInfiniteOptions({ fetchPage, pageSize: 20, debounceMs: 10 })
  );
  act(() => hook.result.current.setOpen(true));
  await waitFor(() => expect(calls).toHaveLength(1));
  await act(async () => {
    calls[0]!.resolve({ options: items(1, 20), hasMore: true });
  });
  expect(hook.result.current.options).toHaveLength(20);

  act(() => hook.result.current.setSentinelRef(document.createElement("div")));
  act(() => scrollToEnd());
  expect(calls).toHaveLength(2);
  expect(calls[1]!.params).toEqual({ search: "", page: 1, pageSize: 20 });
  expect(hook.result.current.loading).toBe(true);
  return hook;
}

// ── Tests ────────────────────────────────────────────────────────────

describe("useInfiniteOptions", () => {
  it("runs a search typed while a page loads and shows only matching items", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = await openAndStartNextPage(fetchPage, calls);

    act(() => result.current.setInputValue("19"));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]!.params).toEqual({ search: "19", page: 0, pageSize: 20 });

    // The page that was loading answers first, then the search.
    await act(async () => {
      calls[1]!.resolve({ options: items(21, 40), hasMore: true });
    });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      calls[2]!.resolve({ options: MATCHING_19, hasMore: false });
    });

    expect(result.current.options).toEqual(MATCHING_19);
    expect(result.current.loading).toBe(false);
  });

  it("ignores a page answer that arrives after the search's answer", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = await openAndStartNextPage(fetchPage, calls);

    act(() => result.current.setInputValue("19"));
    await waitFor(() => expect(calls).toHaveLength(3));

    await act(async () => {
      calls[2]!.resolve({ options: MATCHING_19, hasMore: true });
    });
    await act(async () => {
      calls[1]!.resolve({ options: items(21, 40), hasMore: true });
    });

    expect(result.current.options).toEqual(MATCHING_19);
    expect(result.current.loading).toBe(false);

    // The next page continues the search, from page 1.
    act(() => scrollToEnd());
    expect(calls).toHaveLength(4);
    expect(calls[3]!.params).toEqual({ search: "19", page: 1, pageSize: 20 });
  });

  it("stays usable after fetchPage fails", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = renderHook(() =>
      useInfiniteOptions({ fetchPage, pageSize: 20, debounceMs: 10 })
    );

    act(() => result.current.setOpen(true));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      calls[0]!.reject(new Error("network down"));
    });

    expect(result.current.loading).toBe(false);
    expect(result.current.options).toEqual([]);

    act(() => result.current.setInputValue("19"));
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => {
      calls[1]!.resolve({ options: MATCHING_19, hasMore: false });
    });

    expect(result.current.options).toEqual(MATCHING_19);
    expect(result.current.loading).toBe(false);
  });

  it("loads page 0 on the next scroll after the first page fails", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = renderHook(() =>
      useInfiniteOptions({ fetchPage, pageSize: 20, debounceMs: 10 })
    );

    act(() => result.current.setOpen(true));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      calls[0]!.reject(new Error("network down"));
    });

    act(() => result.current.setSentinelRef(document.createElement("div")));
    act(() => scrollToEnd());
    expect(calls).toHaveLength(2);
    expect(calls[1]!.params).toEqual({ search: "", page: 0, pageSize: 20 });
    await act(async () => {
      calls[1]!.resolve({ options: items(1, 20), hasMore: true });
    });
    expect(result.current.options).toEqual(items(1, 20));

    act(() => scrollToEnd());
    expect(calls[2]!.params).toEqual({ search: "", page: 1, pageSize: 20 });
  });

  it("loads page 0 of a search on the next scroll after the search fails", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = await openAndStartNextPage(fetchPage, calls);

    act(() => result.current.setInputValue("19"));
    await waitFor(() => expect(calls).toHaveLength(3));
    await act(async () => {
      calls[1]!.resolve({ options: items(21, 40), hasMore: true });
      calls[2]!.reject(new Error("network down"));
    });
    expect(result.current.options).toEqual([]);

    act(() => scrollToEnd());
    expect(calls).toHaveLength(4);
    expect(calls[3]!.params).toEqual({ search: "19", page: 0, pageSize: 20 });
  });

  it("fetches again on reopen when the first open's load failed", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = renderHook(() =>
      useInfiniteOptions({ fetchPage, pageSize: 20, debounceMs: 10 })
    );

    act(() => result.current.setOpen(true));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      calls[0]!.reject(new Error("network down"));
    });

    act(() => result.current.setOpen(false));
    act(() => result.current.setOpen(true));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.params).toEqual({ search: "", page: 0, pageSize: 20 });
    await act(async () => {
      calls[1]!.resolve({ options: items(1, 20), hasMore: true });
    });
    expect(result.current.options).toEqual(items(1, 20));

    // Once a load has succeeded, reopening keeps the list.
    act(() => result.current.setOpen(false));
    act(() => result.current.setOpen(true));
    expect(calls).toHaveLength(2);
  });

  it("keeps pages loaded by scrolling after a failed first open when reopened", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = renderHook(() =>
      useInfiniteOptions({ fetchPage, pageSize: 20, debounceMs: 10 })
    );

    act(() => result.current.setOpen(true));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      calls[0]!.reject(new Error("network down"));
    });

    act(() => result.current.setSentinelRef(document.createElement("div")));
    act(() => scrollToEnd());
    expect(calls[1]!.params).toEqual({ search: "", page: 0, pageSize: 20 });
    await act(async () => {
      calls[1]!.resolve({ options: items(1, 20), hasMore: true });
    });
    act(() => scrollToEnd());
    expect(calls[2]!.params).toEqual({ search: "", page: 1, pageSize: 20 });
    await act(async () => {
      calls[2]!.resolve({ options: items(21, 40), hasMore: true });
    });

    act(() => result.current.setOpen(false));
    act(() => result.current.setOpen(true));
    expect(calls).toHaveLength(3);
    expect(result.current.options).toEqual(items(1, 40));
  });

  it("re-observes a still-visible sentinel once after a failed first page", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = renderHook(() =>
      useInfiniteOptions({ fetchPage, pageSize: 20, debounceMs: 10 })
    );
    const sentinel = document.createElement("div");
    act(() => result.current.setSentinelRef(sentinel));
    expect(observeMock).toHaveBeenCalledTimes(1);

    act(() => result.current.setOpen(true));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      calls[0]!.reject(new Error("network down"));
    });

    // Observing again makes the browser report the visible sentinel anew.
    expect(disconnectMock).toHaveBeenCalled();
    expect(observeMock).toHaveBeenCalledTimes(2);
    expect(observeMock).toHaveBeenLastCalledWith(sentinel);

    // That report loads page 0; if the retry fails too, it isn't repeated.
    act(() => scrollToEnd());
    expect(calls[1]!.params).toEqual({ search: "", page: 0, pageSize: 20 });
    await act(async () => {
      calls[1]!.reject(new Error("still down"));
    });
    expect(observeMock).toHaveBeenCalledTimes(2);
    expect(result.current.loading).toBe(false);
  });

  it("runs the same search text again after that search failed", async () => {
    const { fetchPage, calls } = makeControlledFetch();
    const { result } = renderHook(() =>
      useInfiniteOptions({ fetchPage, pageSize: 20, debounceMs: 10 })
    );

    act(() => result.current.setOpen(true));
    await waitFor(() => expect(calls).toHaveLength(1));
    await act(async () => {
      calls[0]!.resolve({ options: items(1, 20), hasMore: true });
    });

    act(() => result.current.setInputValue("19"));
    await waitFor(() => expect(calls).toHaveLength(2));
    await act(async () => {
      calls[1]!.reject(new Error("network down"));
    });

    // Retyping inside the debounce window ends on the same text.
    act(() => result.current.setInputValue("1"));
    act(() => result.current.setInputValue("19"));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]!.params).toEqual({ search: "19", page: 0, pageSize: 20 });
    await act(async () => {
      calls[2]!.resolve({ options: MATCHING_19, hasMore: false });
    });
    expect(result.current.options).toEqual(MATCHING_19);
  });
});
