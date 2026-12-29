import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";

import { expectNoAxeViolations } from "../../../__tests__/test-utils";
import { HeaderOnlyRegionNoticeUI } from "../HeaderOnlyRegionNotice.component";

describe("HeaderOnlyRegionNoticeUI", () => {
  it("says why the region has no records, in a labelled region", () => {
    render(<HeaderOnlyRegionNoticeUI />);
    const notice = screen.getByRole("region", { name: "Header only" });
    expect(notice).toHaveTextContent(
      "This region holds only its header, so it has no records. Rows added to the source later won't be read unless you draw the region larger or set its Extent to grow."
    );
  });

  it("has no axe violations", async () => {
    const { container } = render(<HeaderOnlyRegionNoticeUI />);
    await expectNoAxeViolations(container);
  });
});
