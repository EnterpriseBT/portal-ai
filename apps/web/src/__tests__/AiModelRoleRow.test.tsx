import { jest } from "@jest/globals";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { AiModelRoleRowUI } =
  await import("../components/AiModelRoleRow.component");
const { DEFAULT_ROLES, FALLBACK_ROLES } =
  await import("../stories/ai-models-fixtures");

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
});
