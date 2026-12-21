import { jest } from "@jest/globals";
import {
  render,
  screen,
  fireEvent,
  act,
  waitFor,
  expectNoAxeViolations,
} from "./test-utils";
import userEvent from "@testing-library/user-event";
import { MemberListUI } from "../components/MemberList.component";
import type { Member, RoleRef } from "@portalai/core/contracts";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// System roles are always assignable; slug == name for them.
const ASSIGNABLE_ROLES: RoleRef[] = [
  { slug: "owner", name: "owner", kind: "system" },
  { slug: "admin", name: "admin", kind: "system" },
  { slug: "member", name: "member", kind: "system" },
];

const member = (over: Partial<Member> = {}): Member => {
  const merged = {
    userId: "u-x",
    email: "x@example.com",
    name: "X",
    roles: ["member"] as Member["roles"],
    groupIds: [],
    joinedAt: 1_784_000_000_000,
    ...over,
  };
  // Default the slug set to mirror the system roles unless a test overrides it.
  return { ...merged, roleSlugs: over.roleSlugs ?? [...merged.roles] };
};

const owner = member({
  userId: "u-owner",
  email: "owner@x.com",
  roles: ["owner"],
});
const admin = member({
  userId: "u-admin",
  email: "admin@x.com",
  roles: ["admin"],
});
const plain = member({
  userId: "u-plain",
  email: "plain@x.com",
  roles: ["member"],
});

describe("MemberListUI (#620)", () => {
  it("canManageRoles: every row shows a roles multi-select", () => {
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[owner, admin]}
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
      />
    );
    // The owner/admin gating is server-enforced — the editor is shown on all
    // rows when the caller can assign roles.
    expect(screen.getByLabelText("Roles for admin@x.com")).toBeInTheDocument();
    expect(screen.getByLabelText("Roles for owner@x.com")).toBeInTheDocument();
  });

  it("#622: shows the Groups column only when canManageGroups", () => {
    const { rerender } = render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[owner]}
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
      />
    );
    // No group column by default.
    expect(screen.queryByLabelText(/^Groups for /)).not.toBeInTheDocument();

    rerender(
      <MemberListUI
        zone={NY}
        canRemove
        members={[owner]}
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
        canManageGroups
        groups={[{ id: "g-1", name: "West" }]}
        onSetGroups={jest.fn()}
      />
    );
    expect(screen.getByLabelText("Groups for owner@x.com")).toBeInTheDocument();
  });

  it("#622: the Groups column renders a member's current groups by name", () => {
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[member({ email: "m@x.com", groupIds: ["g-1"] })]}
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
        canManageGroups
        groups={[
          { id: "g-1", name: "West" },
          { id: "g-2", name: "East" },
        ]}
        onSetGroups={jest.fn()}
      />
    );
    // The assigned group renders by name, not by id.
    expect(screen.getByText("West")).toBeInTheDocument();
  });

  it("without canManageRoles: roles render as chips, no selects", () => {
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[owner, admin, plain]}
        canManageRoles={false}
        callerUserId="u-admin"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
      />
    );
    expect(screen.queryByLabelText(/^Roles for /)).not.toBeInTheDocument();
    // Each member's roles are shown by name as chips.
    expect(screen.getAllByText("owner").length).toBeGreaterThan(0);
    expect(screen.getAllByText("admin").length).toBeGreaterThan(0);
  });

  it("remove is disabled for self and for the last owner", () => {
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[owner, plain]}
        canManageRoles
        callerUserId="u-plain" // caller is the plain member (self)
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
      />
    );
    // Last (sole) owner — cannot remove.
    expect(screen.getByLabelText("Remove owner@x.com")).toBeDisabled();
    // Self — cannot remove.
    expect(screen.getByLabelText("Remove plain@x.com")).toBeDisabled();
  });

  it("fires onRemove for a removable member", async () => {
    const onRemove = jest.fn();
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[owner, admin]} // caller is owner; admin is removable
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={onRemove}
      />
    );
    await userEvent.click(screen.getByLabelText("Remove admin@x.com"));
    expect(onRemove).toHaveBeenCalledWith(admin);
  });

  it("selecting an additional role fires onSetRoles with the full set", async () => {
    const onSetRoles = jest.fn();
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[
          member({ userId: "u-1", email: "m@x.com", roles: ["member"] }),
        ]}
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={onSetRoles}
        onRemove={jest.fn()}
      />
    );
    // Open the multi-select (MUI opens on mouseDown of the combobox) and add
    // "admin" to the existing "member".
    fireEvent.mouseDown(screen.getByRole("combobox"));
    await userEvent.click(screen.getByRole("option", { name: "admin" }));
    expect(onSetRoles).toHaveBeenCalledWith(
      "u-1",
      expect.arrayContaining(["member", "admin"])
    );
  });

  it("#622: a custom role is assignable and fires onSetRoles with its slug", async () => {
    const onSetRoles = jest.fn();
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[member({ userId: "u-1", email: "m@x.com" })]}
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={[
          ...ASSIGNABLE_ROLES,
          { slug: "analyst", name: "Analyst", kind: "custom" },
        ]}
        onSetRoles={onSetRoles}
        onRemove={jest.fn()}
      />
    );
    fireEvent.mouseDown(screen.getByRole("combobox"));
    // The custom role shows by display NAME…
    await userEvent.click(screen.getByRole("option", { name: "Analyst" }));
    // …but the set-the-set fires with its SLUG.
    expect(onSetRoles).toHaveBeenCalledWith(
      "u-1",
      expect.arrayContaining(["member", "analyst"])
    );
  });

  it("#691: without member.remove there is no Remove control on any row", () => {
    render(
      <MemberListUI
        zone={NY}
        members={[owner, admin]}
        canManageRoles
        canRemove={false}
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
      />
    );
    expect(screen.queryByRole("button", { name: /^Remove / })).toBeNull();
  });

  it("#691: with member.remove, Remove shows, and your own row says why it's disabled", () => {
    render(
      <MemberListUI
        zone={NY}
        members={[owner, admin]}
        canManageRoles
        canRemove
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
      />
    );
    expect(
      screen.getByRole("button", { name: "Remove admin@x.com" })
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Remove owner@x.com" })
    ).toBeDisabled();
  });
});

// #794: many controls per row, so the table is an APG grid: one Tab stop,
// arrows between cells, Enter into a control and Escape back out.
describe("MemberListUI grid (#794)", () => {
  const renderGrid = () =>
    render(
      <MemberListUI
        zone={NY}
        canRemove
        members={[owner, plain]}
        canManageRoles
        callerUserId="u-owner"
        assignableRoles={ASSIGNABLE_ROLES}
        onSetRoles={jest.fn()}
        onRemove={jest.fn()}
      />
    );
  const at = (row: number, col: number) =>
    document.querySelector(`[data-grid-cell="${row}:${col}"]`) as HTMLElement;

  it("is a named grid with one tab stop", () => {
    renderGrid();
    const grid = screen.getByRole("grid", { name: "Members" });
    expect(
      grid.querySelectorAll('[data-grid-cell][tabindex="0"]')
    ).toHaveLength(1);
    expect(
      screen.getByRole("columnheader", { name: "Actions" })
    ).toBeInTheDocument();
  });

  it("reaches a member's roles by arrow, enters with Enter and leaves with Escape", async () => {
    const user = userEvent.setup();
    renderGrid();
    act(() => at(0, 0).focus());
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowRight}{ArrowRight}");
    expect(at(2, 2)).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(
      screen.getByRole("combobox", { name: "Roles for plain@x.com" })
    ).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(at(2, 2)).toHaveFocus();
  });

  it("lets an open roles menu take the first Escape", async () => {
    const user = userEvent.setup();
    renderGrid();
    act(() => at(2, 2).focus());
    await user.keyboard("{Enter}");
    const select = screen.getByRole("combobox", {
      name: "Roles for plain@x.com",
    });
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByRole("listbox")).toBeInTheDocument();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(select).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(at(2, 2)).toHaveFocus();
  });

  it("reaches a row's Remove, named for the member", async () => {
    const user = userEvent.setup();
    renderGrid();
    act(() => at(2, 0).focus());
    await user.keyboard("{End}{Enter}");
    expect(
      screen.getByRole("button", { name: "Remove plain@x.com" })
    ).toHaveFocus();
  });

  it("has no axe violations", async () => {
    const { container } = renderGrid();
    await expectNoAxeViolations(container);
  });
});
