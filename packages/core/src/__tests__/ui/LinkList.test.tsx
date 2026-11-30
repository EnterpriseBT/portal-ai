import React from "react";
import { render, screen, within } from "@testing-library/react";

import { LinkList } from "../../ui/LinkList";
import { expectNoAxeViolations } from "../axe.util";

const items = [
  {
    id: "a",
    href: "/a",
    primary: "Alpha",
    secondary: "Station",
    icon: <svg data-testid="icon-a" />,
  },
  { id: "b", href: "/b", primary: "Beta" },
];

describe("LinkList", () => {
  it("is a named list with one link per item", async () => {
    const { container } = render(
      <LinkList aria-label="Matches" items={items} />
    );
    const list = screen.getByRole("list", { name: "Matches" });
    const links = within(list).getAllByRole("link");
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute("href", "/a");
    expect(links[0]).toHaveTextContent("AlphaStation");
    expect(links[1]).toHaveTextContent("Beta");
    await expectNoAxeViolations(container);
  });

  it("shows a description under the name, one line, its full text as the tooltip (#1150)", async () => {
    const long =
      "A long description that would wrap onto several lines in a narrow column";
    const { container } = render(
      <LinkList
        aria-label="Stations"
        items={[
          { id: "s", href: "/s", primary: "Playground", description: long },
        ]}
      />
    );
    const line = screen.getByText(long);
    expect(line).toHaveAttribute("title", long);
    // MUI's noWrap: one line, cut with an ellipsis.
    expect(line.className).toMatch(/noWrap/);
    expect(screen.getByRole("link")).toHaveTextContent(`Playground${long}`);
    await expectNoAxeViolations(container);
  });

  it("renders no description line without one", () => {
    render(<LinkList aria-label="Matches" items={items} />);
    // Just the name's line.
    expect(screen.getAllByRole("link")[1].querySelectorAll("p")).toHaveLength(
      1
    );
  });

  it("hides the decorative icon from assistive tech", () => {
    render(<LinkList aria-label="Matches" items={items} />);
    expect(screen.getByTestId("icon-a").parentElement).toHaveAttribute(
      "aria-hidden",
      "true"
    );
  });

  it("renders links through the given component", () => {
    const Custom = React.forwardRef<
      HTMLAnchorElement,
      { href: string; children?: React.ReactNode }
    >(({ href, children, ...rest }, ref) => (
      <a ref={ref} href={href} data-custom="yes" {...rest}>
        {children}
      </a>
    ));
    Custom.displayName = "Custom";
    render(
      <LinkList aria-label="Matches" items={items} linkComponent={Custom} />
    );
    expect(screen.getAllByRole("link")[0]).toHaveAttribute(
      "data-custom",
      "yes"
    );
  });

  it("puts a row's action beside its link, not inside it", async () => {
    const { container } = render(
      <LinkList
        aria-label="Matches"
        items={[
          {
            id: "a",
            href: "/a",
            primary: "Alpha",
            action: <button type="button">Delete Alpha</button>,
          },
        ]}
      />
    );
    const link = screen.getByRole("link", { name: /Alpha/ });
    const action = screen.getByRole("button", { name: "Delete Alpha" });
    expect(link).not.toContainElement(action);
    expect(within(screen.getAllByRole("listitem")[0]).getByRole("button")).toBe(
      action
    );
    await expectNoAxeViolations(container);
  });
});
