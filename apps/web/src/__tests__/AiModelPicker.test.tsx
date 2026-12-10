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

  it("shows the default by name when the role follows it", async () => {
    const { container } = render(<AiModelPickerUI {...props} />);
    expect(
      screen.getByRole("combobox", { name: "Portal agent model" })
    ).toHaveTextContent("Default (Claude Sonnet 4.6)");
    await expectNoAxeViolations(container);
  });

  it("lists Default once and first, the plan's choices, then excluded models disabled", async () => {
    render(<AiModelPickerUI {...props} />);
    open();
    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Default (Claude Sonnet 4.6)",
      "Claude Haiku 4.5",
      "Claude Sonnet 4.5 (retires 2027-03-01)",
      "Claude Opus 4.8 (not on your plan)",
    ]);
    expect(options[3]).toHaveAttribute("aria-disabled", "true");
    await expectNoAxeViolations(listbox);
  });

  it("reports the default as null and a model by its id", () => {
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
      screen.getByRole("option", { name: "Default (Claude Sonnet 4.6)" })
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

  it("doesn't open when read-only", () => {
    render(<AiModelPickerUI {...props} readOnly />);
    open();
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  });
});
