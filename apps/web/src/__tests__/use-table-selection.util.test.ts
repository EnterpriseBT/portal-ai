import { describe, it, expect } from "@jest/globals";
import { act, renderHook } from "@testing-library/react";

import { useTableSelection } from "../utils/use-table-selection.util";

const pick = (ids: string[]) => ({
  selectedIds: new Set(ids),
  allMatching: false,
});

describe("useTableSelection (#1304)", () => {
  it("starts empty and sends the selected ids", () => {
    const { result } = renderHook(() => useTableSelection("k"));
    expect(result.current.count()).toBe(0);
    act(() => result.current.selection.onChange(pick(["b", "a"])));
    expect(result.current.count()).toBe(2);
    expect(result.current.toBulkSelection({ search: "x" })).toEqual({
      kind: "ids",
      ids: ["b", "a"],
    });
  });

  it("all matching sends the list's filter and counts the total", () => {
    const { result } = renderHook(() => useTableSelection("k"));
    act(() => result.current.selectAllMatching());
    expect(result.current.count(12_408)).toBe(12_408);
    expect(
      result.current.toBulkSelection({ search: "acme", filters: "e30=" })
    ).toEqual({ kind: "filter", search: "acme", filters: "e30=" });
  });

  it("clears when the list's search, filter or scope changes", () => {
    const { result, rerender } = renderHook(({ k }) => useTableSelection(k), {
      initialProps: { k: "search=a" },
    });
    act(() => result.current.selection.onChange(pick(["a"])));
    rerender({ k: "search=a" });
    expect(result.current.count()).toBe(1);
    rerender({ k: "search=b" });
    expect(result.current.count()).toBe(0);
  });

  it("clears on request, as after an action starts", () => {
    const { result } = renderHook(() => useTableSelection("k"));
    act(() => result.current.selectAllMatching());
    act(() => result.current.clear());
    expect(result.current.allMatching).toBe(false);
    expect(result.current.count(10)).toBe(0);
  });

  it("is over the cap past 500 ids, never when all matching", () => {
    const { result } = renderHook(() => useTableSelection("k"));
    act(() =>
      result.current.selection.onChange(
        pick(Array.from({ length: 501 }, (_, i) => `id${i}`))
      )
    );
    expect(result.current.overCap).toBe(true);
    act(() => result.current.selectAllMatching());
    expect(result.current.overCap).toBe(false);
  });
});
