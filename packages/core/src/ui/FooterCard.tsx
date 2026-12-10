import React from "react";
import Card from "@mui/material/Card";
import CardContent from "@mui/material/CardContent";

import Stack from "@mui/material/Stack";

export interface FooterCardProps {
  /** The card's body: its heading, description and details. */
  children: React.ReactNode;
  /** Pinned to the card's bottom edge (#1180), so in a grid of cards the
   *  same control sits at the same height in every card of a row. */
  footer: React.ReactNode;
  /** Space between the body's and the footer's own items, in theme units. */
  spacing?: number;
  variant?: "outlined" | "elevation";
  className?: string;
  [key: `data-${string}`]: string;
}

/**
 * A card that fills its grid cell and keeps its footer at the bottom
 * (#1180): the body grows, so cards of different body lengths in one row
 * still line their footers up.
 */
export const FooterCard = React.forwardRef<HTMLDivElement, FooterCardProps>(
  (
    { children, footer, spacing = 1, variant = "outlined", className, ...rest },
    ref
  ) => (
    // The flex column is the layout this component exists for, so it stays
    // here rather than in the theme: every other card keeps block layout.
    <Card
      ref={ref}
      variant={variant}
      className={className}
      sx={{ height: "100%", display: "flex", flexDirection: "column" }}
      {...rest}
    >
      <CardContent
        sx={{
          flexGrow: 1,
          display: "flex",
          flexDirection: "column",
          gap: spacing,
        }}
      >
        <Stack spacing={spacing} sx={{ flexGrow: 1 }}>
          {children}
        </Stack>
        <Stack spacing={spacing}>{footer}</Stack>
      </CardContent>
    </Card>
  )
);
FooterCard.displayName = "FooterCard";
