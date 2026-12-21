import { jest } from "@jest/globals";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

const { render, screen, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { EntityDetailHeaderUI } =
  await import("../components/EntityDetailHeader.component");

const entity = {
  id: "ent-1",
  connectorInstanceId: "inst-1",
  organizationId: "org-1",
  key: "contacts",
  label: "Contacts",
  sourcePortalId: null,
  created: 1700000000000,
  createdBy: "system",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  capabilities: { read: true, write: true, delete: true },
};

const baseProps = {
  entity,
  editGate: { kind: "allow" } as const,
  deleteGate: { kind: "allow" } as const,
  onNavigate: jest.fn(),
};

const openMenu = () =>
  userEvent.click(screen.getByRole("button", { name: "More actions" }));

describe("EntityDetailHeaderUI", () => {
  it("renders the entity's title, Edit and metadata", async () => {
    const { container } = render(
      <EntityDetailHeaderUI
        zone={NY}
        {...baseProps}
        connectorInstanceName="CRM"
        recordCount={1200}
      />
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Contacts" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByText("CRM")).toBeInTheDocument();
    expect(screen.getByText("1,200")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("opens Edit and Delete", async () => {
    const onOpenEditDialog = jest.fn();
    const onOpenDeleteDialog = jest.fn();
    render(
      <EntityDetailHeaderUI
        zone={NY}
        {...baseProps}
        onOpenEditDialog={onOpenEditDialog}
        onOpenDeleteDialog={onOpenDeleteDialog}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(onOpenEditDialog).toHaveBeenCalledTimes(1);
    await openMenu();
    await userEvent.click(
      await screen.findByRole("menuitem", { name: /delete/i })
    );
    expect(onOpenDeleteDialog).toHaveBeenCalledTimes(1);
  });

  describe("Pin (#1389)", () => {
    it("offers Pin and pins the entity", async () => {
      const onPin = jest.fn();
      render(
        <EntityDetailHeaderUI
          zone={NY}
          {...baseProps}
          pinGate={{ kind: "allow" }}
          onPin={onPin}
        />
      );
      await openMenu();
      await userEvent.click(
        await screen.findByRole("menuitem", { name: /^pin$/i })
      );
      expect(onPin).toHaveBeenCalledTimes(1);
    });

    it("shows Pin disabled with the access it needs", async () => {
      const onPin = jest.fn();
      render(
        <EntityDetailHeaderUI
          zone={NY}
          {...baseProps}
          pinGate={{ kind: "disable", reason: "Needs pin create" }}
          onPin={onPin}
        />
      );
      await openMenu();
      const item = await screen.findByRole("menuitem", { name: /^pin/i });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription(/needs pin create/i);
      await userEvent.click(item);
      expect(onPin).not.toHaveBeenCalled();
    });

    it("leaves Pin out when the caller can't have it", async () => {
      render(
        <EntityDetailHeaderUI
          zone={NY}
          {...baseProps}
          pinGate={{ kind: "hide" }}
          onPin={jest.fn()}
        />
      );
      await openMenu();
      await screen.findByRole("menuitem", { name: /delete/i });
      expect(screen.queryByRole("menuitem", { name: /^pin/i })).toBeNull();
    });
  });

  describe("Create view (#1368)", () => {
    it("offers Create view before Delete and opens it", async () => {
      const onOpenCreateView = jest.fn();
      render(
        <EntityDetailHeaderUI
          zone={NY}
          {...baseProps}
          createViewGate={{ kind: "allow" }}
          onOpenCreateView={onOpenCreateView}
        />
      );
      await openMenu();
      const items = within(await screen.findByRole("menu")).getAllByRole(
        "menuitem"
      );
      expect(items.map((i) => i.textContent)).toEqual([
        "Create view",
        "Delete",
      ]);
      await userEvent.click(items[0]!);
      expect(onOpenCreateView).toHaveBeenCalledTimes(1);
    });

    it("shows Create view disabled with the access it needs", async () => {
      const onOpenCreateView = jest.fn();
      render(
        <EntityDetailHeaderUI
          zone={NY}
          {...baseProps}
          createViewGate={{
            kind: "disable",
            reason: "Ask for access to create views",
          }}
          onOpenCreateView={onOpenCreateView}
        />
      );
      await openMenu();
      const item = await screen.findByRole("menuitem", {
        name: /create view/i,
      });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription(
        /ask for access to create views/i
      );
      await userEvent.click(item);
      expect(onOpenCreateView).not.toHaveBeenCalled();
    });

    it("leaves Create view out when the caller can't have it", async () => {
      render(
        <EntityDetailHeaderUI
          zone={NY}
          {...baseProps}
          createViewGate={{ kind: "hide" }}
          onOpenCreateView={jest.fn()}
        />
      );
      await openMenu();
      await screen.findByRole("menuitem", { name: /delete/i });
      expect(
        screen.queryByRole("menuitem", { name: /create view/i })
      ).toBeNull();
    });

    it("leaves Create view out when no handler is given", async () => {
      render(<EntityDetailHeaderUI zone={NY} {...baseProps} />);
      await openMenu();
      await screen.findByRole("menuitem", { name: /delete/i });
      expect(
        screen.queryByRole("menuitem", { name: /create view/i })
      ).toBeNull();
    });

    it("gives a reader who can't change the entity a menu of Create view alone", async () => {
      render(
        <EntityDetailHeaderUI
          zone={NY}
          {...baseProps}
          editGate={{ kind: "hide" }}
          deleteGate={{ kind: "hide" }}
          createViewGate={{ kind: "allow" }}
          onOpenCreateView={jest.fn()}
        />
      );
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      await openMenu();
      const menu = await screen.findByRole("menu");
      expect(within(menu).getAllByRole("menuitem")).toHaveLength(1);
      expect(
        within(menu).getByRole("menuitem", { name: /create view/i })
      ).toBeInTheDocument();
      await expectNoAxeViolations(menu);
    });
  });
});
