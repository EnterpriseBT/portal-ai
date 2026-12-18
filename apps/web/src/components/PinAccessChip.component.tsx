import React from "react";

import Chip from "@mui/material/Chip";
import type { PinDefinerPrincipalType } from "@portalai/core/models";

import { accessIcon } from "../utils/pin-access.util";

export interface PinAccessChipUIProps {
  /** Whose access: picks the icon. */
  kind: PinDefinerPrincipalType;
  /** The access, in bold. */
  name: string;
  /** A lead-in before the name ("Current:"). */
  prefix?: string;
  /** The access is gone (a deleted group). */
  warning?: boolean;
  id?: string;
  "data-testid"?: string;
}

/** #1248: whose access a pin runs with, as a small chip with its icon. */
export const PinAccessChipUI: React.FC<PinAccessChipUIProps> = ({
  kind,
  name,
  prefix,
  warning = false,
  id,
  "data-testid": testId,
}) => (
  <Chip
    component="span"
    size="small"
    variant="outlined"
    color={warning ? "warning" : "default"}
    icon={accessIcon(kind)}
    id={id}
    data-testid={testId}
    label={
      <span>
        {prefix ? `${prefix} ` : ""}
        <strong>{name}</strong>
      </span>
    }
  />
);
