import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const { AiProviderAccountsUI } =
  await import("../components/AiProviderAccounts.component");
const { ACCOUNTS, REJECTED_ACCOUNTS } =
  await import("../stories/ai-models-fixtures");

const props = {
  accounts: ACCOUNTS,
  entitled: true,
  upgradeAction: <a href="/settings?tab=billing">Upgrade your plan</a>,
  onAdd: jest.fn(),
  onReplace: jest.fn(),
  onRemove: jest.fn(),
};

describe("AiProviderAccountsUI (#1178)", () => {
  const user = userEvent.setup();
  beforeEach(() => jest.clearAllMocks());

  it("lists each account with its masked key and the features on it", async () => {
    const { container } = render(<AiProviderAccountsUI {...props} />);
    const items = within(screen.getByRole("list")).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("Anthropic · Key sk-ant-…4f2a");
    expect(items[0]).toHaveTextContent("Used by Portal agent, Chart builder");
    expect(items[1]).toHaveTextContent("Not used by any feature");
    // Each account shows its provider's mark (OpenAI: the neutral icon).
    expect(
      items[0].querySelector('svg[data-provider="anthropic"]')
    ).not.toBeNull();
    expect(items[1].querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    await expectNoAxeViolations(container);
  });

  it("names each account in its Replace and Remove actions", async () => {
    const onReplace = jest.fn();
    const onRemove = jest.fn();
    render(
      <AiProviderAccountsUI
        {...props}
        onReplace={onReplace}
        onRemove={onRemove}
      />
    );
    await user.click(
      screen.getByRole("button", { name: "Replace Acme OpenAI key" })
    );
    await user.click(
      screen.getByRole("button", { name: "Remove Acme Anthropic key" })
    );
    expect(onReplace).toHaveBeenCalledWith("cred-2");
    expect(onRemove).toHaveBeenCalledWith("cred-1");
  });

  it("says AI is paused, with the cause's copy (never the provider's text), for a rejected key", () => {
    render(<AiProviderAccountsUI {...props} accounts={REJECTED_ACCOUNTS} />);
    expect(
      screen.getByText(
        /This key can't be used\. The provider didn't accept this key\. Check that it's correct and still active\. AI is paused for Portal agent, Chart builder until you replace it\./
      )
    ).toBeInTheDocument();
  });

  it("doesn't say AI is paused for a rejected key no feature uses (#1181 adversarial A1)", () => {
    render(
      <AiProviderAccountsUI
        {...props}
        accounts={REJECTED_ACCOUNTS.map((a) => ({ ...a, usedBy: [] }))}
      />
    );
    expect(
      screen.getAllByText(/This key can't be used\./).length
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/AI is paused/)).toBeNull();
    expect(screen.queryByText(/its features/)).toBeNull();
  });

  it("offers Add, and says when there are none", async () => {
    const onAdd = jest.fn();
    render(<AiProviderAccountsUI {...props} accounts={[]} onAdd={onAdd} />);
    expect(screen.getByText("No provider accounts yet.")).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Add provider account" })
    );
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it("offers only the upgrade when the plan excludes own accounts and none are saved", async () => {
    const { container } = render(
      <AiProviderAccountsUI {...props} accounts={[]} entitled={false} />
    );
    expect(
      screen.getByRole("link", { name: "Upgrade your plan" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add provider account" })
    ).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText("No provider accounts yet.")).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("doesn't call unused accounts paused when the plan excludes them", () => {
    render(
      <AiProviderAccountsUI
        {...props}
        accounts={REJECTED_ACCOUNTS.map((a) => ({ ...a, usedBy: [] }))}
        entitled={false}
      />
    );
    expect(
      screen.getByText(
        "Your plan doesn't include your own provider accounts. You can still remove the ones saved."
      )
    ).toBeInTheDocument();
  });

  it("still lists saved accounts with Remove only when the plan excludes them (#1181)", async () => {
    const onRemove = jest.fn();
    const { container } = render(
      <AiProviderAccountsUI
        {...props}
        accounts={REJECTED_ACCOUNTS}
        entitled={false}
        onRemove={onRemove}
      />
    );
    expect(
      screen.getByText(
        "Your plan doesn't include your own provider accounts, so features on them are paused. You can still remove them."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("list")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Replace / })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Add provider account" })
    ).toBeNull();
    // The key isn't the problem here: no "replace it" advice.
    expect(screen.queryByText(/until you replace it/)).toBeNull();
    const [first] = REJECTED_ACCOUNTS;
    await user.click(
      screen.getByRole("button", { name: `Remove ${first.name}` })
    );
    expect(onRemove).toHaveBeenCalledWith(first.id);
    await expectNoAxeViolations(container);
  });
});
