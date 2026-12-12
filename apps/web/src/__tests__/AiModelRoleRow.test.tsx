import { jest } from "@jest/globals";

const { render, screen, fireEvent, within, expectNoAxeViolations } =
  await import("./test-utils");
const { AiModelRoleRowUI } =
  await import("../components/AiModelRoleRow.component");
const {
  DEFAULT_ROLES,
  FALLBACK_ROLES,
  ORG_ROLES,
  PAUSED_ROLES,
  PLAN_PAUSED_ROLES,
  HAIKU,
  OPUS,
  SONNET,
} = await import("../stories/ai-models-fixtures");

const ACCOUNTS = [
  { id: null, name: "Portals AI" },
  { id: "cred-1", name: "Acme Anthropic key" },
];

const upgrade = <a href="/settings?tab=billing">Upgrade your plan</a>;

describe("AiModelRoleRowUI (#1178)", () => {
  it("shows the role's name, where it appears, what it sends, its model and account", async () => {
    const { container } = render(
      <AiModelRoleRowUI
        view={DEFAULT_ROLES[0]}
        value={null}
        readOnly={false}
        upgradeAction={upgrade}
        onChange={jest.fn()}
      />
    );
    expect(
      screen.getByRole("heading", { level: 4, name: "Portal agent" })
    ).toBeInTheDocument();
    expect(container).toHaveTextContent("Answers questions and runs tools");
    expect(container).toHaveTextContent("Sends: Your question");
    expect(container).toHaveTextContent(
      "Runs on Claude Sonnet 4.6 · Portals AI"
    );
    await expectNoAxeViolations(container);
  });

  it("offers the upgrade only when the plan excludes models and the caller can edit", () => {
    const { rerender } = render(
      <AiModelRoleRowUI
        view={DEFAULT_ROLES[0]}
        value={null}
        readOnly={false}
        upgradeAction={upgrade}
        onChange={jest.fn()}
      />
    );
    expect(
      screen.getByRole("link", { name: "Upgrade your plan" })
    ).toBeInTheDocument();
    rerender(
      <AiModelRoleRowUI
        view={DEFAULT_ROLES[3]}
        value={null}
        readOnly={false}
        upgradeAction={upgrade}
        onChange={jest.fn()}
      />
    );
    expect(
      screen.queryByRole("link", { name: "Upgrade your plan" })
    ).toBeNull();
    rerender(
      <AiModelRoleRowUI
        view={DEFAULT_ROLES[0]}
        value={null}
        readOnly
        upgradeAction={upgrade}
        onChange={jest.fn()}
      />
    );
    expect(
      screen.queryByRole("link", { name: "Upgrade your plan" })
    ).toBeNull();
  });

  it.each([
    [0, "default (your plan changed)"],
    [1, "default (model retired)"],
    [5, "default (model unavailable)"],
  ])("labels a fallback with its reason (row %i)", (i, label) => {
    const view = FALLBACK_ROLES[i];
    const { container } = render(
      <AiModelRoleRowUI
        view={view}
        value={view.selectedModelId}
        readOnly={false}
        onChange={jest.fn()}
      />
    );
    expect(container).toHaveTextContent(
      `Runs on ${view.effective.displayName}, ${label}`
    );
    // The saved choice stays visible in the picker even when it isn't offered.
    expect(
      screen.getByRole("combobox", { name: `${view.name} model` })
    ).not.toHaveTextContent(/^\s*$/);
  });

  it("on an org account, shows the account selector and that account's models (#1181)", async () => {
    const onAccountChange = jest.fn();
    const { container } = render(
      <AiModelRoleRowUI
        view={ORG_ROLES[0]}
        value={SONNET.modelId}
        readOnly={false}
        accountOptions={ACCOUNTS}
        accountValue="cred-1"
        accountModels={[SONNET, HAIKU, OPUS]}
        onAccountChange={onAccountChange}
        onChange={jest.fn()}
      />
    );
    const account = screen.getByRole("combobox", {
      name: "Portal agent account",
    });
    expect(account).toHaveTextContent("Acme Anthropic key");
    expect(container).toHaveTextContent(
      "Runs on Claude Sonnet 4.6 · Acme Anthropic key"
    );
    await expectNoAxeViolations(container);
    fireEvent.mouseDown(account);
    fireEvent.click(
      within(screen.getByRole("listbox")).getByRole("option", {
        name: "Portals AI",
      })
    );
    expect(onAccountChange).toHaveBeenCalledWith(null);
  });

  it("shows no account selector when the org has no account for the role (#1181)", () => {
    render(
      <AiModelRoleRowUI
        view={DEFAULT_ROLES[0]}
        value={null}
        readOnly={false}
        accountOptions={[{ id: null, name: "Portals AI" }]}
        onChange={jest.fn()}
      />
    );
    expect(
      screen.queryByRole("combobox", { name: "Portal agent account" })
    ).toBeNull();
  });

  it("says AI is paused when the role's org account can't serve it (#1181)", async () => {
    const { container } = render(
      <AiModelRoleRowUI
        view={PAUSED_ROLES[0]}
        value={SONNET.modelId}
        readOnly={false}
        accountOptions={ACCOUNTS}
        accountValue="cred-1"
        accountModels={[SONNET, HAIKU, OPUS]}
        onChange={jest.fn()}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "AI is paused for Portal agent: the provider didn't accept the key for Acme Anthropic key. Replace its key, or move this feature to another account."
    );
    expect(container).toHaveTextContent("Paused · Acme Anthropic key");
    expect(container).not.toHaveTextContent("Runs on");
    await expectNoAxeViolations(container);
  });

  it("says the plan is why AI is paused, naming the platform's account (#1181)", () => {
    render(
      <AiModelRoleRowUI
        view={PLAN_PAUSED_ROLES[0]}
        value={SONNET.modelId}
        readOnly={false}
        accountOptions={ACCOUNTS}
        accountValue="cred-1"
        accountModels={[]}
        platformAccountName="Acme install"
        onChange={jest.fn()}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "AI is paused for Portal agent: your plan doesn't include your own provider accounts. Move this feature back to Acme install's account, or upgrade your plan."
    );
    expect(screen.getByRole("alert")).not.toHaveTextContent("Replace its key");
  });
});
