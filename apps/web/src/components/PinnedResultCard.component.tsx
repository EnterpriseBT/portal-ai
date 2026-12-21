import React from "react";

import type { PortalResultListResponsePayload } from "@portalai/core/contracts";
import {
  DateTimeText,
  DetailCard,
  MetadataList,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { ActionSuiteItem } from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";
import TextSnippetOutlinedIcon from "@mui/icons-material/TextSnippetOutlined";
import TableChartOutlinedIcon from "@mui/icons-material/TableChartOutlined";
import InsertChartOutlinedIcon from "@mui/icons-material/InsertChartOutlined";
import MapOutlinedIcon from "@mui/icons-material/MapOutlined";
import PushPinIcon from "@mui/icons-material/PushPin";

import { PinAccessChipUI } from "./PinAccessChip.component";
import { RouterLink } from "./RouterLink.component";
import { TagChipListUI } from "./TagChipList.component";
import { decideActionGate } from "../utils/action-gate.util";
import { pinAccessLabel } from "../utils/pin-access-label.util";

/** A pin list row, with the caller's capabilities on it (#688). */
type PinnedResultRow = PortalResultListResponsePayload["portalResults"][number];

/** The icon for a pin's kind (#312), a plain element rather than a
 *  component of its own. */
function resultTypeIcon(type: string): React.ReactElement {
  if (type === "d3") {
    return <InsertChartOutlinedIcon fontSize="small" color="action" />;
  }
  if (type === "geo") {
    return <MapOutlinedIcon fontSize="small" color="action" />;
  }
  if (type === "data-table") {
    return <TableChartOutlinedIcon fontSize="small" color="action" />;
  }
  return <TextSnippetOutlinedIcon fontSize="small" color="action" />;
}

export interface PinnedResultCardUIProps {
  result: PinnedResultRow;
  onUnpin: (id: string) => void;
  /** The viewer's zone, for the full time on hover or focus (#1407). */
  zone: DisplayZone;
  /** The title's heading level (#794): 2 directly under a page's h1. Default 3. */
  headingLevel?: 2 | 3;
  /** #1072: a control beside the name (the favorite star). */
  titleAction?: React.ReactNode;
}

export const PinnedResultCardUI: React.FC<PinnedResultCardUIProps> = ({
  result,
  onUnpin,
  zone,
  headingLevel,
  titleAction,
}) => {
  const access = pinAccessLabel(result);
  const actions: ActionSuiteItem[] = [
    {
      label: "Unpin",
      icon: <PushPinIcon />,
      onClick: () => onUnpin(result.id),
      // #690: only on pins the caller may delete.
      gate: decideActionGate({ allowed: result.capabilities.delete }),
    },
  ];

  return (
    <DetailCard
      title={result.name}
      icon={resultTypeIcon(result.type)}
      // #794: the card opens its result through its title's link.
      href={`/portal-results/${result.id}`}
      linkComponent={RouterLink}
      headingLevel={headingLevel}
      actions={actions}
      titleAction={titleAction}
      data-testid={`pinned-result-row-${result.id}`}
    >
      <Stack spacing={0.25} alignItems="flex-start">
        {result.portalName && (
          <Typography variant="caption" color="text.secondary">
            from {result.portalName}
          </Typography>
        )}
        {/* #1389: a pin of a view or an entity names its source. */}
        {result.sourceKind && result.sourceKind !== "station" && (
          <Typography
            variant="caption"
            color="text.secondary"
            data-testid="pinned-result-source"
          >
            {result.sourceDeleted
              ? result.sourceKind === "curated_view"
                ? "View deleted"
                : "Entity deleted"
              : `from ${result.sourceName ?? "a deleted source"}`}
          </Typography>
        )}
        <Typography variant="caption" color="text.secondary">
          <DateTimeText value={result.created} zone={zone} variant="relative" />
        </Typography>
        {/* #640/#1248: whose access the pin's data runs with. */}
        {access && (
          <PinAccessChipUI
            kind={access.kind}
            name={access.name}
            warning={access.warning}
            data-testid="pinned-result-definer"
          />
        )}
      </Stack>
      {/* #1070: labelled like the other cards' Tags row. */}
      <MetadataList
        items={[
          {
            label: "Tags",
            value: <TagChipListUI tags={result.tags} />,
            variant: "chip",
            hidden: !result.tags?.length,
          },
        ]}
      />
    </DetailCard>
  );
};
