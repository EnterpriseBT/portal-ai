/**
 * Clickable chips that insert a token into the field they sit under, at
 * the caret (#1164): GraphQL `$variables` under the query, `{{cursor}}` /
 * `{{pageNumber}}` under the variables. Pure UI; the field owns the text and
 * the caret. A chip doesn't take focus on a mouse press, so the field keeps
 * its caret; from the keyboard, the field restores it.
 */

import React from "react";

import Chip from "@mui/material/Chip";
import type { StackProps } from "@mui/material/Stack";
import { Stack, Typography } from "@portalai/core/ui";

export interface InsertToken {
  /** What's inserted, and the chip's text. */
  token: string;
  /** What the token is, for the chip's accessible name. */
  description: string;
}

export interface InsertTokenChipsUIProps {
  tokens: InsertToken[];
  /** The group's accessible name, e.g. "Insert a variable". */
  groupLabel: string;
  onInsert: (token: string) => void;
  disabled?: boolean;
  /** A row by default; a column beside the field it pairs with. */
  direction?: StackProps["direction"];
}

export const InsertTokenChipsUI: React.FC<InsertTokenChipsUIProps> = ({
  tokens,
  groupLabel,
  onInsert,
  disabled = false,
  direction = "row",
}) => (
  <Stack
    direction={direction}
    spacing={1}
    useFlexGap
    flexWrap="wrap"
    alignItems="flex-start"
    role="group"
    aria-label={groupLabel}
    data-testid="insert-token-chips"
  >
    {tokens.map(({ token, description }) => (
      <Chip
        key={token}
        size="small"
        // The theme's primary chip tint marks these as tokens to insert.
        color="primary"
        clickable
        disabled={disabled}
        label={
          <Typography component="code" variant="monospace">
            {token}
          </Typography>
        }
        aria-label={`Insert ${token}, ${description}`}
        onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
        onClick={() => onInsert(token)}
      />
    ))}
  </Stack>
);
