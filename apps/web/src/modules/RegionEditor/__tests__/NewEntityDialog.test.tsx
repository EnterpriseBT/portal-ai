import "@testing-library/jest-dom";
import React from "react";
import { jest } from "@jest/globals";
import { render, screen, fireEvent, act } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "../../../__tests__/test-utils";

import { NewEntityDialogUI } from "../NewEntityDialog.component";
import { itKeepsTheKeyFollowingTheLabel } from "../../../__tests__/key-follows-label.util";

function setup(
  overrides: Partial<React.ComponentProps<typeof NewEntityDialogUI>> = {}
) {
  const onClose = jest.fn();
  const onSubmit = jest.fn<(key: string, label: string) => void>();
  const utils = render(
    <NewEntityDialogUI
      open
      onClose={onClose}
      onSubmit={onSubmit}
      existingKeys={["ent_existing"]}
      {...overrides}
    />
  );
  return { ...utils, onClose, onSubmit };
}

describe("NewEntityDialogUI", () => {
  test("renders title, fields, and action buttons when open", () => {
    setup();
    expect(screen.getByText(/create new entity/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/label/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/key/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /cancel/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^create$/i })
    ).toBeInTheDocument();
  });

  test("does not render when open is false", () => {
    render(
      <NewEntityDialogUI
        open={false}
        onClose={jest.fn()}
        onSubmit={jest.fn<(key: string, label: string) => void>()}
        existingKeys={[]}
      />
    );
    expect(screen.queryByText(/create new entity/i)).not.toBeInTheDocument();
  });

  test("auto-derives key from label until the key field is edited", () => {
    setup();
    const labelInput = screen.getByLabelText(/label/i) as HTMLInputElement;
    fireEvent.change(labelInput, { target: { value: "Sales Rep" } });
    const keyInput = screen.getByLabelText(/key/i) as HTMLInputElement;
    expect(keyInput.value).toBe("sales_rep");

    // Once user edits key, further label changes don't overwrite it.
    fireEvent.change(keyInput, { target: { value: "rep" } });
    fireEvent.change(labelInput, { target: { value: "Account Rep" } });
    expect(keyInput.value).toBe("rep");
  });

  test("submits (key, label) on valid input and closes", () => {
    const { onSubmit, onClose } = setup();
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "Order" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
    expect(onSubmit).toHaveBeenCalledWith("order", "Order");
    expect(onClose).toHaveBeenCalled();
  });

  test("blocks submit when key duplicates an existing key", () => {
    const { onSubmit } = setup({ existingKeys: ["order"] });
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "Order" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/already used/i)).toBeInTheDocument();
  });

  test("rejects invalid key format", () => {
    const { onSubmit } = setup();
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "Something" },
    });
    const keyInput = screen.getByLabelText(/key/i);
    fireEvent.change(keyInput, { target: { value: "Has Spaces" } });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText(/lowercase letters, digits, and underscores/i)
    ).toBeInTheDocument();
  });

  test("Cancel closes without calling onSubmit", () => {
    const { onSubmit, onClose } = setup();
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});

describe("NewEntityDialogUI — C2 org-wide key pre-check", () => {
  async function flushMicrotasks() {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }

  test("shows an inline error + blocks submit when the chosen key is already owned by another connector", async () => {
    const onSubmit = jest.fn<(key: string, label: string) => void>();
    const validateKey = jest.fn<
      (key: string) => Promise<{ ok: true } | { ok: false; ownedBy?: string }>
    >(async () => ({ ok: false, ownedBy: "CRM Export" }));

    render(
      <NewEntityDialogUI
        open
        onClose={jest.fn()}
        onSubmit={onSubmit}
        existingKeys={[]}
        validateKey={validateKey}
      />
    );
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "Order" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));

    await flushMicrotasks();
    await flushMicrotasks();

    expect(validateKey).toHaveBeenCalledWith("order");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/already used by CRM Export/i)).toBeInTheDocument();
  });

  test("has no axe violations when open (#793)", async () => {
    const onSubmit = jest.fn<(key: string, label: string) => void>();
    const validateKey = jest.fn<
      (key: string) => Promise<{ ok: true } | { ok: false; ownedBy?: string }>
    >(async () => ({ ok: false, ownedBy: "CRM Export" }));
    render(
      <NewEntityDialogUI
        open
        onClose={jest.fn()}
        onSubmit={onSubmit}
        existingKeys={[]}
        validateKey={validateKey}
      />
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  test("submit proceeds when the async check resolves ok", async () => {
    const onSubmit = jest.fn<(key: string, label: string) => void>();
    const validateKey = jest.fn<
      (key: string) => Promise<{ ok: true } | { ok: false; ownedBy?: string }>
    >(async () => ({ ok: true }));

    render(
      <NewEntityDialogUI
        open
        onClose={jest.fn()}
        onSubmit={onSubmit}
        existingKeys={[]}
        validateKey={validateKey}
      />
    );
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "Order" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));

    await flushMicrotasks();
    await flushMicrotasks();

    expect(validateKey).toHaveBeenCalledWith("order");
    expect(onSubmit).toHaveBeenCalledWith("order", "Order");
  });

  test("without validateKey, behavior is unchanged (backwards-compat)", () => {
    const onSubmit = jest.fn<(key: string, label: string) => void>();
    render(
      <NewEntityDialogUI
        open
        onClose={jest.fn()}
        onSubmit={onSubmit}
        existingKeys={[]}
      />
    );
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "Order" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
    expect(onSubmit).toHaveBeenCalledWith("order", "Order");
  });
});

// #789: the key-uniqueness check is a request. Until it answers, Enter and
// Escape are blocked, so a double Enter creates the entity once.
describe("NewEntityDialogUI — while the key check runs", () => {
  const deferredCheck = () => {
    let resolve!: (r: { ok: boolean }) => void;
    const validateKey = jest.fn(
      () => new Promise<{ ok: boolean }>((r) => (resolve = r))
    );
    return { validateKey, answer: (ok: boolean) => resolve({ ok }) };
  };

  test("a double Enter creates the entity once", async () => {
    const user = userEvent.setup();
    const { validateKey, answer } = deferredCheck();
    const { onSubmit } = setup({ validateKey });
    await user.type(screen.getByLabelText(/label/i), "Orders{Enter}{Enter}");
    expect(validateKey).toHaveBeenCalledTimes(1);
    await act(async () => answer(true));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("Escape and Cancel are blocked until it answers", async () => {
    const user = userEvent.setup();
    const { validateKey, answer } = deferredCheck();
    const { onClose } = setup({ validateKey });
    await user.type(screen.getByLabelText(/label/i), "Orders{Enter}");
    expect(screen.getByRole("button", { name: "Checking..." })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    expect(screen.getByRole("button", { name: /cancel/i })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await user.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => answer(false));
    expect(screen.getByRole("button", { name: /^create$/i })).toBeEnabled();
  });
});

// #801: the shared length limits, shown inline like any other field error.
describe("NewEntityDialogUI — length limits (#801)", () => {
  test("derives a key within the limit from a long label", () => {
    const { onSubmit } = setup();
    const label = "Quarterly regional revenue ".repeat(3).trim();
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: label },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
    const [key] = onSubmit.mock.calls[0] ?? [];
    expect(key?.length).toBeLessThanOrEqual(58);
    expect(key?.endsWith("_")).toBe(false);
    expect(onSubmit).toHaveBeenCalledWith(key, label);
  });

  test("measures the key after trimming it", () => {
    const { onSubmit } = setup();
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "Order" },
    });
    fireEvent.change(screen.getByLabelText(/key/i), {
      target: { value: `${"k".repeat(58)} ` },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
    expect(onSubmit).toHaveBeenCalledWith("k".repeat(58), "Order");
  });

  test("shows the label and key limits and doesn't submit", async () => {
    const { onSubmit } = setup();
    fireEvent.change(screen.getByLabelText(/label/i), {
      target: { value: "a".repeat(121) },
    });
    fireEvent.change(screen.getByLabelText(/key/i), {
      target: { value: "k".repeat(59) },
    });
    fireEvent.click(screen.getByRole("button", { name: /^create$/i }));
    expect(
      await screen.findByText("Label must be 120 characters or fewer")
    ).toBeInTheDocument();
    expect(
      screen.getByText("Key must be 58 characters or fewer")
    ).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe("NewEntityDialogUI — key follows label (#1481)", () => {
  const props = {
    onClose: jest.fn(),
    onSubmit: jest.fn<(key: string, label: string) => void>(),
    existingKeys: [],
  };

  itKeepsTheKeyFollowingTheLabel({
    renderOpen: () => {
      const { rerender } = render(<NewEntityDialogUI open {...props} />);
      return (open) => rerender(<NewEntityDialogUI open={open} {...props} />);
    },
    label: () => screen.getByRole("textbox", { name: /^Label/ }),
    key: () => screen.getByRole("textbox", { name: /^Key/ }),
  });

  test("derives the first key from the initial label as everywhere else", () => {
    render(<NewEntityDialogUI open {...props} initialLabel="2024 Sheet" />);
    expect(screen.getByRole("textbox", { name: /^Key/ })).toHaveValue(
      "f_2024_sheet"
    );
  });
});
