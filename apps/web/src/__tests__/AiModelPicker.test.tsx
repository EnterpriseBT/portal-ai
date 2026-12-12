import { jest } from "@jest/globals";

const { render, screen, fireEvent, within, expectNoAxeViolations } =
  await import("./test-utils");
const { AiModelPickerUI } =
  await import("../components/AiModelPicker.component");
const { HAIKU, OLD_SONNET, OPUS, SONNET } =
  await import("../stories/ai-models-fixtures");

const props = {
  label: "Portal agent model",
  value: null,
  defaultOption: SONNET,
  choices: [SONNET, HAIKU, OLD_SONNET],
  excluded: [OPUS],
  readOnly: false,
  onChange: jest.fn(),
};

const open = () =>
  fireEvent.mouseDown(
    screen.getByRole("combobox", { name: "Portal agent model" })
  );

describe("AiModelPickerUI (#1178)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("shows the default model, marked, when the role follows it", async () => {
    const { container } = render(<AiModelPickerUI {...props} />);
    expect(
      screen.getByRole("combobox", { name: "Portal agent model" })
    ).toHaveTextContent("Claude Sonnet 4.6 (default)");
    await expectNoAxeViolations(container);
  });

  it("lists each offered model once, the default marked, then excluded models disabled", async () => {
    render(<AiModelPickerUI {...props} />);
    open();
    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Claude Sonnet 4.6 (default)",
      "Claude Haiku 4.5",
      "Claude Sonnet 4.5 (retires 2027-03-01)",
      "Claude Opus 4.8 (not on your plan)",
    ]);
    expect(options[3]).toHaveAttribute("aria-disabled", "true");
    await expectNoAxeViolations(listbox);
  });

  it("reports a pick by its id, and the default one as null: follow it (#1180)", () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <AiModelPickerUI {...props} onChange={onChange} />
    );
    open();
    fireEvent.click(screen.getByRole("option", { name: "Claude Haiku 4.5" }));
    expect(onChange).toHaveBeenLastCalledWith(HAIKU.modelId);

    rerender(
      <AiModelPickerUI {...props} value={HAIKU.modelId} onChange={onChange} />
    );
    open();
    fireEvent.click(
      screen.getByRole("option", { name: "Claude Sonnet 4.6 (default)" })
    );
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("shows a saved pick of the default model apart from following it (#1180)", () => {
    const onChange = jest.fn();
    render(
      <AiModelPickerUI {...props} value={SONNET.modelId} onChange={onChange} />
    );
    expect(
      screen.getByRole("combobox", { name: "Portal agent model" })
    ).toHaveTextContent("Claude Sonnet 4.6 (saved, won't follow the default)");
    open();
    expect(
      within(screen.getByRole("listbox"))
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual([
      "Claude Sonnet 4.6 (default)",
      "Claude Sonnet 4.6 (saved, won't follow the default)",
      "Claude Haiku 4.5",
      "Claude Sonnet 4.5 (retires 2027-03-01)",
      "Claude Opus 4.8 (not on your plan)",
    ]);
    // Picking "(default)" now follows it.
    fireEvent.click(
      screen.getByRole("option", { name: "Claude Sonnet 4.6 (default)" })
    );
    expect(onChange).toHaveBeenLastCalledWith(null);
  });

  it("still shows a saved model that's no longer offered, disabled", () => {
    render(
      <AiModelPickerUI
        {...props}
        value="claude-sonnet-4-1"
        unavailableLabel="claude-sonnet-4-1 (model retired)"
      />
    );
    const picker = screen.getByRole("combobox", { name: "Portal agent model" });
    expect(picker).toHaveTextContent("claude-sonnet-4-1 (model retired)");
    open();
    expect(
      screen.getByRole("option", { name: "claude-sonnet-4-1 (model retired)" })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("names a saved model the plan now excludes by why it isn't serving (#1180)", () => {
    render(
      <AiModelPickerUI
        {...props}
        value={OPUS.modelId}
        unavailableLabel="Claude Opus 4.8 (your plan changed)"
      />
    );
    expect(
      screen.getByRole("combobox", { name: "Portal agent model" })
    ).toHaveTextContent("Claude Opus 4.8 (your plan changed)");
    open();
    expect(
      screen.getByRole("option", {
        name: "Claude Opus 4.8 (your plan changed)",
      })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.queryByRole("option", { name: /not on your plan/ })
    ).not.toBeInTheDocument();
  });

  it("doesn't open when read-only", () => {
    render(<AiModelPickerUI {...props} readOnly />);
    open();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });

  it("tells assistive tech a read-only picker is read-only, and why (#1180)", async () => {
    const { container } = render(
      <>
        <p id="why">Changing them needs permission.</p>
        <AiModelPickerUI {...props} readOnly describedBy="why" />
      </>
    );
    const combobox = screen.getByRole("combobox", { name: props.label });
    expect(combobox).toHaveAttribute("aria-readonly", "true");
    expect(combobox).toHaveAccessibleDescription(
      "Changing them needs permission."
    );
    await expectNoAxeViolations(container);
  });

  it("isn't marked read-only when editable", () => {
    render(<AiModelPickerUI {...props} />);
    expect(
      screen.getByRole("combobox", { name: props.label })
    ).not.toHaveAttribute("aria-readonly");
  });

  it("on an org account, offers only that account's models, with no default to follow (#1181)", async () => {
    const onChange = jest.fn();
    render(
      <AiModelPickerUI
        {...props}
        value={HAIKU.modelId}
        accountModels={[SONNET, HAIKU, OPUS]}
        onChange={onChange}
      />
    );
    expect(
      screen.getByRole("combobox", { name: "Portal agent model" })
    ).toHaveTextContent("Claude Haiku 4.5");
    open();
    const listbox = screen.getByRole("listbox");
    expect(
      within(listbox)
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual(["Claude Sonnet 4.6", "Claude Haiku 4.5", "Claude Opus 4.8"]);
    await expectNoAxeViolations(listbox);
    fireEvent.click(
      within(listbox).getByRole("option", { name: "Claude Opus 4.8" })
    );
    expect(onChange).toHaveBeenCalledWith(OPUS.modelId);
  });
});
