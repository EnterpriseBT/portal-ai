import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, fireEvent, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const { AiModelsSectionUI } =
  await import("../components/AiModelsSection.component");
const {
  DEFAULT_ROLES,
  FALLBACK_ROLES,
  GPT,
  HAIKU,
  MIXED_ROLES,
  MULTI_PROVIDER_ROLES,
  SONNET,
} = await import("../stories/ai-models-fixtures");
const { CONTEXT_WARNING } =
  await import("../components/AiModelsSaveDialog.component");

const props = {
  roles: DEFAULT_ROLES,
  isSaving: false,
  saveError: null,
  onSaveOpen: jest.fn(),
  onSave: jest.fn(() => Promise.resolve()),
};

const pick = (picker: string, option: string) => {
  fireEvent.mouseDown(screen.getByRole("combobox", { name: picker }));
  fireEvent.click(screen.getByRole("option", { name: option }));
};

describe("AiModelsSectionUI (#1178)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("groups the roles under Portal and Connector & view setup", async () => {
    const { container } = render(<AiModelsSectionUI {...props} />);
    expect(
      screen.getByRole("heading", { level: 3, name: "Portal" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 3, name: "Connector & view setup" })
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { level: 4 })).toHaveLength(6);
    await expectNoAxeViolations(container);
  });

  it("says once, in the intro, that a role on its default follows it (#1180)", () => {
    render(<AiModelsSectionUI {...props} />);
    expect(screen.getAllByText(/follows it/)).toHaveLength(1);
  });

  it("marks each group with an icon and shows its roles as cards (#1180)", () => {
    const { container } = render(<AiModelsSectionUI {...props} />);
    for (const name of ["Portal", "Connector & view setup"]) {
      const heading = screen.getByRole("heading", { level: 3, name });
      expect(heading.parentElement!.querySelector("svg")).toHaveAttribute(
        "aria-hidden",
        "true"
      );
    }
    expect(container.querySelectorAll(".MuiCard-root")).toHaveLength(
      props.roles!.length
    );
  });

  it("carries the section id links target, ai-models by default (#1180)", () => {
    const { container, rerender } = render(<AiModelsSectionUI {...props} />);
    expect(container.querySelector("#ai-models")).not.toBeNull();
    rerender(<AiModelsSectionUI {...props} sectionId="models-here" />);
    expect(container.querySelector("#models-here")).not.toBeNull();
  });

  it("shows Save and Discard only while something has changed", async () => {
    render(<AiModelsSectionUI {...props} />);
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    pick("Portal agent model", "Claude Haiku 4.5");
    expect(screen.getByRole("button", { name: "Save" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(
      screen.getByRole("combobox", { name: "Portal agent model" })
    ).toHaveTextContent("Claude Sonnet 4.6 (default)");
  });

  it("saves an explicit pick of the default, and Use default to follow it", async () => {
    const onSave = jest.fn(() => Promise.resolve());
    const { rerender } = render(
      <AiModelsSectionUI {...props} onSave={onSave} />
    );
    // Following: no Use default.
    expect(
      screen.queryByRole("button", { name: "Use default for Portal agent" })
    ).toBeNull();
    pick("Portal agent model", "Claude Haiku 4.5");
    pick("Portal agent model", "Claude Sonnet 4.6 (default)");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(
      (await screen.findAllByRole("button", { name: "Save" })).at(-1)!
    );
    expect(onSave).toHaveBeenLastCalledWith({
      agent: { modelId: SONNET.modelId, account: "platform" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    rerender(
      <AiModelsSectionUI {...props} roles={MIXED_ROLES} onSave={onSave} />
    );
    await user.click(
      screen.getByRole("button", { name: "Use default for Portal agent" })
    );
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Portal agent: Claude Haiku 4.5 → Default (Claude Sonnet 4.6)"
    );
  });

  it("returns focus to the first changed picker after a save", async () => {
    render(<AiModelsSectionUI {...props} onSave={() => Promise.resolve()} />);
    pick("Portal agent model", "Claude Haiku 4.5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(screen.getAllByRole("button", { name: "Save" }).at(-1)!);
    // The list doesn't empty while the dialog closes.
    expect(dialog).toHaveTextContent("Portal agent:");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: "Portal agent model" })
      ).toHaveFocus()
    );
  });

  it("confirms, then saves only the changed roles and clears the edits", async () => {
    const onSave = jest.fn(() => Promise.resolve());
    const onSaveOpen = jest.fn();
    render(
      <AiModelsSectionUI {...props} onSave={onSave} onSaveOpen={onSaveOpen} />
    );
    pick("Portal agent model", "Claude Haiku 4.5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSaveOpen).toHaveBeenCalledTimes(1);
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent(
      "Portal agent: Default (Claude Sonnet 4.6) → Claude Haiku 4.5"
    );
    expect(dialog).not.toHaveTextContent(CONTEXT_WARNING);
    await user.click(screen.getAllByRole("button", { name: "Save" }).at(-1)!);
    expect(onSave).toHaveBeenCalledWith({
      agent: { modelId: HAIKU.modelId, account: "platform" },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("keeps the confirmation open when the save fails", async () => {
    const onSave = jest.fn(() => Promise.reject(new Error("refused")));
    render(<AiModelsSectionUI {...props} onSave={onSave} />);
    pick("Portal agent model", "Claude Haiku 4.5");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await user.click(
      (await screen.findAllByRole("button", { name: "Save" })).at(-1)!
    );
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("warns about existing sessions when the agent changes provider", async () => {
    render(<AiModelsSectionUI {...props} roles={MULTI_PROVIDER_ROLES} />);
    pick("Portal agent model", GPT.displayName);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      CONTEXT_WARNING
    );
  });

  it("names the roles that fell back, with their reasons", () => {
    render(<AiModelsSectionUI {...props} roles={FALLBACK_ROLES} />);
    expect(screen.getByText(/Using the default model for/)).toHaveTextContent(
      "Using the default model for Portal agent (your plan changed), Chart builder (model retired), View filter suggester (model unavailable)."
    );
  });

  it("is read-only with a reason, and offers no Save", async () => {
    const { container } = render(
      <AiModelsSectionUI
        {...props}
        readOnlyReason="Changing them needs permission to change the organization's AI models."
      />
    );
    expect(container).toHaveTextContent("needs permission to change");
    fireEvent.mouseDown(
      screen.getByRole("combobox", { name: "Portal agent model" })
    );
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("renders the Provider accounts part only when given", () => {
    const { rerender } = render(<AiModelsSectionUI {...props} />);
    expect(screen.queryByText("Provider accounts slot")).toBeNull();
    rerender(
      <AiModelsSectionUI
        {...props}
        providerAccounts={<p>Provider accounts slot</p>}
      />
    );
    expect(screen.getByText("Provider accounts slot")).toBeInTheDocument();
  });

  it("shows loading and load-error states", () => {
    const { rerender, container } = render(
      <AiModelsSectionUI {...props} roles={undefined} loading />
    );
    expect(container).toHaveTextContent("Loading AI model settings");
    rerender(
      <AiModelsSectionUI
        {...props}
        roles={undefined}
        loadError="Couldn't load."
      />
    );
    expect(container).toHaveTextContent("Couldn't load.");
  });
});
