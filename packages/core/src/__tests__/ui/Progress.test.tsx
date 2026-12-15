import React from "react";
import { render, screen } from "@testing-library/react";
import { Progress } from "../../ui/Progress";
import { expectNoAxeViolations } from "../axe.util";

describe("Progress Component", () => {
  describe("Rendering", () => {
    it("should render the progress bar", () => {
      render(<Progress value={50} />);
      expect(screen.getByRole("progressbar")).toBeInTheDocument();
    });

    it("should display the percentage label by default", () => {
      render(<Progress value={45} />);
      expect(screen.getByText("45%")).toBeInTheDocument();
    });

    it("should round the percentage label", () => {
      render(<Progress value={33.7} />);
      expect(screen.getByText("34%")).toBeInTheDocument();
    });

    it("should hide the label when showLabel is false", () => {
      render(<Progress value={50} showLabel={false} />);
      expect(screen.getByRole("progressbar")).toBeInTheDocument();
      expect(screen.queryByText("50%")).not.toBeInTheDocument();
    });

    it("should clamp value to 0 when negative", () => {
      render(<Progress value={-10} />);
      expect(screen.getByText("0%")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "0"
      );
    });

    it("should clamp value to 100 when exceeding max", () => {
      render(<Progress value={150} />);
      expect(screen.getByText("100%")).toBeInTheDocument();
      expect(screen.getByRole("progressbar")).toHaveAttribute(
        "aria-valuenow",
        "100"
      );
    });

    it("should display 0% for zero value", () => {
      render(<Progress value={0} />);
      expect(screen.getByText("0%")).toBeInTheDocument();
    });

    it("should display 100% for complete value", () => {
      render(<Progress value={100} />);
      expect(screen.getByText("100%")).toBeInTheDocument();
    });
  });

  describe("Ref Forwarding", () => {
    it("should forward ref to the underlying div element", () => {
      const ref = React.createRef<HTMLDivElement>();
      render(<Progress ref={ref} value={50} />);
      expect(ref.current).toBeInstanceOf(HTMLDivElement);
    });
  });

  describe("Custom Props", () => {
    it("should accept custom className", () => {
      const { container } = render(
        <Progress className="custom-class" value={50} />
      );
      expect(container.firstChild).toHaveClass("custom-class");
    });

    it("should accept custom data attributes", () => {
      render(<Progress data-testid="my-progress" value={50} />);
      expect(screen.getByTestId("my-progress")).toBeInTheDocument();
    });
  });
});

describe("Indeterminate mode (#458)", () => {
  it("renders an indeterminate bar with no percent label", () => {
    render(<Progress value={0} indeterminate />);
    const bar = screen.getByRole("progressbar");
    // MUI's indeterminate variant carries no aria-valuenow — there is no
    // claimed position, which is the point.
    expect(bar).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("keeps the determinate default when indeterminate is not set", () => {
    render(<Progress value={40} />);
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      "40"
    );
  });
});

// jsdom stores the rules emotion inserts but never applies them, so the
// bar's animation is read from the CSSOM. Emotion's cache outlives a test,
// so only rules scoped to this render's generated root class count.
const barAnimationRules = () => {
  const rootClass = Array.from(screen.getByRole("progressbar").classList).find(
    (name) => name.startsWith("css-")
  );
  return Array.from(document.styleSheets)
    .flatMap((sheet) => Array.from(sheet.cssRules))
    .map((rule) => rule.cssText)
    .filter(
      (css) =>
        css.startsWith(`.${rootClass} .MuiLinearProgress-bar`) &&
        /animation:/.test(css)
    );
};

describe("Animated pulse (#1307)", () => {
  it("does not override MUI's indeterminate keyframes on the bar", () => {
    render(<Progress value={0} indeterminate animated />);
    // Any `animation` on .MuiLinearProgress-bar replaces MUI's
    // indeterminate1/2 keyframes, the only thing that sizes the bar.
    expect(barAnimationRules()).toEqual([]);
  });

  it("still pulses a determinate animated bar", () => {
    render(<Progress value={40} animated />);
    expect(barAnimationRules().join("\n")).toMatch(/animation: pulseGlow/);
  });
});

describe("Inherit color mode (#458 toast contrast)", () => {
  it("renders the bar with MUI's colorInherit class", () => {
    render(<Progress value={40} color="inherit" />);
    expect(screen.getByRole("progressbar").className).toContain(
      "MuiLinearProgress-colorInherit"
    );
  });

  it("does not crash when animated (no palette lookup for inherit)", () => {
    render(<Progress value={40} color="inherit" animated />);
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
    expect(screen.getByText("40%")).toBeInTheDocument();
  });

  it("supports indeterminate + inherit together", () => {
    render(<Progress value={0} color="inherit" indeterminate />);
    const bar = screen.getByRole("progressbar");
    expect(bar.className).toContain("MuiLinearProgress-colorInherit");
    expect(bar).not.toHaveAttribute("aria-valuenow");
  });
});

describe("Progress accessibility", () => {
  it("names the bar 'Progress' by default and keeps a caller's name", () => {
    const { rerender } = render(<Progress value={45} />);
    expect(
      screen.getByRole("progressbar", { name: "Progress" })
    ).toBeInTheDocument();
    rerender(<Progress value={45} aria-label="Uploading sales.csv" />);
    expect(
      screen.getByRole("progressbar", { name: "Uploading sales.csv" })
    ).toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const { container } = render(<Progress value={45} />);
    await expectNoAxeViolations(container);
  });
});
