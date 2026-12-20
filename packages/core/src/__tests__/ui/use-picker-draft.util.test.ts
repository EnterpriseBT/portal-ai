import { act, renderHook } from "@testing-library/react";
import { jest } from "@jest/globals";

import { usePickerDraft } from "../../ui/use-picker-draft.util";

const INVALID = "invalid";

const toDate = (value: string): Date | null =>
  /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00`) : null;

const pad = (n: number) => String(n).padStart(2, "0");

const toValue = (date: Date | null): string =>
  date === null
    ? ""
    : Number.isNaN(date.getTime())
      ? INVALID
      : `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

const setup = (initial: string) => {
  const onChange = jest.fn<(value: string) => void>();
  const hook = renderHook(
    ({ value }: { value: string }) =>
      usePickerDraft(value, toDate, toValue, onChange, new Date(Number.NaN)),
    { initialProps: { value: initial } }
  );
  return { ...hook, onChange };
};

describe("usePickerDraft (#1398)", () => {
  it("replaces the draft with a value set from outside", () => {
    const { result, rerender } = setup("2025-02-01");
    rerender({ value: "2026-07-09" });
    expect(toValue(result.current.draft)).toBe("2026-07-09");
  });

  it("keeps the draft when the outside value is the one it reported", () => {
    const { result, rerender, onChange } = setup("");
    const partial = new Date(Number.NaN);
    act(() => result.current.handleChange(partial));
    expect(onChange).toHaveBeenLastCalledWith(INVALID);
    rerender({ value: INVALID });
    // The same Invalid Date object, so the sections being typed survive.
    expect(result.current.draft).toBe(partial);
  });

  it("reports an incomplete date as invalid and keeps it as the draft", () => {
    const { result, onChange } = setup("2025-02-01");
    const partial = new Date(Number.NaN);
    act(() => result.current.handleChange(partial));
    expect(onChange).toHaveBeenCalledWith(INVALID);
    expect(result.current.draft).toBe(partial);
  });

  it("doesn't report a date equal to the current value", () => {
    const { result, onChange } = setup("2025-02-01");
    act(() => result.current.handleChange(toDate("2025-02-01")));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("reports clearing as an empty value", () => {
    const { result, onChange } = setup("2025-02-01");
    act(() => result.current.handleChange(null));
    expect(onChange).toHaveBeenCalledWith("");
    expect(result.current.draft).toBeNull();
  });
});
