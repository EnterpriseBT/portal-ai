/**
 * Clickable placeholder chips (#1164): each inserts its placeholder into
 * the field it sits under, at the caret. Pure UI; the field owns the text
 * and the caret. A chip doesn't take focus on a mouse press, so the field
 * keeps its caret; from the keyboard, the field restores it.
 */

import React from "react";

import Chip from "@mui/material/Chip";
import { Stack, Typography } from "@portalai/core/ui";

import {
  placeholderToken,
  type TemplatePlaceholder,
} from "./utils/template-insert.util";

const DESCRIPTIONS: Record<TemplatePlaceholder, string> = {
  cursor: "the page cursor (null on the first page)",
  pageNumber: "the page number, as a number",
};

export interface TemplatePlaceholderChipsUIProps {
  placeholders: TemplatePlaceholder[];
  onInsert: (name: TemplatePlaceholder) => void;
  disabled?: boolean;
}

export const TemplatePlaceholderChipsUI: React.FC<
  TemplatePlaceholderChipsUIProps
> = ({ placeholders, onInsert, disabled = false }) => (
  <Stack
    direction="row"
    spacing={1}
    alignItems="center"
    flexWrap="wrap"
    role="group"
    aria-label="Insert a placeholder"
    data-testid="template-placeholder-chips"
  >
    {placeholders.map((name) => (
      <Chip
        key={name}
        size="small"
        // The theme's primary chip tint marks these as tokens to insert.
        color="primary"
        clickable
        disabled={disabled}
        label={
          <Typography component="code" variant="monospace">
            {placeholderToken(name)}
          </Typography>
        }
        aria-label={`Insert ${placeholderToken(name)}, ${DESCRIPTIONS[name]}`}
        onMouseDown={(e: React.MouseEvent) => e.preventDefault()}
        onClick={() => onInsert(name)}
      />
    ))}
  </Stack>
);
