import React from "react";

import GroupsOutlinedIcon from "@mui/icons-material/GroupsOutlined";
import PersonOutlineIcon from "@mui/icons-material/PersonOutline";
import VisibilityOutlinedIcon from "@mui/icons-material/VisibilityOutlined";
import type { PinDefinerPrincipalType } from "@portalai/core/models";

/** #1248: the icon for whose access a pin runs with. Decorative: its text
 *  always names the access. */
export function accessIcon(kind: PinDefinerPrincipalType): React.ReactElement {
  if (kind === "group") {
    return <GroupsOutlinedIcon aria-hidden fontSize="small" />;
  }
  if (kind === "viewer") {
    return <VisibilityOutlinedIcon aria-hidden fontSize="small" />;
  }
  return <PersonOutlineIcon aria-hidden fontSize="small" />;
}

/** #1248: whose access a pin runs with, in a few words. */
export function accessName(access: {
  kind: PinDefinerPrincipalType;
  /** The person or group; null for each viewer. */
  name: string | null;
  /** The person is the caller. */
  isCaller?: boolean;
  /** The group was deleted. */
  deleted?: boolean;
}): string {
  if (access.kind === "viewer") return "Each viewer";
  if (access.kind === "group") {
    return access.deleted
      ? "A deleted group (no data)"
      : `${access.name} (group)`;
  }
  return access.isCaller ? "Yours" : `${access.name}'s`;
}
