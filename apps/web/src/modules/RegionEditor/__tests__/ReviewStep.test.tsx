import "@testing-library/jest-dom";
import { jest } from "@jest/globals";
import { render, screen, fireEvent } from "@testing-library/react";
import type { ReactElement } from "react";
import userEvent from "@testing-library/user-event";
import type { SelectOption } from "@portalai/core/ui";

import {
  expectNoAxeViolations,
  render as renderWithProviders,
} from "../../../__tests__/test-utils";
import { ReviewStepUI } from "../ReviewStep.component";
import type { ReviewStepUIProps } from "../ReviewStep.component";
import type {
  RegionDraft,
  ColumnBindingDraft,
} from "../utils/region-editor.types";
import type { SearchResult } from "../../../api/types";

const region: RegionDraft = {
  id: "region-a",
  sheetId: "sheet_a",
  bounds: { startRow: 0, endRow: 3, startCol: 0, endCol: 2 },
  headerAxes: ["row"],
  segmentsByAxis: { row: [{ kind: "field", positionCount: 3 }] },
  targetEntityDefinitionId: "ent_contact",
  targetEntityLabel: "Contacts",
  confidence: 0.85,
  columnBindings: [
    {
      sourceLocator: "header:Email",
      columnDefinitionId: "coldef_email",
      columnDefinitionLabel: "Email",
      confidence: 0.9,
    },
  ],
  warnings: [],
};

function makeSearchStub(): SearchResult<SelectOption> {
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
  overrides: Partial<ReviewStepUIProps> = {},
  renderFn: (ui: ReactElement) => ReturnType<typeof render> = render
) {
  const onEditBinding =
    jest.fn<(regionId: string, sourceLocator: string) => void>();
  const onUpdateBinding =
    jest.fn<
      (
        regionId: string,
        sourceLocator: string,
        patch: Partial<ColumnBindingDraft>
      ) => void
    >();
  const onToggleBindingExcluded =
    jest.fn<
      (regionId: string, sourceLocator: string, excluded: boolean) => void
    >();
  const utils = renderFn(
    <ReviewStepUI
      regions={[region]}
      overallConfidence={0.85}
      onJumpToRegion={jest.fn()}
      onEditBinding={onEditBinding}
      onUpdateBinding={onUpdateBinding}
      onToggleBindingExcluded={onToggleBindingExcluded}
      columnDefinitionSearch={makeSearchStub()}
      onCommit={jest.fn()}
      onBack={jest.fn()}
      {...overrides}
    />
  );
  return { ...utils, onEditBinding, onUpdateBinding, onToggleBindingExcluded };
}

describe("ReviewStepUI — binding editor popover", () => {
  test("clicking a chip opens the popover", () => {
    setup();
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    const popover = document.querySelector(
      '[role="dialog"][aria-label="Edit column binding"] form'
    );
    expect(popover).not.toBeNull();
  });

  test("Apply fires onUpdateBinding with the local draft and closes the popover", () => {
    const { onUpdateBinding } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    const nk = screen.getByLabelText(/normalized key/i) as HTMLInputElement;
    fireEvent.change(nk, { target: { value: "email_override" } });
    fireEvent.click(screen.getByRole("button", { name: /^apply$/i }));

    expect(onUpdateBinding).toHaveBeenCalledWith(
      "region-a",
      "header:Email",
      expect.objectContaining({ normalizedKey: "email_override" })
    );
    // popover unmounts after apply
    expect(
      document.querySelector(
        '[role="dialog"][aria-label="Edit column binding"] form'
      )
    ).toBeNull();
  });

  test("Omit toggle fires onToggleBindingExcluded and keeps the popover open", () => {
    const { onToggleBindingExcluded } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    fireEvent.click(screen.getByLabelText(/omit this column/i));
    expect(onToggleBindingExcluded).toHaveBeenCalledWith(
      "region-a",
      "header:Email",
      true
    );
    // popover stays open for follow-up edits
    expect(
      document.querySelector(
        '[role="dialog"][aria-label="Edit column binding"] form'
      )
    ).not.toBeNull();
  });

  test("Cancel closes the popover without firing onUpdateBinding", () => {
    const { onUpdateBinding } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
    expect(onUpdateBinding).not.toHaveBeenCalled();
    expect(
      document.querySelector(
        '[role="dialog"][aria-label="Edit column binding"] form'
      )
    ).toBeNull();
  });

  test("opening the popover pre-fills normalizedKey with the derived source name", () => {
    setup();
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    const nk = screen.getByLabelText(/normalized key/i) as HTMLInputElement;
    expect(nk.value).toBe("email");
  });

  test("Apply strips normalizedKey from the patch when it equals the derived default", () => {
    const { onUpdateBinding } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    // Toggle Required so the patch isn't empty — we want to verify that
    // normalizedKey is *not* included in the outbound patch when it matches
    // the derived default (the field value stayed pre-filled).
    fireEvent.click(screen.getByLabelText(/^required$/i));
    fireEvent.click(screen.getByRole("button", { name: /^apply$/i }));
    expect(onUpdateBinding).toHaveBeenCalledTimes(1);
    const [, , patch] = onUpdateBinding.mock.calls[0];
    expect(patch).not.toHaveProperty("normalizedKey");
    expect(patch).toMatchObject({ required: true });
  });

  test("clearing the normalizedKey input commits as 'no override' (reverts any prior override)", () => {
    const regionWithOverride: RegionDraft = {
      ...region,
      columnBindings: [
        {
          sourceLocator: "header:Email",
          columnDefinitionId: "coldef_email",
          columnDefinitionLabel: "Email",
          confidence: 0.9,
          normalizedKey: "prior_override",
        },
      ],
    };
    const onUpdateBinding = jest.fn();
    render(
      <ReviewStepUI
        regions={[regionWithOverride]}
        overallConfidence={0.85}
        onJumpToRegion={jest.fn()}
        onEditBinding={jest.fn()}
        onUpdateBinding={onUpdateBinding}
        onToggleBindingExcluded={jest.fn()}
        columnDefinitionSearch={makeSearchStub()}
        onCommit={jest.fn()}
        onBack={jest.fn()}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    const nk = screen.getByLabelText(/normalized key/i) as HTMLInputElement;
    // Clear the field.
    fireEvent.change(nk, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: /^apply$/i }));
    expect(onUpdateBinding).toHaveBeenCalledWith(
      "region-a",
      "header:Email",
      expect.objectContaining({ normalizedKey: undefined })
    );
  });

  test("Commit stays disabled while any binding carries a validation error", () => {
    const regionWithBadBinding: RegionDraft = {
      ...region,
      columnBindings: [
        {
          sourceLocator: "header:Email",
          columnDefinitionId: "coldef_email",
          columnDefinitionLabel: "Email",
          confidence: 0.9,
          // Two bindings with the same override → collision.
          normalizedKey: "dup_key",
        },
        {
          sourceLocator: "col:3",
          columnDefinitionId: "coldef_name",
          columnDefinitionLabel: "Name",
          confidence: 0.7,
          normalizedKey: "dup_key",
        },
      ],
    };
    render(
      <ReviewStepUI
        regions={[regionWithBadBinding]}
        overallConfidence={0.85}
        onJumpToRegion={jest.fn()}
        onEditBinding={jest.fn()}
        onUpdateBinding={jest.fn()}
        onToggleBindingExcluded={jest.fn()}
        columnDefinitionSearch={makeSearchStub()}
        onCommit={jest.fn()}
        onBack={jest.fn()}
      />
    );
    expect(screen.getByRole("button", { name: /commit plan/i })).toBeDisabled();
    expect(
      screen.getByText(/bindings have validation errors/i)
    ).toBeInTheDocument();
  });

  test("falls back to onEditBinding when onUpdateBinding is not provided (legacy)", () => {
    const onEditBinding =
      jest.fn<(regionId: string, sourceLocator: string) => void>();
    render(
      <ReviewStepUI
        regions={[region]}
        overallConfidence={0.85}
        onJumpToRegion={jest.fn()}
        onEditBinding={onEditBinding}
        onCommit={jest.fn()}
        onBack={jest.fn()}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    expect(onEditBinding).toHaveBeenCalledWith("region-a", "header:Email");
    // no popover in legacy mode
    expect(
      document.querySelector(
        '[role="dialog"][aria-label="Edit column binding"] form'
      )
    ).toBeNull();
  });
});

// #789: the step is a form around Commit plan. Enter commits exactly when the
// button could, the binding popover's own form never commits the plan, and
// nothing navigates away mid-commit.
describe("ReviewStepUI — keyboard and commit (#789)", () => {
  test("Enter on the focused Commit plan commits", async () => {
    const user = userEvent.setup();
    const onCommit = jest.fn();
    setup({ onCommit });
    screen.getByRole("button", { name: "Commit plan" }).focus();
    await user.keyboard("{Enter}");
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  test("a blocked commit ignores Enter", async () => {
    const user = userEvent.setup();
    const onCommit = jest.fn();
    setup({ onCommit, commitDisabledReason: "Fix the bindings first." });
    expect(screen.getByRole("button", { name: "Commit plan" })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(onCommit).not.toHaveBeenCalled();
  });

  test("a submit that skips the default button can't commit a blocked or running plan", () => {
    const onCommit = jest.fn();
    const { unmount } = setup({
      onCommit,
      commitDisabledReason: "Fix the bindings first.",
    });
    (
      screen
        .getByRole("button", { name: "Commit plan" })
        .closest("form") as HTMLFormElement
    ).requestSubmit();
    unmount();
    setup({ onCommit, isCommitting: true });
    (
      screen
        .getByRole("button", { name: /Committing/ })
        .closest("form") as HTMLFormElement
    ).requestSubmit();
    expect(onCommit).not.toHaveBeenCalled();
  });

  // #887: a caller that waits for the commit job shows its progress.
  test("the commit button shows the job's progress while importing", () => {
    setup({ isCommitting: true, commitProgress: 41.6 });
    expect(
      screen.getByRole("button", { name: "Importing… 42%" })
    ).toBeDisabled();
  });

  test("the commit button reads Committing… without a progress value", () => {
    setup({ isCommitting: true });
    expect(screen.getByRole("button", { name: "Committing…" })).toBeDisabled();
  });

  test("Back to regions is disabled while committing", () => {
    setup({ isCommitting: true });
    expect(
      screen.getByRole("button", { name: "Back to regions" })
    ).toBeDisabled();
  });

  test("submitting the binding popover doesn't commit the plan", async () => {
    const user = userEvent.setup();
    const onCommit = jest.fn();
    setup({ onCommit });
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    const popover = document.querySelector(
      '[role="dialog"][aria-label="Edit column binding"] form'
    ) as HTMLFormElement;
    const field = popover.querySelector("input") as HTMLInputElement;
    await user.type(field, "{Enter}");
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe("ReviewStepUI — model attribution (#1180)", () => {
  test("shows the lines naming the models that read the sheet", async () => {
    const { container } = setup({
      attribution: [
        <span key="a">Suggested by Claude Haiku 4.5 · Portals AI</span>,
        <span key="b">Suggested by Claude Sonnet 4.6 · Portals AI</span>,
      ],
    });
    expect(screen.getByText(/Claude Haiku 4\.5/)).toBeInTheDocument();
    expect(screen.getByText(/Claude Sonnet 4\.6/)).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  test("shows no label without attribution", () => {
    setup();
    expect(screen.queryByText(/Suggested by/)).not.toBeInTheDocument();
  });
});

describe("ReviewStepUI — accessibility", () => {
  test("has no axe violations", async () => {
    const { container } = setup();
    await expectNoAxeViolations(container);
  });

  test("has no axe violations with the binding editor open", async () => {
    // The app's theme names every CircularProgress ("Loading"); the
    // editor's spinner is unnamed without it, so render with providers.
    setup({}, renderWithProviders);
    fireEvent.click(
      screen.getByRole("button", { name: /edit binding.*header:email/i })
    );
    await screen.findByRole("dialog", { name: "Edit column binding" });
    await expectNoAxeViolations(document.body);
  });
});

// #1458: the header-only notice warns; it never blocks the commit.
describe("ReviewStepUI — header-only region (#1458)", () => {
  test("Commit plan stays enabled with a header-only region", () => {
    setup({
      regions: [
        {
          ...region,
          bounds: { startRow: 0, endRow: 0, startCol: 0, endCol: 2 },
        },
      ],
    });
    expect(
      screen.getByRole("region", { name: "Header only" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /commit plan/i })).toBeEnabled();
  });
});

// #1481: a pivot axis's key follows its name. The server derives the key
// from the axis name at commit (`resolveNormalizedKey` over
// `sourceField: segment.axisName`), so a following key persists only the
// name, never an override.
describe("ReviewStepUI — synthetic binding key follows the name (#1481)", () => {
  const pivotRegion: RegionDraft = {
    ...region,
    id: "region-pivot",
    segmentsByAxis: {
      row: [
        {
          kind: "pivot",
          id: "pivot-1",
          axisName: "timestamp",
          axisNameSource: "user",
          positionCount: 3,
          columnDefinitionId: "coldef_timestamp",
        },
      ],
    },
    columnBindings: [],
  };

  test("renaming the axis fills the key and Apply patches only the name", () => {
    const { onUpdateBinding } = setup({ regions: [pivotRegion] });
    fireEvent.click(
      screen.getByRole("button", { name: /edit pivot axis: timestamp/i })
    );
    const name = screen.getByLabelText(/axis name/i);
    fireEvent.change(name, { target: { value: "2024 Captured At" } });
    const key = screen.getByLabelText(/normalized key/i);
    expect(key).toHaveValue("f_2024_captured_at");
    expect(key).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    expect(onUpdateBinding).toHaveBeenCalledWith(
      "region-pivot",
      "pivot:pivot-1",
      { sourceField: "2024 Captured At" }
    );
  });
  test("renaming a cell-value field fills the read-only key and Apply patches only the name", () => {
    const { onUpdateBinding } = setup({
      regions: [
        {
          ...pivotRegion,
          cellValueField: {
            name: "value",
            nameSource: "user",
            columnDefinitionId: "coldef_amount",
          },
        },
      ],
    });
    fireEvent.click(
      screen.getByRole("button", { name: /edit cell value: value/i })
    );
    fireEvent.change(screen.getByLabelText(/field name/i), {
      target: { value: "Revenue" },
    });
    const key = screen.getByLabelText(/normalized key/i);
    expect(key).toHaveValue("revenue");
    expect(key).toHaveAttribute("readonly");
    fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    expect(onUpdateBinding).toHaveBeenCalledWith(
      "region-pivot",
      "cellValueField",
      { sourceField: "Revenue" }
    );
  });
});
