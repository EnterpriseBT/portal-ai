import { jest } from "@jest/globals";
import {
  render,
  screen,
  fireEvent,
  pressEnter,
  waitFor,
  expectNoAxeViolations,
} from "./test-utils";
import userEvent from "@testing-library/user-event";
import { ShareDialogUI } from "../components/ShareDialog.component";
import type { GrantView, ShareGranteeOption } from "@portalai/core/contracts";

/** #845: who the picker offers: the team, members, a group and a role. */
const OPTIONS: ShareGranteeOption[] = [
  { grantee: { type: "team" }, label: "The team" },
  { grantee: { type: "user", userId: "u-1" }, label: "a@x.io" },
  { grantee: { type: "user", userId: "u-2" }, label: "b@x.io" },
  { grantee: { type: "group", groupId: "g-1" }, label: "Finance analysts" },
  { grantee: { type: "role", roleId: "r-1" }, label: "Finance lead" },
];
const searchGrantees = (q: string) =>
  Promise.resolve(
    OPTIONS.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()))
  );

const baseProps = {
  open: true,
  onClose: jest.fn(),
  resourceLabel: "My Station",
  onSearchGrantees: searchGrantees,
  grants: [] as GrantView[],
  onShare: jest.fn(),
  onRevoke: jest.fn(),
  serverError: null,
};

describe("ShareDialogUI (#621)", () => {
  it("renders title, grantee + access selects, and the empty state", () => {
    render(<ShareDialogUI {...baseProps} />);
    expect(screen.getByText(/Share .*My Station/)).toBeInTheDocument();
    expect(screen.getByLabelText("Share with")).toBeInTheDocument();
    expect(screen.getByLabelText("Access")).toBeInTheDocument();
    expect(screen.getByText("Not shared with anyone yet.")).toBeInTheDocument();
  });

  it("has no axe violations when open (#793)", async () => {
    render(<ShareDialogUI {...baseProps} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("has no axe violations with a server error (#793)", async () => {
    render(
      <ShareDialogUI
        {...baseProps}
        serverError={{ message: "Something went wrong", code: "TEST_ERROR" }}
      />
    );
    await screen.findByText(/Something went wrong/);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("does not render when closed", () => {
    render(<ShareDialogUI {...baseProps} open={false} />);
    expect(screen.queryByText(/Share .*My Station/)).not.toBeInTheDocument();
  });

  it("shares with the team at read by default on submit", async () => {
    const onShare = jest.fn();
    render(<ShareDialogUI {...baseProps} onShare={onShare} />);
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenCalledWith({ type: "team" }, "read", []);
  });

  it("shares on Enter on the focused Share button", async () => {
    // The dialog has only selects, where Enter opens the menu, so Enter
    // shares from the button, the way a keyboard user reaches it: after the
    // open's auto-focus has landed on "Share with", which would otherwise
    // take focus back from the button mid-test.
    const onShare = jest.fn();
    render(<ShareDialogUI {...baseProps} onShare={onShare} />);
    await waitFor(() =>
      expect(screen.getByLabelText("Share with")).toHaveFocus()
    );
    await pressEnter(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenCalledTimes(1);
    expect(onShare).toHaveBeenCalledWith({ type: "team" }, "read", []);
  });

  /** Pick an option from the grantee search by its visible label. */
  async function pickGrantee(name: RegExp) {
    const input = screen.getByLabelText("Share with");
    await userEvent.clear(input);
    await userEvent.type(input, "fin");
    await userEvent.click(await screen.findByRole("option", { name }));
  }

  it("shares with a chosen member at read-write", async () => {
    const onShare = jest.fn();
    render(<ShareDialogUI {...baseProps} onShare={onShare} />);
    const input = screen.getByLabelText("Share with");
    await userEvent.clear(input);
    await userEvent.type(input, "a@");
    await userEvent.click(
      await screen.findByRole("option", { name: /a@x\.io/ })
    );
    // access → read-write
    fireEvent.mouseDown(screen.getByLabelText("Access"));
    await userEvent.click(
      screen.getByRole("option", { name: /read . write/i })
    );
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenCalledWith(
      { type: "user", userId: "u-1" },
      "read-write",
      []
    );
  });

  it("#845: shares with a group, and with a role", async () => {
    const onShare = jest.fn();
    render(<ShareDialogUI {...baseProps} onShare={onShare} />);
    await pickGrantee(/Finance analysts/);
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenLastCalledWith(
      { type: "group", groupId: "g-1" },
      "read",
      []
    );

    await pickGrantee(/Finance lead/);
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenLastCalledWith(
      { type: "role", roleId: "r-1" },
      "read",
      []
    );
  });

  it("#845: each option says whether it is a member, group, role or the team", async () => {
    render(<ShareDialogUI {...baseProps} />);
    const input = screen.getByLabelText("Share with");
    await userEvent.clear(input);
    await userEvent.click(input);
    expect(
      await screen.findByRole("option", { name: /Finance analysts.*Group/ })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /Finance lead.*Role/ })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /a@x\.io.*Member/ })
    ).toBeInTheDocument();
  });

  it("#845: has no axe violations with the grantee list open", async () => {
    render(<ShareDialogUI {...baseProps} />);
    const input = screen.getByLabelText("Share with");
    await userEvent.clear(input);
    await userEvent.type(input, "fin");
    await screen.findByRole("option", { name: /Finance analysts/ });
    await expectNoAxeViolations(document.body);
  });

  it("#845: a failed search says so on the field", async () => {
    render(
      <ShareDialogUI
        {...baseProps}
        onSearchGrantees={() => Promise.reject(new Error("boom"))}
      />
    );
    const input = screen.getByLabelText("Share with");
    await userEvent.clear(input);
    await userEvent.type(input, "fin");
    expect(
      await screen.findByText(/Couldn.t search people, groups and roles/)
    ).toBeInTheDocument();
  });

  it("#845: Share is unavailable once the grantee is cleared", async () => {
    const onShare = jest.fn();
    render(<ShareDialogUI {...baseProps} onShare={onShare} />);
    // Remove the selected "The team" chip.
    await userEvent.click(await screen.findByTestId("CancelIcon"));
    const share = screen.getByRole("button", { name: "Share" });
    expect(share).toHaveAttribute("aria-disabled", "true");
    expect(share).toHaveAccessibleDescription("Choose who to share with");
    await userEvent.click(share);
    expect(onShare).not.toHaveBeenCalled();
  });

  it("lists current shares and revokes one", async () => {
    const onRevoke = jest.fn();
    const grants: GrantView[] = [
      {
        id: "g-1",
        principalType: "user",
        principalId: "u-1",
        principalLabel: "a@x.io",
        access: "read-write",
      },
      {
        id: "g-2",
        principalType: "role",
        principalId: "sysrole:o:member",
        principalLabel: "The team",
        access: "read",
      },
    ];
    render(
      <ShareDialogUI {...baseProps} grants={grants} onRevoke={onRevoke} />
    );
    expect(screen.getByText("a@x.io")).toBeInTheDocument();
    // "The team" is also the picker's default chip, so assert the shares
    // row by its revoke affordance instead.
    expect(
      screen.getByLabelText("Revoke share for The team")
    ).toBeInTheDocument();
    await userEvent.click(screen.getByLabelText("Revoke share for a@x.io"));
    expect(onRevoke).toHaveBeenCalledWith("g-1");
  });

  it("#845: lists group and role shares by name and kind, and revokes one", async () => {
    const onRevoke = jest.fn();
    const grants: GrantView[] = [
      {
        id: "g-3",
        principalType: "group",
        principalId: "g-1",
        principalLabel: "Finance analysts",
        access: "read",
      },
      {
        id: "g-4",
        principalType: "role",
        principalId: "r-1",
        principalLabel: "Finance lead",
        access: "read-write",
      },
      {
        id: "g-5",
        principalType: "group",
        principalId: "g-9",
        principalLabel: "Hidden group",
        access: "read",
      },
    ];
    render(
      <ShareDialogUI {...baseProps} grants={grants} onRevoke={onRevoke} />
    );
    expect(screen.getByText("Finance analysts")).toBeInTheDocument();
    expect(screen.getAllByText("Group")).toHaveLength(2);
    expect(screen.getByText("Role")).toBeInTheDocument();
    await userEvent.click(
      screen.getByLabelText("Revoke share for Finance lead")
    );
    expect(onRevoke).toHaveBeenCalledWith("g-4");
    // A hidden group's share can still be revoked.
    expect(
      screen.getByLabelText("Revoke share for Hidden group")
    ).toBeInTheDocument();
  });

  it("#845: attached views are shared with the same group", async () => {
    const onShare = jest.fn();
    render(
      <ShareDialogUI
        {...baseProps}
        attachedViews={[{ id: "v-1", label: "NE Accounts" }]}
        onShare={onShare}
      />
    );
    await pickGrantee(/Finance analysts/);
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenCalledWith(
      { type: "group", groupId: "g-1" },
      "read",
      ["v-1"]
    );
  });

  it("#845 smoke: a refetch while open keeps the chosen grantee, access and views", async () => {
    const onShare = jest.fn();
    const views = () => [
      { id: "v-1", label: "NE Accounts" },
      { id: "v-2", label: "SW Accounts" },
    ];
    const { rerender } = render(
      <ShareDialogUI {...baseProps} attachedViews={views()} onShare={onShare} />
    );
    await pickGrantee(/Finance analysts/);
    fireEvent.mouseDown(screen.getByLabelText("Access"));
    await userEvent.click(
      screen.getByRole("option", { name: /read . write/i })
    );
    await userEvent.click(
      screen.getByRole("checkbox", { name: "Share view SW Accounts" })
    );
    // A station refetch hands the dialog an equal but new array.
    rerender(
      <ShareDialogUI {...baseProps} attachedViews={views()} onShare={onShare} />
    );
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenCalledWith(
      { type: "group", groupId: "g-1" },
      "read-write",
      ["v-1"]
    );
  });

  it("#845 smoke: attached views that arrive after opening are preselected", async () => {
    const onShare = jest.fn();
    const { rerender } = render(
      <ShareDialogUI {...baseProps} onShare={onShare} />
    );
    rerender(
      <ShareDialogUI
        {...baseProps}
        attachedViews={[{ id: "v-1", label: "NE Accounts" }]}
        onShare={onShare}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenCalledWith({ type: "team" }, "read", ["v-1"]);
  });

  it("#845 adversarial: views that load after an empty list are preselected", async () => {
    const onShare = jest.fn();
    const { rerender } = render(
      <ShareDialogUI {...baseProps} attachedViews={[]} onShare={onShare} />
    );
    rerender(
      <ShareDialogUI
        {...baseProps}
        attachedViews={[{ id: "v-1", label: "NE Accounts" }]}
        onShare={onShare}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Share" }));
    expect(onShare).toHaveBeenCalledWith({ type: "team" }, "read", ["v-1"]);
  });

  it("#845 smoke: the team's share carries no Role caption", () => {
    const grants: GrantView[] = [
      {
        id: "g-6",
        principalType: "role",
        principalId: "sysrole:org-1:member",
        principalLabel: "The team",
        access: "read",
      },
      {
        id: "g-7",
        principalType: "role",
        principalId: "r-1",
        principalLabel: "Finance lead",
        access: "read",
      },
    ];
    render(<ShareDialogUI {...baseProps} grants={grants} />);
    expect(screen.getByText("The team")).toBeInTheDocument();
    expect(screen.getAllByText("Role")).toHaveLength(1);
  });

  it("renders a FormAlert when serverError is set", () => {
    render(
      <ShareDialogUI
        {...baseProps}
        serverError={{ message: "You cannot grant that", code: "X" }}
      />
    );
    expect(screen.getByText("You cannot grant that")).toBeInTheDocument();
  });

  describe("#599 station attached-views multi-select", () => {
    const attachedViews = [
      { id: "v-1", label: "NE Accounts" },
      { id: "v-2", label: "SW Accounts" },
    ];

    it("does not render the views section when attachedViews is absent", () => {
      render(<ShareDialogUI {...baseProps} />);
      expect(
        screen.queryByText(/Also share attached views/)
      ).not.toBeInTheDocument();
    });

    it("preselects all attached views and shares them by id on submit", async () => {
      const onShare = jest.fn();
      render(
        <ShareDialogUI
          {...baseProps}
          attachedViews={attachedViews}
          onShare={onShare}
        />
      );
      expect(screen.getByText("Also share attached views (2/2)")).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Share" }));
      expect(onShare).toHaveBeenCalledWith({ type: "team" }, "read", [
        "v-1",
        "v-2",
      ]);
    });

    it("Select all deselects all, then a view can be re-checked", async () => {
      const onShare = jest.fn();
      render(
        <ShareDialogUI
          {...baseProps}
          attachedViews={attachedViews}
          onShare={onShare}
        />
      );
      // toggle the select-all off (all were preselected)
      await userEvent.click(screen.getByLabelText("Select all views"));
      // re-check one view
      await userEvent.click(screen.getByLabelText("Share view SW Accounts"));
      await userEvent.click(screen.getByRole("button", { name: "Share" }));
      expect(onShare).toHaveBeenCalledWith({ type: "team" }, "read", ["v-2"]);
    });
  });

  // #1248
  it("says what sharing a pin exposes, and nothing without it", async () => {
    const { unmount } = render(
      <ShareDialogUI
        {...baseProps}
        exposure="Everyone you share this pin with sees its data as you see it: 3 rows and 2 columns of Deals."
      />
    );
    expect(await screen.findByTestId("share-exposure")).toHaveTextContent(
      "3 rows and 2 columns of Deals"
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    unmount();
    render(<ShareDialogUI {...baseProps} />);
    await screen.findByRole("dialog");
    expect(screen.queryByTestId("share-exposure")).toBeNull();
  });
});
