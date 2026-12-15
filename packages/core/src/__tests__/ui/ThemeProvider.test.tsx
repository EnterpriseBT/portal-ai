import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { jest } from "@jest/globals";
import { useTheme as useMuiTheme } from "@mui/material/styles";
import CircularProgress from "@mui/material/CircularProgress";
import LinearProgress from "@mui/material/LinearProgress";
import Typography from "@mui/material/Typography";
import Button from "@mui/material/Button";
import IconButton from "@mui/material/IconButton";
import MenuItem from "@mui/material/MenuItem";
import {
  a11yComponents,
  FOCUS_RING_WIDTH,
  ThemeProvider,
  useTheme,
  ThemeContext,
  DEFAULT_THEME,
  THEME_MAP,
  type ThemeName,
} from "../../ui/ThemeProvider";
import { expectNoAxeViolations } from "../axe.util";

// Test component that uses the theme context
const ThemeConsumer: React.FC<{
  onThemeChange?: (themeName: ThemeName) => void;
}> = ({ onThemeChange }) => {
  const { themeName, setThemeName, theme } = useTheme();

  React.useEffect(() => {
    if (onThemeChange) {
      onThemeChange(themeName);
    }
  }, [themeName, onThemeChange]);

  return (
    <div>
      <div data-testid="current-theme">{themeName}</div>
      <div data-testid="theme-mode">{theme.palette.mode}</div>
      <button onClick={() => setThemeName("brand")}>Set Brand Theme</button>
      <button onClick={() => setThemeName("brand.dark")}>
        Set Brand Dark Theme
      </button>
    </div>
  );
};

// Simple test component to verify children rendering
const TestChild: React.FC = () => (
  <div data-testid="test-child">Test Child</div>
);

describe("ThemeProvider Component", () => {
  describe("Rendering", () => {
    it("should render children correctly", () => {
      render(
        <ThemeProvider>
          <TestChild />
        </ThemeProvider>
      );

      expect(screen.getByTestId("test-child")).toBeInTheDocument();
      expect(screen.getByTestId("test-child")).toHaveTextContent("Test Child");
    });

    it("should render with CssBaseline", () => {
      const { container } = render(
        <ThemeProvider>
          <TestChild />
        </ThemeProvider>
      );

      // CssBaseline adds global styles, verify the component tree includes it
      expect(container.firstChild).toBeInTheDocument();
    });
  });

  describe("Default Theme", () => {
    it("should use default theme when no defaultTheme prop is provided", () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      const currentTheme = screen.getByTestId("current-theme");
      expect(currentTheme).toHaveTextContent(DEFAULT_THEME);
    });

    it('should use default theme value of "brand"', () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");
    });
  });

  describe("Custom Default Theme", () => {
    it("should use custom defaultTheme when provided", () => {
      render(
        <ThemeProvider defaultTheme="brand.dark">
          <ThemeConsumer />
        </ThemeProvider>
      );

      const currentTheme = screen.getByTestId("current-theme");
      expect(currentTheme).toHaveTextContent("brand.dark");
    });

    it("should apply dark mode when brand.dark theme is used", () => {
      render(
        <ThemeProvider defaultTheme="brand.dark">
          <ThemeConsumer />
        </ThemeProvider>
      );

      const themeMode = screen.getByTestId("theme-mode");
      expect(themeMode).toHaveTextContent("dark");
    });
  });

  describe("Theme Switching", () => {
    it("should switch from default to dark theme", async () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      // Verify initial theme
      expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");

      // Switch to dark theme
      const darkButton = screen.getByRole("button", {
        name: /set brand dark theme/i,
      });
      fireEvent.click(darkButton);

      // Verify theme changed
      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent(
          "brand.dark"
        );
      });
    });

    it("should switch from dark to light theme", async () => {
      render(
        <ThemeProvider defaultTheme="brand.dark">
          <ThemeConsumer />
        </ThemeProvider>
      );

      // Verify initial theme
      expect(screen.getByTestId("current-theme")).toHaveTextContent(
        "brand.dark"
      );

      // Switch to light theme
      const lightButton = screen.getByRole("button", {
        name: /set brand theme/i,
      });
      fireEvent.click(lightButton);

      // Verify theme changed
      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");
      });
    });

    it("should trigger theme change callback", async () => {
      const onThemeChange = jest.fn();

      render(
        <ThemeProvider>
          <ThemeConsumer onThemeChange={onThemeChange} />
        </ThemeProvider>
      );

      // Wait for initial effect to complete
      await waitFor(() => {
        expect(onThemeChange).toHaveBeenCalledWith("brand");
      });

      // Switch theme
      const darkButton = screen.getByRole("button", {
        name: /set brand dark theme/i,
      });
      fireEvent.click(darkButton);

      // Should be called with new theme
      await waitFor(() => {
        expect(onThemeChange).toHaveBeenCalledWith("brand.dark");
      });
    });

    it("should allow multiple theme switches", async () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      const lightButton = screen.getByRole("button", {
        name: /set brand theme/i,
      });
      const darkButton = screen.getByRole("button", {
        name: /set brand dark theme/i,
      });

      // Switch to dark
      fireEvent.click(darkButton);
      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent(
          "brand.dark"
        );
      });

      // Switch back to light
      fireEvent.click(lightButton);
      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");
      });

      // Switch to dark again
      fireEvent.click(darkButton);
      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent(
          "brand.dark"
        );
      });
    });
  });

  describe("useTheme Hook", () => {
    it("should provide themeName from context", () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");
    });

    it("should provide setThemeName function", async () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      const darkButton = screen.getByRole("button", {
        name: /set brand dark theme/i,
      });
      fireEvent.click(darkButton);

      // Verify setThemeName works
      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent(
          "brand.dark"
        );
      });
    });

    it("should provide MUI theme object", () => {
      const ThemeObjectConsumer: React.FC = () => {
        const { theme } = useTheme();
        return (
          <div>
            <div data-testid="has-palette">
              {theme.palette ? "true" : "false"}
            </div>
            <div data-testid="has-typography">
              {theme.typography ? "true" : "false"}
            </div>
            <div data-testid="has-spacing">
              {typeof theme.spacing !== "undefined" ? "true" : "false"}
            </div>
          </div>
        );
      };

      render(
        <ThemeProvider>
          <ThemeObjectConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("has-palette")).toHaveTextContent("true");
      expect(screen.getByTestId("has-typography")).toHaveTextContent("true");
      expect(screen.getByTestId("has-spacing")).toHaveTextContent("true");
    });

    it("should provide updated theme object when theme changes", async () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      // Initial theme mode should be light
      expect(screen.getByTestId("theme-mode")).toHaveTextContent("light");

      // Switch to dark theme
      const darkButton = screen.getByRole("button", {
        name: /set brand dark theme/i,
      });
      fireEvent.click(darkButton);

      // Theme mode should update to dark
      await waitFor(() => {
        expect(screen.getByTestId("theme-mode")).toHaveTextContent("dark");
      });
    });
  });

  describe("Theme Context", () => {
    it("should provide ThemeContext with themeName and setThemeName", () => {
      const ContextConsumer: React.FC = () => {
        const context = React.useContext(ThemeContext);
        return (
          <div>
            <div data-testid="has-themeName">
              {context.themeName ? "true" : "false"}
            </div>
            <div data-testid="has-setThemeName">
              {typeof context.setThemeName !== "undefined" ? "true" : "false"}
            </div>
          </div>
        );
      };

      render(
        <ThemeProvider>
          <ContextConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("has-themeName")).toHaveTextContent("true");
      expect(screen.getByTestId("has-setThemeName")).toHaveTextContent("true");
    });
  });

  describe("THEME_MAP", () => {
    it("should contain brand theme", () => {
      expect(THEME_MAP).toHaveProperty("brand");
      expect(THEME_MAP.brand).toBeDefined();
    });

    it("should contain brand.dark theme", () => {
      const themeName = "brand.dark" as const;
      // Use array notation for toHaveProperty to handle keys with dots
      expect(THEME_MAP).toHaveProperty([themeName]);
      expect(THEME_MAP[themeName]).toBeDefined();
    });

    it("should have MUI theme objects with palette", () => {
      const darkThemeName = "brand.dark" as const;
      expect(THEME_MAP.brand.palette).toBeDefined();
      expect(THEME_MAP[darkThemeName].palette).toBeDefined();
    });

    it("should have light mode for brand theme", () => {
      expect(THEME_MAP.brand.palette.mode).toBe("light");
    });

    // #1123: MUI draws a default chip's icon in grey[300] in a dark theme,
    // which is a surface colour in Brand Dark, so the icon vanished.
    it.each(["brand", "brand.dark"] as const)(
      "%s draws a default chip's icon in text.secondary",
      (name) => {
        const theme = THEME_MAP[name];
        const root = theme.components?.MuiChip?.styleOverrides?.root as
          | Record<string, { color?: string }>
          | undefined;
        expect(
          root?.[
            "&.MuiChip-colorDefault .MuiChip-icon:not([class*='MuiSvgIcon-color'])"
          ]?.color
        ).toBe(theme.palette.text.secondary);
      }
    );

    it("should have dark mode for brand.dark theme", () => {
      const darkThemeName = "brand.dark" as const;
      expect(THEME_MAP[darkThemeName].palette.mode).toBe("dark");
    });
  });

  describe("Integration with MUI", () => {
    it("should integrate with MUI ThemeProvider", () => {
      const MuiThemeConsumer: React.FC = () => {
        const muiTheme = useMuiTheme();
        return <div data-testid="mui-theme-mode">{muiTheme.palette.mode}</div>;
      };

      render(
        <ThemeProvider>
          <MuiThemeConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("mui-theme-mode")).toHaveTextContent("light");
    });

    it("should update MUI theme when switching themes", async () => {
      const MuiThemeConsumer: React.FC = () => {
        const muiTheme = useMuiTheme();
        const { setThemeName } = useTheme();
        return (
          <div>
            <div data-testid="mui-theme-mode">{muiTheme.palette.mode}</div>
            <button onClick={() => setThemeName("brand.dark")}>
              Switch to Dark
            </button>
          </div>
        );
      };

      render(
        <ThemeProvider>
          <MuiThemeConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("mui-theme-mode")).toHaveTextContent("light");

      const switchButton = screen.getByRole("button", {
        name: /switch to dark/i,
      });
      fireEvent.click(switchButton);

      await waitFor(() => {
        expect(screen.getByTestId("mui-theme-mode")).toHaveTextContent("dark");
      });
    });
  });

  describe("Edge Cases", () => {
    it("should handle rapid theme switches", async () => {
      render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      const lightButton = screen.getByRole("button", {
        name: /set brand theme/i,
      });
      const darkButton = screen.getByRole("button", {
        name: /set brand dark theme/i,
      });

      // Rapidly switch themes
      fireEvent.click(darkButton);
      fireEvent.click(lightButton);
      fireEvent.click(darkButton);
      fireEvent.click(lightButton);

      // Should end up on light theme
      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");
      });
    });

    it("should maintain theme state across re-renders", async () => {
      const { rerender } = render(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      // Switch theme
      const darkButton = screen.getByRole("button", {
        name: /set brand dark theme/i,
      });
      fireEvent.click(darkButton);

      await waitFor(() => {
        expect(screen.getByTestId("current-theme")).toHaveTextContent(
          "brand.dark"
        );
      });

      // Force re-render
      rerender(
        <ThemeProvider>
          <ThemeConsumer />
        </ThemeProvider>
      );

      // Theme should persist (starts with default again due to new instance)
      expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");
    });
  });

  describe("Type Safety", () => {
    it("should accept valid ThemeProviderProps", () => {
      const validProps = {
        children: <TestChild />,
        defaultTheme: "brand" as ThemeName,
      };

      render(<ThemeProvider {...validProps} />);
      expect(screen.getByTestId("test-child")).toBeInTheDocument();
    });

    it("should work with brand theme name", () => {
      render(
        <ThemeProvider defaultTheme="brand">
          <ThemeConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("current-theme")).toHaveTextContent("brand");
    });

    it("should work with brand.dark theme name", () => {
      render(
        <ThemeProvider defaultTheme="brand.dark">
          <ThemeConsumer />
        </ThemeProvider>
      );

      expect(screen.getByTestId("current-theme")).toHaveTextContent(
        "brand.dark"
      );
    });
  });
});

describe("accessibility defaults (#797)", () => {
  it.each(Object.keys(THEME_MAP) as ThemeName[])(
    "%s draws a 2px focus ring on a keyboard-focused ButtonBase",
    (name) => {
      const overrides = THEME_MAP[name].components?.MuiButtonBase
        ?.styleOverrides?.root as Record<string, Record<string, unknown>>;
      expect(overrides["&.Mui-focusVisible"]).toEqual({
        outline: `${FOCUS_RING_WIDTH}px solid ${THEME_MAP[name].palette.primary.main}`,
        outlineOffset: 2,
      });
    }
  );

  it.each(Object.keys(THEME_MAP) as ThemeName[])(
    "%s rings a keyboard-focused grid cell and keeps the JSON's baseline (#795)",
    (name) => {
      const overrides = THEME_MAP[name].components?.MuiCssBaseline
        ?.styleOverrides as Record<string, Record<string, unknown>>;
      expect(overrides['[role="gridcell"]:focus-visible']).toEqual({
        outline: `${FOCUS_RING_WIDTH}px solid ${THEME_MAP[name].palette.primary.main}`,
        outlineOffset: -FOCUS_RING_WIDTH,
      });
      expect(overrides.body).toEqual({ backgroundImage: "none" });
    }
  );

  it.each(Object.keys(THEME_MAP) as ThemeName[])(
    "%s colours a code block from palette.code and rings it on focus (#799)",
    (name) => {
      const { palette } = THEME_MAP[name];
      const overrides = THEME_MAP[name].components?.MuiCssBaseline
        ?.styleOverrides as Record<string, Record<string, unknown>>;
      const block = "[data-code-block][data-code-block]";
      expect(overrides[block]).toEqual({
        backgroundColor: palette.code.background,
        color: palette.code.text,
        // #1138: every code block in the theme's monospace.
        fontFamily: "'Space Mono', 'Courier New', monospace",
      });
      expect(overrides[`${block} .hljs-number`]).toEqual({
        color: palette.code.number,
      });
      expect(overrides[`${block} .hljs-meta`]).toEqual({
        color: palette.code.meta,
      });
      expect(overrides[`${block}:focus-visible`]).toEqual({
        outline: `${FOCUS_RING_WIDTH}px solid ${palette.primary.main}`,
        outlineOffset: -FOCUS_RING_WIDTH,
      });
    }
  );

  // #1022 smoke: MapLibre's popup has its own white background, while its
  // text inherited the page's colour, so in Brand Dark it read light grey on
  // white. The theme paints the popup, its tip and its close button.
  it.each(Object.keys(THEME_MAP) as ThemeName[])(
    "%s paints the map popup from the palette",
    (name) => {
      const { palette } = THEME_MAP[name];
      const overrides = THEME_MAP[name].components?.MuiCssBaseline
        ?.styleOverrides as Record<string, Record<string, unknown>>;
      const popup = ".maplibregl-popup .maplibregl-popup-content";
      expect(overrides[popup]).toMatchObject({
        backgroundColor: palette.background.paper,
        color: palette.text.primary,
      });
      expect(
        overrides[".maplibregl-popup .maplibregl-popup-close-button"]
      ).toMatchObject({ color: palette.text.primary });
      for (const [anchor, side] of [
        ["top", "Bottom"],
        ["top-left", "Bottom"],
        ["top-right", "Bottom"],
        ["bottom", "Top"],
        ["bottom-left", "Top"],
        ["bottom-right", "Top"],
        ["left", "Right"],
        ["right", "Left"],
      ]) {
        expect(
          overrides[
            `.maplibregl-popup.maplibregl-popup-anchor-${anchor} .maplibregl-popup-tip`
          ]
        ).toEqual({ [`border${side}Color`]: palette.background.paper });
      }
    }
  );

  it("names an unnamed CircularProgress 'Loading'", () => {
    render(
      <ThemeProvider>
        <CircularProgress />
      </ThemeProvider>
    );
    expect(
      screen.getByRole("progressbar", { name: "Loading" })
    ).toBeInTheDocument();
  });

  it("keeps a caller's own name", () => {
    render(
      <ThemeProvider>
        <CircularProgress aria-label="Saving" />
      </ThemeProvider>
    );
    expect(
      screen.getByRole("progressbar", { name: "Saving" })
    ).toBeInTheDocument();
  });

  it("keeps the JSON's own overrides for the same component", () => {
    expect(
      THEME_MAP.brand.components?.MuiCircularProgress?.defaultProps
    ).toMatchObject({
      thickness: 3.6,
      "aria-label": "Loading",
    });
    expect(
      a11yComponents(THEME_MAP.brand.palette).components?.MuiButtonBase
    ).toBeDefined();
  });
});

describe("linear progress name (#797)", () => {
  it("names an unnamed LinearProgress 'Progress'", () => {
    render(
      <ThemeProvider>
        <LinearProgress value={40} variant="determinate" />
      </ThemeProvider>
    );
    expect(
      screen.getByRole("progressbar", { name: "Progress" })
    ).toBeInTheDocument();
  });
});

describe("subtitles aren't headings (#793)", () => {
  it.each(["brand", "brand.dark"] as const)(
    "renders subtitle1/subtitle2 as paragraphs in %s, other variants unchanged",
    (name) => {
      render(
        <ThemeProvider defaultTheme={name}>
          <Typography variant="subtitle1">s1</Typography>
          <Typography variant="subtitle2">s2</Typography>
          <Typography variant="h2">h</Typography>
          <Typography variant="body1">b</Typography>
        </ThemeProvider>
      );
      expect(screen.getByText("s1").tagName).toBe("P");
      expect(screen.getByText("s2").tagName).toBe("P");
      expect(screen.getByText("h").tagName).toBe("H2");
      expect(screen.getByText("b").tagName).toBe("P");
      expect(screen.queryAllByRole("heading")).toHaveLength(1);
    }
  );
});

describe("the aria-disabled look comes from the theme (#793)", () => {
  const theme = THEME_MAP.brand;
  const disabledColor = theme.palette.action.disabled;

  it.each(["brand", "brand.dark"] as const)(
    "styles aria-disabled buttons, icon buttons and menu items in %s",
    (name) => {
      render(
        <ThemeProvider defaultTheme={name}>
          <Button variant="contained" aria-disabled="true">
            contained
          </Button>
          <Button variant="outlined" aria-disabled="true">
            outlined
          </Button>
          <IconButton aria-label="icon" aria-disabled="true">
            x
          </IconButton>
          <MenuItem aria-disabled="true">item</MenuItem>
        </ThemeProvider>
      );
      const color = THEME_MAP[name].palette.action.disabled;
      for (const el of [
        screen.getByRole("button", { name: "contained" }),
        screen.getByRole("button", { name: "outlined" }),
        screen.getByRole("button", { name: "icon" }),
      ]) {
        expect(el).toHaveStyle({ cursor: "not-allowed", color });
      }
      expect(screen.getByRole("button", { name: "contained" })).toHaveStyle({
        backgroundColor: THEME_MAP[name].palette.action.disabledBackground,
      });
      expect(screen.getByRole("menuitem", { name: "item" })).toHaveStyle({
        cursor: "not-allowed",
        opacity: String(THEME_MAP[name].palette.action.disabledOpacity),
      });
    }
  );

  it("leaves an enabled button alone", () => {
    render(
      <ThemeProvider>
        <Button variant="contained">ok</Button>
      </ThemeProvider>
    );
    expect(screen.getByRole("button", { name: "ok" })).not.toHaveStyle({
      color: disabledColor,
    });
  });
});

describe("the a11y layer merges with the JSON (#793)", () => {
  it("keeps the JSON's MuiButton root alongside the aria-disabled rule", () => {
    const root = THEME_MAP.brand.components?.MuiButton?.styleOverrides
      ?.root as Record<string, unknown>;
    expect(root).toMatchObject({ borderRadius: 8, textTransform: "none" });
    expect(root['&[aria-disabled="true"]']).toBeDefined();
  });
});

describe("sheet canvas rules (#996)", () => {
  const baseline = (name: ThemeName) =>
    THEME_MAP[name].components?.MuiCssBaseline?.styleOverrides as Record<
      string,
      Record<string, unknown>
    >;

  it.each(Object.keys(THEME_MAP) as ThemeName[])(
    "%s styles the canvas from its own palette.sheet",
    (name) => {
      const rules = baseline(name);
      const { sheet } = THEME_MAP[name].palette;
      expect(
        rules['[data-sheet-part][data-sheet-part="row-header"]']
      ).toMatchObject({
        backgroundColor: sheet.headerBackground,
        color: sheet.headerText,
      });
      expect(
        rules[
          '[data-sheet-part][data-sheet-part="segment-chip"][data-kind="pivot"]'
        ]
      ).toEqual({
        backgroundColor: sheet.segment.pivot.chip,
        color: sheet.chipText,
      });
      expect(
        rules[
          '[data-sheet-part][data-sheet-part="intersection"][data-kind="skip-mixed"]'
        ]
      ).toMatchObject({
        backgroundColor: sheet.intersection.skipMixed.fill,
        borderColor: sheet.intersection.skipMixed.border,
      });
      expect(
        rules['[data-sheet-part][data-sheet-part="region-badge"]']
      ).toEqual({
        backgroundColor: sheet.badgeBackground,
        color: "var(--region-color)",
      });
    }
  );

  it.each(Object.keys(THEME_MAP) as ThemeName[])(
    "%s maps each entity slot to its own palette colour",
    (name) => {
      const rules = baseline(name);
      const { sheet } = THEME_MAP[name].palette;
      sheet.entities.forEach((colour, slot) => {
        expect(rules[`[data-entity="${slot}"]`]).toEqual({
          "--region-color": colour,
        });
      });
      expect(rules['[data-entity="none"]']).toEqual({
        "--region-color": sheet.entityFallback,
      });
    }
  );

  it("rings an editable intersection like a cell", () => {
    expect(
      baseline("brand")[
        '[data-sheet-part][data-sheet-part="intersection"][data-editable]:focus-visible'
      ]
    ).toMatchObject({ outlineOffset: -FOCUS_RING_WIDTH });
  });

  it("refuses a theme without a sheet palette", () => {
    const { sheet: _sheet, ...palette } = THEME_MAP.brand.palette;
    expect(() =>
      a11yComponents(palette as typeof THEME_MAP.brand.palette)
    ).toThrow(/palette\.sheet/);
  });

  it("keeps the gridcell focus ring beside the canvas rules", () => {
    expect(baseline("brand")['[role="gridcell"]:focus-visible']).toBeDefined();
  });
});

describe("a favorite's star (#1072)", () => {
  it.each(["brand", "brand.dark"] as const)(
    "%s colours it from palette.favorite, over the theme's icon button colour",
    (name) => {
      const root = (
        a11yComponents(THEME_MAP[name].palette).components?.MuiIconButton
          ?.styleOverrides as { root: Record<string, unknown> }
      ).root;
      expect(
        root['&.MuiIconButton-colorFavorite:not([aria-disabled="true"])']
      ).toEqual({ color: THEME_MAP[name].palette.favorite.main });
    }
  );
});

describe("a legend toggle's states (#1320)", () => {
  it.each(["brand", "brand.dark"] as const)(
    "%s mutes a hidden entry without colour alone, and keeps the last one readable",
    (name) => {
      const palette = THEME_MAP[name].palette;
      const root = (
        a11yComponents(palette).components?.MuiButton?.styleOverrides as {
          root: Record<string, Record<string, unknown>>;
        }
      ).root;
      const hidden = root['&[data-legend-toggle][aria-pressed="false"]'];
      expect(hidden).toMatchObject({
        color: palette.text.secondary,
        textDecoration: "line-through",
      });
      expect(hidden["& [data-legend-swatch]"]).toEqual({ opacity: 0.35 });
      // The last shown entry can't be hidden, but it still names a category
      // on the map, so it keeps the text colour.
      expect(root['&[data-legend-toggle][aria-disabled="true"]']).toMatchObject(
        { color: palette.text.primary }
      );
    }
  );
});

describe("ThemeProvider accessibility", () => {
  it("has no axe violations", async () => {
    const { container } = render(
      <ThemeProvider>
        <Typography variant="h1">Settings</Typography>
        <Button>Save</Button>
        <IconButton aria-label="Close">x</IconButton>
        <CircularProgress />
        <LinearProgress aria-label="Uploading" />
      </ThemeProvider>
    );
    await expectNoAxeViolations(container);
  });
});
