import { fireEvent, waitFor } from "@testing-library/react";

/**
 * The shared cases every label+key create form passes (#1481): the label
 * comes first and takes the first focus, the key follows each keystroke in
 * the label, stops after a key edit, follows again after the key is cleared,
 * and a reopened form follows again.
 */
export interface KeyFollowsLabelForm {
  /** Render the create form open. Returns a function that opens or closes it. */
  renderOpen: () => (open: boolean) => void;
  label: () => HTMLElement;
  key: () => HTMLElement;
  /** Whether the label takes the dialog's first focus (default true). */
  focusesLabel?: boolean;
  /** The key a form derives for "2024 Café Sales" (default `labelToKey`'s). */
  derivedKey?: string;
}

const value = (el: HTMLElement) => (el as HTMLInputElement).value;

export function itKeepsTheKeyFollowingTheLabel(form: KeyFollowsLabelForm) {
  const derivedKey = form.derivedKey ?? "f_2024_cafe_sales";

  it("puts the label field before the key field", () => {
    form.renderOpen();
    expect(
      form.label().compareDocumentPosition(form.key()) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  if (form.focusesLabel !== false) {
    it("gives the label field the first focus", async () => {
      form.renderOpen();
      await waitFor(() => expect(form.label()).toHaveFocus());
    });
  }

  it("fills in the key on each change to the label", () => {
    form.renderOpen();
    fireEvent.change(form.label(), { target: { value: "2024 Café Sales" } });
    expect(value(form.key())).toBe(derivedKey);
    fireEvent.change(form.label(), { target: { value: "Orders" } });
    expect(value(form.key())).toBe("orders");
  });

  it("leaves an edited key alone, and follows again once it is cleared", () => {
    form.renderOpen();
    fireEvent.change(form.label(), { target: { value: "Orders" } });
    fireEvent.change(form.key(), { target: { value: "my_key" } });
    fireEvent.change(form.label(), { target: { value: "Other Orders" } });
    expect(value(form.key())).toBe("my_key");
    fireEvent.change(form.key(), { target: { value: "" } });
    expect(value(form.key())).toBe("");
    fireEvent.change(form.label(), { target: { value: "New Orders" } });
    expect(value(form.key())).toBe("new_orders");
  });

  it("follows the label again when the form is reopened", async () => {
    const setOpen = form.renderOpen();
    fireEvent.change(form.label(), { target: { value: "Orders" } });
    fireEvent.change(form.key(), { target: { value: "my_key" } });
    setOpen(false);
    setOpen(true);
    await waitFor(() => expect(value(form.key())).toBe(""));
    fireEvent.change(form.label(), { target: { value: "Orders" } });
    expect(value(form.key())).toBe("orders");
  });
}
