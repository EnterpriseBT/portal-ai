import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";

import { GatedMenu } from "../../ui/GatedMenu";
import { expectNoAxeViolations } from "../axe.util";

describe("GatedMenu (#1122)", () => {
  it("lists items, keeps a gated one focusable with its reason, and calls an upsell's upgrade", async () => {
    const onClose = jest.fn();
    const onUpgrade = jest.fn();
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    render(
      <GatedMenu
        anchorEl={anchor}
        open
        onClose={onClose}
        items={[
          { label: "Open", onClick: jest.fn() },
          {
            label: "Share",
            onClick: jest.fn(),
            gate: { kind: "disable", reason: "Ask for access to share" },
          },
          {
            label: "Export",
            onClick: jest.fn(),
            gate: { kind: "upsell", reason: "On a higher plan", onUpgrade },
          },
        ]}
      />
    );
    expect(
      screen.getByRole("menuitem", { name: "Share" })
    ).toHaveAccessibleDescription("Ask for access to share");
    await expectNoAxeViolations(screen.getByRole("menu"));
    // #793: the gated item is reachable from the keyboard, to read why.
    await userEvent.keyboard("{ArrowDown}");
    expect(screen.getByRole("menuitem", { name: "Share" })).toHaveFocus();
    await userEvent.click(screen.getByRole("menuitem", { name: "Export" }));
    expect(onUpgrade).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalled();
  });

  it("heads its sections, divides them, and skips both with the keys", async () => {
    const onChoose = jest.fn();
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    render(
      <GatedMenu
        anchorEl={anchor}
        open
        onClose={jest.fn()}
        items={[
          {
            label: "New portal in Sales Ops",
            section: "On this page",
            onClick: jest.fn(),
          },
          {
            label: "Star a station to add it here",
            section: "Favorite stations",
            hint: true,
            onClick: jest.fn(),
          },
          { label: "Choose station…", onClick: onChoose },
        ]}
      />
    );
    const menu = screen.getByRole("menu");
    expect(screen.getByText("On this page")).toBeInTheDocument();
    expect(screen.getByText("Favorite stations")).toBeInTheDocument();
    expect(screen.getAllByRole("separator")).toHaveLength(2);
    const hint = screen.getByRole("menuitem", {
      name: "Star a station to add it here",
    });
    expect(hint).toHaveAttribute("aria-disabled", "true");
    expect(hint).toHaveAccessibleDescription("Favorite stations");
    expect(
      screen.getByRole("menuitem", { name: "New portal in Sales Ops" })
    ).toHaveAccessibleDescription("On this page");
    expect(
      screen.getByRole("menuitem", { name: "Choose station…" })
    ).not.toHaveAttribute("aria-describedby");
    await expectNoAxeViolations(menu);

    // Focus starts on the first item; the keys move item to item.
    await userEvent.keyboard("{ArrowDown}");
    expect(hint).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await userEvent.keyboard("{ArrowDown}");
    expect(
      screen.getByRole("menuitem", { name: "Choose station…" })
    ).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onChoose).toHaveBeenCalledTimes(1);
  });

  it("keys items by id, so same-named items stay distinct", async () => {
    const consoleError = jest
      .spyOn(console, "error")
      .mockImplementation(() => {});
    try {
      const first = jest.fn();
      const second = jest.fn();
      const anchor = document.createElement("button");
      document.body.appendChild(anchor);
      render(
        <GatedMenu
          anchorEl={anchor}
          open
          onClose={jest.fn()}
          items={[
            {
              id: "s1",
              label: "Sales",
              section: "Favorite stations",
              onClick: first,
            },
            {
              id: "s2",
              label: "Sales",
              section: "Favorite stations",
              onClick: second,
            },
          ]}
        />
      );
      const [, b] = screen.getAllByRole("menuitem", { name: "Sales" });
      await userEvent.click(b);
      expect(second).toHaveBeenCalledTimes(1);
      expect(first).not.toHaveBeenCalled();
      expect(
        consoleError.mock.calls.filter((args) =>
          args.some((a) => String(a).includes("same key"))
        )
      ).toHaveLength(0);
    } finally {
      consoleError.mockRestore();
    }
  });

  it("describes each run of a repeated section by its own heading", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    render(
      <GatedMenu
        anchorEl={anchor}
        open
        onClose={jest.fn()}
        items={[
          { label: "A", section: "Group", onClick: jest.fn() },
          { label: "B", onClick: jest.fn() },
          { label: "C", section: "Group", onClick: jest.fn() },
        ]}
      />
    );
    const a = screen.getByRole("menuitem", { name: "A" });
    const c = screen.getByRole("menuitem", { name: "C" });
    expect(a.getAttribute("aria-describedby")).not.toBe(
      c.getAttribute("aria-describedby")
    );
    expect(c).toHaveAccessibleDescription("Group");
  });

  describe("link items (#1139)", () => {
    const TestLink = React.forwardRef<
      HTMLAnchorElement,
      React.AnchorHTMLAttributes<HTMLAnchorElement>
    >((props, ref) => <a ref={ref} data-router-link="" {...props} />);
    TestLink.displayName = "TestLink";

    const renderMenu = (
      items: React.ComponentProps<typeof GatedMenu>["items"],
      onClose = jest.fn()
    ) => {
      const anchor = document.createElement("button");
      document.body.appendChild(anchor);
      render(
        <GatedMenu
          anchorEl={anchor}
          open
          onClose={onClose}
          items={items}
          linkComponent={TestLink}
        />
      );
      return onClose;
    };

    it("renders an href item as a link through linkComponent", () => {
      renderMenu([{ label: "Q3 review", href: "/portals/p1" }]);
      const item = screen.getByRole("menuitem", { name: "Q3 review" });
      expect(item.tagName).toBe("A");
      expect(item).toHaveAttribute("href", "/portals/p1");
      expect(item).toHaveAttribute("data-router-link");
    });

    it("falls back to a plain anchor without a linkComponent", () => {
      const anchor = document.createElement("button");
      document.body.appendChild(anchor);
      render(
        <GatedMenu
          anchorEl={anchor}
          open
          onClose={jest.fn()}
          items={[{ label: "Q3 review", href: "/portals/p1" }]}
        />
      );
      const item = screen.getByRole("menuitem", { name: "Q3 review" });
      expect(item.tagName).toBe("A");
      expect(item).not.toHaveAttribute("data-router-link");
    });

    it("gives a disabled href item no href, keeping it aria-disabled with its reason", () => {
      renderMenu([
        {
          label: "Q3 review",
          href: "/portals/p1",
          gate: { kind: "disable", reason: "Not available" },
        },
      ]);
      const item = screen.getByRole("menuitem", { name: "Q3 review" });
      expect(item).not.toHaveAttribute("href");
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("Not available");
    });

    it("closes the menu when a link item is activated", async () => {
      const onClose = renderMenu([{ label: "Q3 review", href: "/portals/p1" }]);
      // jsdom doesn't navigate; the click still reaches the item.
      await userEvent.click(
        screen.getByRole("menuitem", { name: "Q3 review" })
      );
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("shows an item's description as its second line", () => {
      renderMenu([
        {
          label: "Q3 review",
          href: "/portals/p1",
          description: "Sales Ops",
          section: "Open Portal",
        },
      ]);
      const item = screen.getByRole("menuitem", { name: /Q3 review/ });
      expect(item).toHaveTextContent("Sales Ops");
    });

    it("has no axe violations with link and action items", async () => {
      renderMenu([
        {
          label: "Q3 review",
          href: "/portals/p1",
          description: "Sales Ops",
          section: "Open Portal",
        },
        { label: "Choose station…", onClick: jest.fn() },
      ]);
      await expectNoAxeViolations(screen.getByRole("menu"));
    });
  });
});
