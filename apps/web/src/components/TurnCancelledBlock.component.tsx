import React from "react";
import Box from "@mui/material/Box";

import { StatusMessage } from "@portalai/core/ui";

import type { TurnCancelledBlockContent } from "@portalai/core/contracts";

// #1244: the end of an answer someone cancelled. What it shows above this
// ran before the cancel, and stays: a cancel stops the answer, it undoes
// nothing.

export interface TurnCancelledBlockUIProps {
  content: TurnCancelledBlockContent;
}

export const TURN_CANCELLED_MESSAGE =
  "You cancelled this answer. Anything shown above it ran before you cancelled; jobs it started keep running.";

export const TurnCancelledBlockUI: React.FC<TurnCancelledBlockUIProps> = () => (
  <Box data-testid="turn-cancelled-block">
    <StatusMessage variant="info" message={TURN_CANCELLED_MESSAGE} />
  </Box>
);
