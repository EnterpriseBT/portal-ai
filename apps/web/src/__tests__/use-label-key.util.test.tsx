import { act, renderHook } from "@testing-library/react";

import { nextFollowing, useLabelKey } from "../utils/use-label-key.util";

describe("nextFollowing", () => {
  it("stops following when the user types a key", () => {
    expect(nextFollowing(true, { type: "keyEdited", key: "my_key" })).toBe(
      false
    );
  });

  it("follows again when the user clears the key", () => {
    expect(nextFollowing(false, { type: "keyEdited", key: "" })).toBe(true);
  });

  it("follows after a reset of a create form", () => {
    expect(nextFollowing(false, { type: "reset", locked: false })).toBe(true);
  });

  it("never follows after a reset of an edit form", () => {
    expect(nextFollowing(true, { type: "reset", locked: true })).toBe(false);
  });
});

describe("useLabelKey", () => {
  it("derives the key from each label while following", () => {
    const { result } = renderHook(() => useLabelKey({ resetToken: true }));
    expect(result.current.following).toBe(true);
    expect(result.current.keyForLabel("Customer Orders")).toBe(
      "customer_orders"
    );
    expect(result.current.keyForLabel("2024 Sales")).toBe("f_2024_sales");
  });

  it("stops deriving once the user edits the key", () => {
    const { result } = renderHook(() => useLabelKey({ resetToken: true }));
    act(() => result.current.keyEdited("my_key"));
    expect(result.current.following).toBe(false);
    expect(result.current.keyForLabel("Customer Orders")).toBeUndefined();
  });

  it("derives again at the next label change after the key is cleared", () => {
    const { result } = renderHook(() => useLabelKey({ resetToken: true }));
    act(() => result.current.keyEdited("my_key"));
    act(() => result.current.keyEdited(""));
    expect(result.current.following).toBe(true);
    expect(result.current.keyForLabel("Orders")).toBe("orders");
  });

  it("follows again when the reset token changes", () => {
    const { result, rerender } = renderHook(
      ({ token }) => useLabelKey({ resetToken: token }),
      { initialProps: { token: 1 } }
    );
    act(() => result.current.keyEdited("my_key"));
    expect(result.current.following).toBe(false);
    rerender({ token: 2 });
    expect(result.current.following).toBe(true);
    expect(result.current.keyForLabel("Orders")).toBe("orders");
  });

  it("never derives when locked for editing", () => {
    const { result } = renderHook(() =>
      useLabelKey({ resetToken: true, locked: true })
    );
    expect(result.current.following).toBe(false);
    expect(result.current.keyForLabel("Orders")).toBeUndefined();
    act(() => result.current.keyEdited(""));
    expect(result.current.keyForLabel("Orders")).toBeUndefined();
  });

  it("uses the form's own derivation when given one", () => {
    const { result } = renderHook(() =>
      useLabelKey({ resetToken: true, derive: (label) => `${label}_x` })
    );
    expect(result.current.keyForLabel("a")).toBe("a_x");
  });

  it("sees a key edit made in the same event as a label change", () => {
    const { result } = renderHook(() => useLabelKey({ resetToken: true }));
    let derived: string | undefined = "unset";
    act(() => {
      result.current.keyEdited("my_key");
      derived = result.current.keyForLabel("Orders");
    });
    expect(derived).toBeUndefined();
  });
});
