import React from "react";
import { render, screen } from "@testing-library/react";

import { FooterCard } from "../../ui/FooterCard";
import { expectNoAxeViolations } from "../axe.util";

describe("FooterCard (#1180)", () => {
  it("renders the body, then the footer last", async () => {
    const { container } = render(
      <FooterCard footer={<button type="button">Pick</button>}>
        <h3>Title</h3>
        <p>Body</p>
      </FooterCard>
    );
    const title = screen.getByRole("heading", { name: "Title" });
    const pick = screen.getByRole("button", { name: "Pick" });
    expect(
      title.compareDocumentPosition(pick) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    await expectNoAxeViolations(container);
  });

  it("fills its cell and lets the body grow, so the footer sits at the bottom", () => {
    const { container } = render(
      <FooterCard footer={<span>Footer</span>}>
        <span>Body</span>
      </FooterCard>
    );
    expect(container.firstChild).toHaveStyle({
      height: "100%",
      display: "flex",
      flexDirection: "column",
    });
    expect(screen.getByText("Body").parentElement).toHaveStyle({
      flexGrow: "1",
    });
  });
});
