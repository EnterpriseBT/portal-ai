import React from "react";

import { DateTimeText, DetailCard, Typography } from "@portalai/core/ui";
import type { ActionSuiteItem } from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";
import DeleteIcon from "@mui/icons-material/Delete";

import { decideActionGate } from "../utils/action-gate.util";
import { RouterLink } from "./RouterLink.component";

interface PortalCardUIProps {
  id: string;
  name: string;
  created: number;
  lastOpened: number | null;
  /** The viewer's zone, for the full time on hover or focus (#1407). */
  zone: DisplayZone;
  /** #690: the portal's `capabilities.delete`. */
  canDelete: boolean;
  onDelete: (id: string) => void;
}

export const PortalCardUI: React.FC<PortalCardUIProps> = ({
  id,
  name,
  created,
  zone,
  lastOpened,
  canDelete,
  onDelete,
}) => {
  const actions: ActionSuiteItem[] = [
    {
      label: "Delete",
      icon: <DeleteIcon />,
      onClick: () => onDelete(id),
      color: "error",
      gate: decideActionGate({ allowed: canDelete }),
    },
  ];

  return (
    <DetailCard
      title={name}
      // #794: the card opens its portal through its title's link.
      href={`/portals/${id}`}
      linkComponent={RouterLink}
      actions={actions}
      data-testid={`portal-card-${id}`}
    >
      <Typography variant="caption" color="text.secondary">
        {lastOpened ? "Opened " : "Created "}
        <DateTimeText
          value={lastOpened ?? created}
          zone={zone}
          variant="relative"
        />
      </Typography>
    </DetailCard>
  );
};
