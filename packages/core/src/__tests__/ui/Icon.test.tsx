import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { Icon, IconName, connectorIconName } from "../../ui/Icon";
import type { IconProps } from "../../ui/Icon";
import { expectNoAxeViolations } from "../axe.util";

describe("Icon Component", () => {
  describe("Rendering", () => {
    it("should render with predefined icon name", () => {
      render(<Icon name={IconName.Home} data-testid="home-icon" />);

      expect(screen.getByTestId("home-icon")).toBeInTheDocument();
    });

    it("should render the Edit icon", () => {
      render(<Icon name={IconName.Edit} data-testid="edit-icon" />);
      expect(screen.getByTestId("edit-icon")).toBeInTheDocument();
    });

    it("should render with valid props", () => {
      const validProps: IconProps = {
        name: IconName.Delete,
        color: "primary",
        fontSize: "large",
      };

      render(<Icon {...validProps} data-testid="valid-props-icon" />);
      expect(screen.getByTestId("valid-props-icon")).toBeInTheDocument();
    });

    it("should accept custom className", () => {
      render(
        <Icon
          name={IconName.Star}
          className="custom-class"
          data-testid="custom-class-icon"
        />
      );

      const icon = screen.getByTestId("custom-class-icon");
      expect(icon).toHaveClass("custom-class");
    });

    it("should accept custom data attributes", () => {
      render(<Icon name={IconName.Send} data-testid="custom-icon" />);

      expect(screen.getByTestId("custom-icon")).toBeInTheDocument();
    });
  });

  describe("Ref Forwarding", () => {
    it("should forward ref to the underlying SVG element with name prop", () => {
      const ref = React.createRef<SVGSVGElement>();
      render(<Icon ref={ref} name={IconName.Star} />);
      expect(ref.current).toBeInstanceOf(SVGSVGElement);
    });
  });
  it("has no axe violations", async () => {
    const { container } = render(<Icon name={IconName.Home} />);
    await expectNoAxeViolations(container);
  });

  // #1269: the AI providers' official marks, drawn from the brand files at
  // their own proportions inside the icon box.
  describe("the AI provider marks", () => {
    const PROVIDER_ICONS = [
      IconName.Anthropic,
      IconName.OpenAI,
      IconName.Bedrock,
      IconName.Azure,
      IconName.Vertex,
    ];

    it.each(PROVIDER_ICONS)(
      "%s draws the icon box at once, then fills it with the mark",
      async (name) => {
        render(<Icon name={name} data-testid="mark" />);
        const icon = screen.getByTestId("mark");
        expect(icon).toHaveClass("MuiSvgIcon-root");
        // The mark loads on first use (kept out of every page's bundle).
        const mark = await waitFor(() => {
          const svg = icon.querySelector("svg");
          expect(svg).not.toBeNull();
          return svg!;
        });
        expect(mark).toHaveAttribute("width", "100%");
        expect(mark).toHaveAttribute("height", "100%");
      }
    );

    it.each(PROVIDER_ICONS)("%s forwards its ref", (name) => {
      const ref = React.createRef<SVGSVGElement>();
      render(<Icon ref={ref} name={name} />);
      expect(ref.current).toBeInstanceOf(SVGSVGElement);
      expect(ref.current).toHaveClass("MuiSvgIcon-root");
    });

    it("has no axe violations as decoration", async () => {
      const { container } = render(
        <>
          {PROVIDER_ICONS.map((name) => (
            <Icon key={name} name={name} aria-hidden />
          ))}
        </>
      );
      await waitFor(() =>
        expect(container.querySelectorAll("svg svg")).toHaveLength(
          PROVIDER_ICONS.length
        )
      );
      await expectNoAxeViolations(container);
    });
  });

  // #1277: the built-in connectors' icons ship with the app, by slug.
  describe("the connector icons", () => {
    const CONNECTORS: Array<[string, IconName]> = [
      ["sandbox", IconName.ConnectorSandbox],
      ["file-upload", IconName.ConnectorFileUpload],
      ["google-sheets", IconName.ConnectorGoogleSheets],
      ["microsoft-excel", IconName.ConnectorMicrosoftExcel],
      ["rest-api", IconName.ConnectorRestApi],
    ];

    it.each(CONNECTORS)(
      "the %s connector's slug names its icon",
      (slug, name) => {
        expect(connectorIconName(slug)).toBe(name);
      }
    );

    it("a slug with no icon has none", () => {
      expect(connectorIconName("salesforce")).toBeNull();
      expect(connectorIconName("constructor")).toBeNull();
      expect(connectorIconName("")).toBeNull();
    });

    it.each(CONNECTORS)(
      "%s draws the icon box at once, then fills it with the icon",
      async (_slug, name) => {
        render(<Icon name={name} data-testid="mark" />);
        const icon = screen.getByTestId("mark");
        expect(icon).toHaveClass("MuiSvgIcon-root");
        const mark = await waitFor(() => {
          const svg = icon.querySelector("svg");
          expect(svg).not.toBeNull();
          return svg!;
        });
        expect(mark).toHaveAttribute("width", "100%");
        expect(mark).toHaveAttribute("height", "100%");
      }
    );
  });

  // #1079: a filled star always means a favorite, so it's the brand yellow
  // (palette.favorite) everywhere unless a caller says otherwise.
  describe("the favorite star", () => {
    it("is the favorite colour by default", () => {
      render(<Icon name={IconName.Star} data-testid="star" />);
      expect(screen.getByTestId("star")).toHaveClass(
        "MuiSvgIcon-colorFavorite"
      );
    });

    it("keeps a colour the caller passes", () => {
      render(<Icon name={IconName.Star} color="primary" data-testid="star" />);
      expect(screen.getByTestId("star")).toHaveClass("MuiSvgIcon-colorPrimary");
    });

    it("leaves the unstarred outline neutral", () => {
      render(<Icon name={IconName.StarBorder} data-testid="outline" />);
      expect(screen.getByTestId("outline")).not.toHaveClass(
        "MuiSvgIcon-colorFavorite"
      );
    });
  });
});
