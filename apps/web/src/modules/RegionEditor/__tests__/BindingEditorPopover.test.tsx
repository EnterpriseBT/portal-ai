import "@testing-library/jest-dom";
import React from "react";
import { jest } from "@jest/globals";
import { render, screen, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SelectOption } from "@portalai/core/ui";

import {
  expectNoAxeViolations,
  render as renderWithTheme,
} from "../../../__tests__/test-utils";
import { BindingEditorPopoverUI } from "../BindingEditorPopover.component";
import type { BindingEditorPopoverUIProps } from "../BindingEditorPopover.component";
import type { ColumnBindingDraft } from "../utils/region-editor.types";

const baseBinding: ColumnBindingDraft = {
  sourceLocator: "header:Email",
  columnDefinitionId: "coldef_email",
  columnDefinitionLabel: "Email",
  confidence: 0.9,
};

function makeSearchStub(): NonNullable<
  BindingEditorPopoverUIProps["columnDefinitionSearch"]
> {
  return {
    onSearch: jest.fn(async () => [] as SelectOption[]),
    onSearchPending: false,
    onSearchError: null,
    getById: jest.fn(async () => null),
    getByIdPending: false,
    getByIdError: null,
    labelMap: {},
  };
}

function setup(
  overrides: Partial<BindingEditorPopoverUIProps> = {},
  // The axe cases render inside the app's theme, which names every
  // CircularProgress ("Loading").
  { withTheme = false }: { withTheme?: boolean } = {}
) {
  const anchor = document.createElement("button");
  document.body.appendChild(anchor);
  const onChange = jest.fn<(patch: Partial<ColumnBindingDraft>) => void>();
  const onApply = jest.fn();
  const onCancel = jest.fn();
  const ui = (
    <BindingEditorPopoverUI
      open
      anchorEl={anchor}
      binding={baseBinding}
      draft={baseBinding}
      errors={{}}
      serverError={null}
      columnDefinitionSearch={makeSearchStub()}
      onChange={onChange}
      onApply={onApply}
      onCancel={onCancel}
      {...overrides}
    />
  );
  const utils = withTheme ? renderWithTheme(ui) : render(ui);
  return { ...utils, onChange, onApply, onCancel, anchor };
}

describe("BindingEditorPopoverUI — rendering", () => {
  test("renders the source locator header for byHeaderName", () => {
    setup({ draft: { ...baseBinding, sourceLocator: "header:Email" } });
    // Primary header text renders as an h6.
    expect(
      screen.getByRole("heading", { level: 6, name: /^email$/i })
    ).toBeInTheDocument();
    // "Header" chip marks this as a header-derived locator.
    expect(screen.getByText(/^header$/i)).toBeInTheDocument();
  });

  test("renders the source locator header for byColumnIndex", () => {
    setup({ draft: { ...baseBinding, sourceLocator: "col:3" } });
    expect(screen.getByText(/column 3/i)).toBeInTheDocument();
  });

  test("shows the resolved type chip + description when supplied", () => {
    setup({
      columnDefinitionType: "string",
      columnDefinitionDescription: "Email address",
    });
    expect(screen.getByText(/string/i)).toBeInTheDocument();
    expect(screen.getByText(/email address/i)).toBeInTheDocument();
  });

  test("hides the reference editor when type is not reference / reference-array", () => {
    setup({ columnDefinitionType: "string" });
    expect(screen.queryByLabelText(/ref entity/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/ref field/i)).not.toBeInTheDocument();
  });

  test("shows the reference editor when type is reference", () => {
    setup({
      columnDefinitionType: "reference",
      referenceEntityOptions: [
        { value: "staged_customers", label: "Customers (this import)" },
      ],
    });
    expect(screen.getByLabelText(/ref entity/i)).toBeInTheDocument();
  });

  test("hides the enumValues input when type is not 'enum'", () => {
    setup({ columnDefinitionType: "string" });
    expect(screen.queryByLabelText(/enum values/i)).not.toBeInTheDocument();
  });

  test("shows the enumValues input when type is 'enum'", () => {
    setup({ columnDefinitionType: "enum" });
    expect(screen.getByLabelText(/enum values/i)).toBeInTheDocument();
  });

  test("when excluded is true: disables per-type editors and surfaces an alert", () => {
    setup({ draft: { ...baseBinding, excluded: true } });
    expect(screen.getByRole("alert")).toHaveTextContent(/excluded/i);
    // The normalizedKey field is disabled when excluded — user must un-omit
    // first to edit mappings.
    const nk = screen.getByLabelText(/normalized key/i) as HTMLInputElement;
    expect(nk).toBeDisabled();
  });

  test("does not render when open is false", () => {
    render(
      <BindingEditorPopoverUI
        open={false}
        anchorEl={document.createElement("button")}
        binding={baseBinding}
        draft={baseBinding}
        errors={{}}
        serverError={null}
        columnDefinitionSearch={makeSearchStub()}
        onChange={jest.fn()}
        onApply={jest.fn()}
        onCancel={jest.fn()}
      />
    );
    expect(screen.queryByLabelText(/normalized key/i)).not.toBeInTheDocument();
  });
});

describe("BindingEditorPopoverUI — interaction", () => {
  test("editing normalizedKey fires onChange with the new value", () => {
    const { onChange } = setup();
    const nk = screen.getByLabelText(/normalized key/i) as HTMLInputElement;
    fireEvent.change(nk, { target: { value: "email_override" } });
    expect(onChange).toHaveBeenCalledWith({ normalizedKey: "email_override" });
  });

  test("toggling Omit fires onChange with excluded: true", () => {
    const { onChange } = setup();
    const omit = screen.getByLabelText(/omit this column/i);
    fireEvent.click(omit);
    expect(onChange).toHaveBeenCalledWith({ excluded: true });
  });

  test("Apply fires onApply", () => {
    const { onApply } = setup();
    fireEvent.click(screen.getByRole("button", { name: /^apply$/i }));
    expect(onApply).toHaveBeenCalled();
  });

  test("Cancel fires onCancel", () => {
    const { onCancel } = setup();
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onCancel).toHaveBeenCalled();
  });

  test("Enter in a field applies the binding", async () => {
    const { onApply } = setup();
    // MUI Popover portals into document.body — query globally rather than by container.
    const form = document.querySelector<HTMLFormElement>(
      '[role="dialog"][aria-label="Edit column binding"] form'
    );
    expect(form).not.toBeNull();
    const field = form!.querySelector<HTMLInputElement>(
      "input[type=text], input:not([type])"
    );
    expect(field).not.toBeNull();
    field!.focus();
    await userEvent.keyboard("{Enter}");
    expect(onApply).toHaveBeenCalled();
  });

  test("toggling Required fires onChange with required: true", () => {
    const { onChange } = setup();
    fireEvent.click(screen.getByLabelText(/^required$/i));
    expect(onChange).toHaveBeenCalledWith({ required: true });
  });
});

describe("BindingEditorPopoverUI — synthetic locator (pivot / cellValueField)", () => {
  test("renders the nameField input pre-filled from draft.sourceField", () => {
    setup({
      draft: {
        ...baseBinding,
        sourceLocator: "pivot:pivot-1",
        sourceField: "timestamp",
      },
      titleOverride: { primary: "timestamp", kind: "Pivot axis" },
      nameField: { label: "Axis name" },
    });
    const input = screen.getByLabelText(/axis name/i) as HTMLInputElement;
    expect(input.value).toBe("timestamp");
  });

  test("editing the nameField fires onChange with the new sourceField", () => {
    const { onChange } = setup({
      draft: {
        ...baseBinding,
        sourceLocator: "pivot:pivot-1",
        sourceField: "timestamp",
      },
      titleOverride: { primary: "timestamp", kind: "Pivot axis" },
      nameField: { label: "Axis name" },
    });
    const input = screen.getByLabelText(/axis name/i);
    fireEvent.change(input, { target: { value: "captured_at" } });
    // #1481: the key still follows the name, so it changes with it.
    expect(onChange).toHaveBeenCalledWith({
      sourceField: "captured_at",
      normalizedKey: "captured_at",
    });
  });

  test("autofocuses the nameField input after the popover opens", async () => {
    setup({
      draft: {
        ...baseBinding,
        sourceLocator: "pivot:pivot-1",
        sourceField: "timestamp",
      },
      titleOverride: { primary: "timestamp", kind: "Pivot axis" },
      nameField: { label: "Axis name" },
    });
    const input = screen.getByLabelText(/axis name/i);
    // useDialogAutoFocus defers the focus 50ms past mount to clear MUI's
    // focus-trap transition. Wait for it to settle.
    await new Promise((resolve) => setTimeout(resolve, 75));
    expect(document.activeElement).toBe(input);
  });

  test("does not render the nameField when nameField is omitted (static columnBinding)", () => {
    setup({ draft: { ...baseBinding, sourceLocator: "header:Email" } });
    expect(screen.queryByLabelText(/axis name/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/field name/i)).not.toBeInTheDocument();
  });
});

describe("BindingEditorPopoverUI — validation", () => {
  test("renders a per-field error when errors.normalizedKey is set", () => {
    setup({
      draft: { ...baseBinding, normalizedKey: "Bad Key" },
      errors: { normalizedKey: "Invalid normalizedKey" },
    });
    expect(screen.getByText(/invalid normalizedkey/i)).toBeInTheDocument();
    const nk = screen.getByLabelText(/normalized key/i) as HTMLInputElement;
    expect(nk).toHaveAttribute("aria-invalid", "true");
  });

  test("shows the FormAlert when a serverError is provided", () => {
    setup({
      serverError: { message: "Reference unresolvable", code: "X_Y_Z" },
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      /reference unresolvable/i
    );
  });

  test("Apply is disabled while errors are present", () => {
    setup({ errors: { normalizedKey: "oops" } });
    expect(screen.getByRole("button", { name: /^apply$/i })).toBeDisabled();
  });
});

describe("BindingEditorPopoverUI — header status icon", () => {
  test("renders the bound status icon when the draft has a columnDefinitionId, no errors, and is not excluded", () => {
    setup();
    expect(screen.getByTestId("binding-state-icon-bound")).toBeInTheDocument();
    expect(screen.getByLabelText(/^bound — /i)).toBeInTheDocument();
  });

  test("renders the unbound status icon when the draft has no columnDefinitionId", () => {
    setup({
      draft: {
        ...baseBinding,
        columnDefinitionId: null,
        columnDefinitionLabel: undefined,
      },
    });
    expect(
      screen.getByTestId("binding-state-icon-unbound")
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/^unbound — pick a column definition/i)
    ).toBeInTheDocument();
  });

  test("renders the invalid status icon when form errors are present", () => {
    setup({ errors: { normalizedKey: "oops" } });
    expect(
      screen.getByTestId("binding-state-icon-invalid")
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/^invalid — fix the field errors/i)
    ).toBeInTheDocument();
  });

  test("renders the excluded status icon when the draft is excluded", () => {
    setup({ draft: { ...baseBinding, excluded: true } });
    expect(
      screen.getByTestId("binding-state-icon-excluded")
    ).toBeInTheDocument();
    expect(
      screen.getByLabelText(/^excluded — no field mapping/i)
    ).toBeInTheDocument();
  });

  test("excluded takes precedence over invalid form errors", () => {
    setup({
      draft: { ...baseBinding, excluded: true },
      errors: { normalizedKey: "oops" },
    });
    expect(
      screen.getByTestId("binding-state-icon-excluded")
    ).toBeInTheDocument();
    expect(
      screen.queryByTestId("binding-state-icon-invalid")
    ).not.toBeInTheDocument();
  });
});

// #789: Enter on a focused checkbox doesn't apply the popover. Browsers
// treat it as implicit submission; a toggle owns its key the way a button does.
describe("BindingEditorPopoverUI — Enter on a checkbox", () => {
  test("doesn't apply", async () => {
    const user = userEvent.setup();
    const { onApply } = setup();
    screen.getByLabelText("Omit this column from the entity").focus();
    await user.keyboard("{Enter}");
    expect(onApply).not.toHaveBeenCalled();
  });
});

describe("BindingEditorPopoverUI — roles (#795)", () => {
  test("is a named dialog holding a form, not a form with a dialog role", () => {
    setup();
    const dialog = screen.getByRole("dialog", { name: "Edit column binding" });
    expect(dialog.tagName).not.toBe("FORM");
    expect(dialog.querySelector("form")).not.toBeNull();
  });

  test("the status icon is an image named by its state", () => {
    setup();
    const icon = screen.getByTestId(/^binding-state-icon-/);
    expect(icon).toHaveAttribute("role", "img");
    expect(icon).toHaveAccessibleName();
  });

  test("has no axe violations when open", async () => {
    setup({}, { withTheme: true });
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  test("has no axe violations with a server error showing", async () => {
    setup(
      { serverError: { message: "Save failed", code: "X_FAILED" } },
      { withTheme: true }
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });
});

// #1481: a pivot axis or cell-value binding has nowhere to store a key
// override, so its key is read-only and always the one the import derives
// from the name. A column binding still takes an override.
describe("BindingEditorPopoverUI — a synthetic binding's key comes from its name (#1481)", () => {
  /** Holds the draft as ReviewStep does. */
  const Harness = ({
    initial,
    nameLabel,
    onChange = () => undefined,
  }: {
    initial: ColumnBindingDraft;
    nameLabel: string;
    onChange?: (patch: Partial<ColumnBindingDraft>) => void;
  }) => {
    const [draft, setDraft] = React.useState(initial);
    return (
      <BindingEditorPopoverUI
        open
        anchorEl={document.body}
        binding={initial}
        draft={draft}
        errors={{}}
        serverError={null}
        columnDefinitionSearch={makeSearchStub()}
        nameField={{ label: nameLabel }}
        onChange={(patch) => {
          onChange(patch);
          setDraft((d) => ({ ...d, ...patch }));
        }}
        onApply={jest.fn()}
        onCancel={jest.fn()}
      />
    );
  };

  const cases = [
    {
      kind: "a pivot axis",
      nameLabel: "Axis name",
      initial: {
        ...baseBinding,
        sourceLocator: "pivot:pivot-1",
        sourceField: "timestamp",
        normalizedKey: "timestamp",
      },
    },
    {
      kind: "a cell-value binding",
      nameLabel: "Field name",
      initial: {
        ...baseBinding,
        sourceLocator: "cellValueField",
        sourceField: "value",
        normalizedKey: "value",
      },
    },
  ];

  const keyField = () =>
    screen.getByRole("textbox", { name: /^Normalized key/ });

  test.each(cases)(
    "$kind: the key is read-only and shows the key derived from the name as it changes",
    async ({ nameLabel, initial }) => {
      const user = userEvent.setup();
      render(<Harness initial={initial} nameLabel={nameLabel} />);
      const name = screen.getByRole("textbox", {
        name: new RegExp(`^${nameLabel}`),
      });
      expect(keyField()).toHaveAttribute("readonly");
      expect(keyField()).toHaveValue(initial.normalizedKey);
      expect(
        screen.getByText("Comes from the name, and changes when the name does.")
      ).toBeInTheDocument();

      await user.clear(name);
      await user.type(name, "2024 Café Sales");
      expect(keyField()).toHaveValue("f_2024_caf_sales");
      await user.clear(name);
      await user.type(name, "Captured At");
      expect(keyField()).toHaveValue("captured_at");

      await user.type(keyField(), "x");
      expect(keyField()).toHaveValue("captured_at");
    }
  );

  test.each(cases)(
    "$kind: a stale key on the draft doesn't show; the key comes from the name",
    ({ nameLabel, initial }) => {
      render(
        <Harness
          initial={{
            ...initial,
            sourceField: "Month",
            normalizedKey: "period",
          }}
          nameLabel={nameLabel}
        />
      );
      expect(keyField()).toHaveValue("month");
    }
  );

  test.each(cases)(
    "$kind: a cleared name is required, and Apply is blocked until it's filled",
    async ({ nameLabel, initial }) => {
      const user = userEvent.setup();
      render(<Harness initial={initial} nameLabel={nameLabel} />);
      const name = screen.getByRole("textbox", {
        name: new RegExp(`^${nameLabel}`),
      });
      const apply = screen.getByRole("button", { name: "Apply" });
      expect(apply).toBeEnabled();

      await user.clear(name);
      expect(name).toHaveAttribute("aria-invalid", "true");
      expect(screen.getByText("Name is required.")).toBeInTheDocument();
      expect(apply).toBeDisabled();
      await expectNoAxeViolations(document.body);

      await user.type(name, "Captured At");
      expect(name).toHaveAttribute("aria-invalid", "false");
      expect(apply).toBeEnabled();
    }
  );

  test("a column binding's key stays editable", () => {
    const { onChange } = setup({
      draft: { ...baseBinding, normalizedKey: "email" },
    });
    const key = keyField();
    expect(key).not.toHaveAttribute("readonly");
    fireEvent.change(key, { target: { value: "email_work" } });
    expect(onChange).toHaveBeenLastCalledWith({ normalizedKey: "email_work" });
    expect(
      screen.getByText(/Defaults to the normalised source name \("email"\)/)
    ).toBeInTheDocument();
  });
});
