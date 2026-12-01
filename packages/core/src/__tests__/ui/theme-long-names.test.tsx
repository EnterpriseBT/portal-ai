/**
 * #1139 adversarial walk: a long portal name (120 characters) ran past the
 * dashboard start box in its picker chip at phone width, pushing Start onto
 * its own line, and the header's Open Portal menu clipped it with no
 * ellipsis. The themes keep a chip inside its container (MUI's chip label
 * already ellipsizes) and cap a menu's width; GatedMenu's rows don't wrap,
 * so a long label ends in an ellipsis instead of being cut.
 *
 * jsdom has no layout, so the walk measures the overflow; these pin the
 * theme and the rows' styles.
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import { jest } from "@jest/globals";

import { Chip } from "@mui/material";
import { GatedMenu } from "../../ui/GatedMenu";
import {
  THEME_MAP,
  ThemeProvider,
  type ThemeName,
} from "../../ui/ThemeProvider";

const LONG_NAME = "Adv" + "L".repeat(117);

type Overrides = Record<string, Record<string, unknown> | undefined>;
const overrides = (name: ThemeName, component: "MuiChip" | "MuiMenu") =>
  THEME_MAP[name].components?.[component]?.styleOverrides as Overrides;

describe.each(Object.keys(THEME_MAP) as ThemeName[])(
  "%s long names (#1139)",
  (name) => {
    it("keeps a chip inside its container", () => {
      expect(overrides(name, "MuiChip").root?.maxWidth).toBe("100%");
      render(
        <ThemeProvider defaultTheme={name}>
          <Chip label={LONG_NAME} />
        </ThemeProvider>
      );
      const chip = screen.getByText(LONG_NAME).closest(".MuiChip-root")!;
      expect(window.getComputedStyle(chip).maxWidth).toBe("100%");
    });

    // The cap keeps MUI's own viewport margin: a bare 480px would replace
    // it and push the menu off a phone's screen.
    it("caps a menu's width, never past the viewport's margin", () => {
      expect(overrides(name, "MuiMenu").paper?.maxWidth).toBe(
        "min(480px, calc(100% - 32px))"
      );
    });

    it("ends a long menu row in an ellipsis rather than wrapping or cutting it", () => {
      const anchor = document.createElement("button");
      document.body.appendChild(anchor);
      render(
        <ThemeProvider defaultTheme={name}>
          <GatedMenu
            anchorEl={anchor}
            open
            onClose={jest.fn()}
            items={[{ label: LONG_NAME, description: LONG_NAME, href: "/x" }]}
          />
        </ThemeProvider>
      );
      const row = screen.getByRole("menuitem");
      const texts = row.querySelectorAll(".MuiTypography-noWrap");
      expect(texts).toHaveLength(2);
      texts.forEach((text) =>
        expect(window.getComputedStyle(text).textOverflow).toBe("ellipsis")
      );
    });
  }
);
