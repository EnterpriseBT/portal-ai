import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";
import { PageHeader } from "../../ui/PageHeader";
import { expectNoAxeViolations } from "../axe.util";

describe("PageHeader Component", () => {
  describe("Rendering", () => {
    it("should render the title", () => {
      render(<PageHeader title="Stations" />);
      expect(
        screen.getByRole("heading", { name: "Stations", level: 1 })
      ).toBeInTheDocument();
    });

    it("should render breadcrumbs when provided", () => {
      render(
        <PageHeader
          title="Details"
          breadcrumbs={[{ label: "Home", href: "/" }, { label: "Details" }]}
        />
      );
      expect(
        screen.getByRole("navigation", { name: "breadcrumb" })
      ).toBeInTheDocument();
      expect(screen.getByText("Home")).toBeInTheDocument();
    });

    it("should not render breadcrumbs when not provided", () => {
      render(<PageHeader title="Dashboard" />);
      expect(
        screen.queryByRole("navigation", { name: "breadcrumb" })
      ).not.toBeInTheDocument();
    });

    it("should not render breadcrumbs when the array is empty", () => {
      render(<PageHeader title="Dashboard" breadcrumbs={[]} />);
      expect(
        screen.queryByRole("navigation", { name: "breadcrumb" })
      ).not.toBeInTheDocument();
    });

    it("should render the icon when provided", () => {
      render(
        <PageHeader
          title="Stations"
          icon={<span data-testid="page-icon">icon</span>}
        />
      );
      expect(screen.getByTestId("page-icon")).toBeInTheDocument();
    });

    it("should not render an icon container when icon is not provided", () => {
      const { container } = render(<PageHeader title="Stations" />);
      // Only the title text should appear — no extra wrapper for an icon
      const h1 = container.querySelector("h1");
      expect(h1).toBeInTheDocument();
      expect(screen.queryByTestId("page-icon")).not.toBeInTheDocument();
    });

    it("should render the primary action", () => {
      render(
        <PageHeader title="Stations" primaryAction={<button>Create</button>} />
      );
      expect(
        screen.getByRole("button", { name: "Create" })
      ).toBeInTheDocument();
    });

    it("should render the secondary actions menu trigger", () => {
      render(
        <PageHeader
          title="Stations"
          secondaryActions={[{ label: "Edit", onClick: () => {} }]}
        />
      );
      expect(
        screen.getByRole("button", { name: "More actions" })
      ).toBeInTheDocument();
    });

    it("should not render the actions menu when secondaryActions is an empty array", () => {
      render(<PageHeader title="Stations" secondaryActions={[]} />);
      expect(
        screen.queryByRole("button", { name: "More actions" })
      ).not.toBeInTheDocument();
    });

    it("should render children content below the title", () => {
      render(
        <PageHeader title="Stations">
          <p>Some metadata</p>
        </PageHeader>
      );
      expect(screen.getByText("Some metadata")).toBeInTheDocument();
    });

    it("should not render children container when children is not provided", () => {
      const { container } = render(<PageHeader title="Stations" />);
      // Only the title heading should exist
      expect(container.querySelectorAll("h1")).toHaveLength(1);
    });
  });

  describe("Interactions", () => {
    it("should open the secondary actions menu and show items on click", async () => {
      const handleEdit = jest.fn();
      render(
        <PageHeader
          title="Stations"
          secondaryActions={[
            { label: "Edit", onClick: handleEdit },
            { label: "Delete", onClick: () => {} },
          ]}
        />
      );

      await userEvent.click(
        screen.getByRole("button", { name: "More actions" })
      );

      expect(
        screen.getByRole("menuitem", { name: "Edit" })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("menuitem", { name: "Delete" })
      ).toBeInTheDocument();
    });

    it("should call the item onClick and close the menu when a menu item is clicked", async () => {
      const handleEdit = jest.fn();
      render(
        <PageHeader
          title="Stations"
          secondaryActions={[{ label: "Edit", onClick: handleEdit }]}
        />
      );

      await userEvent.click(
        screen.getByRole("button", { name: "More actions" })
      );
      await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));

      expect(handleEdit).toHaveBeenCalledTimes(1);
      // Menu should close after click
      expect(
        screen.queryByRole("menuitem", { name: "Edit" })
      ).not.toBeInTheDocument();
    });

    it("should call onNavigate when a breadcrumb is clicked", async () => {
      const handleNavigate = jest.fn();
      render(
        <PageHeader
          title="Details"
          breadcrumbs={[{ label: "Home", href: "/" }, { label: "Details" }]}
          onNavigate={handleNavigate}
        />
      );

      await userEvent.click(screen.getByText("Home"));

      expect(handleNavigate).toHaveBeenCalledTimes(1);
      expect(handleNavigate).toHaveBeenCalledWith("/", expect.any(Object));
    });
  });

  describe("Props", () => {
    it("should accept a custom className", () => {
      const { container } = render(
        <PageHeader title="Stations" className="custom-header" />
      );
      expect(container.firstChild).toHaveClass("custom-header");
    });

    it("should accept custom data attributes", () => {
      render(<PageHeader title="Stations" data-testid="page-header" />);
      expect(screen.getByTestId("page-header")).toBeInTheDocument();
    });
  });

  describe("Ref Forwarding", () => {
    it("should forward ref to the root element", () => {
      const ref = React.createRef<HTMLDivElement>();
      render(<PageHeader ref={ref} title="Stations" />);
      expect(ref.current).toBeInstanceOf(HTMLDivElement);
    });
  });

  // #688: an all-hidden secondary menu isn't rendered at all.
  describe("Gates (#688)", () => {
    it("omits the secondary actions menu when every action is hidden", () => {
      render(
        <PageHeader
          title="Views"
          secondaryActions={[
            { label: "Share", onClick: jest.fn(), gate: { kind: "hide" } },
            { label: "Delete", onClick: jest.fn(), gate: { kind: "hide" } },
          ]}
        />
      );
      expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    });

    it("keeps the menu when at least one action is visible", () => {
      render(
        <PageHeader
          title="Views"
          secondaryActions={[
            { label: "Share", onClick: jest.fn(), gate: { kind: "hide" } },
            { label: "Delete", onClick: jest.fn() },
          ]}
        />
      );
      expect(
        screen.getByRole("button", { name: "More actions" })
      ).toBeInTheDocument();
    });
  });
  it("has no axe violations", async () => {
    const { container } = render(
      <PageHeader
        title="Details"
        breadcrumbs={[{ label: "Home", href: "/" }, { label: "Details" }]}
        icon={<span>icon</span>}
        primaryAction={<button>Create</button>}
        secondaryActions={[{ label: "Edit", onClick: () => {} }]}
      >
        <p>Some metadata</p>
      </PageHeader>
    );
    await expectNoAxeViolations(container);
  });
  it("has no axe violations with the secondary actions menu open", async () => {
    render(
      <PageHeader
        title="Stations"
        secondaryActions={[
          { label: "Edit", onClick: () => {} },
          {
            label: "Delete",
            onClick: () => {},
            gate: { kind: "disable", reason: "An import is running" },
          },
        ]}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    await screen.findByRole("menu");
    await expectNoAxeViolations(document.body);
  });
});

describe("PageHeader titleAction (#1072)", () => {
  it("renders the control beside the h1, outside it", () => {
    render(
      <PageHeader
        title="Sales"
        titleAction={<button type="button">Favorite Sales</button>}
      />
    );
    const h1 = screen.getByRole("heading", { level: 1 });
    expect(h1).toHaveTextContent(/^Sales$/);
    expect(
      screen.getByRole("button", { name: "Favorite Sales" })
    ).toBeInTheDocument();
  });

  it("renders no slot without one", () => {
    render(<PageHeader title="Sales" />);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("has no axe violations with a control", async () => {
    const { container } = render(
      <PageHeader
        title="Sales"
        titleAction={
          <button type="button" aria-pressed="true">
            Unfavorite Sales
          </button>
        }
      />
    );
    await expectNoAxeViolations(container);
  });
});

describe("PageHeader secondary link actions (#1139)", () => {
  it("renders an href secondary action as a link through linkComponent", async () => {
    const TestLink = React.forwardRef<
      HTMLAnchorElement,
      React.AnchorHTMLAttributes<HTMLAnchorElement>
    >((props, ref) => <a ref={ref} data-router-link="" {...props} />);
    TestLink.displayName = "TestLink";
    render(
      <PageHeader
        title="Pin"
        linkComponent={TestLink}
        secondaryActions={[{ label: "Open Portal", href: "/portals/p1" }]}
      />
    );
    await userEvent.click(screen.getByRole("button", { name: "More actions" }));
    const item = screen.getByRole("menuitem", { name: "Open Portal" });
    expect(item).toHaveAttribute("href", "/portals/p1");
    expect(item).toHaveAttribute("data-router-link");
  });
});
