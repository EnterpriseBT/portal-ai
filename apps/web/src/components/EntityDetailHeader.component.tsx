import React from "react";

import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import PushPinIcon from "@mui/icons-material/PushPin";

import { isSessionGenerated } from "@portalai/core/models";
import {
  DateTimeText,
  GatedButton,
  Icon,
  IconName,
  MetadataList,
  PageHeader,
} from "@portalai/core/ui";

import { SessionGeneratedChipUI } from "./SessionGeneratedChip.component";

import type { ConnectorEntityGetResponsePayload } from "@portalai/core/contracts";
import type { ActionGate, MetadataItem } from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";

export interface EntityDetailHeaderUIProps {
  entity: ConnectorEntityGetResponsePayload["connectorEntity"];
  /** The zone the last sync time is in (#1407). */
  zone: DisplayZone;
  connectorInstanceName?: string;
  recordCount?: number;
  lastSyncAt?: number | null;
  /** #1115: the entity's Tags row, appended last to its metadata list. */
  tagsItem?: MetadataItem;
  editGate: ActionGate;
  deleteGate: ActionGate;
  /** #1368: Create view; omitted = no Create view action. */
  createViewGate?: ActionGate;
  onOpenCreateView?: () => void;
  /** #1389: Pin the entity; omitted = no Pin action. */
  pinGate?: ActionGate;
  onPin?: () => void;
  onOpenEditDialog?: () => void;
  onOpenDeleteDialog?: () => void;
  onNavigate: (href: string) => void;
}

/** The entity page's header: breadcrumbs, title, actions and metadata. */
export const EntityDetailHeaderUI: React.FC<EntityDetailHeaderUIProps> = ({
  entity,
  zone,
  connectorInstanceName,
  recordCount,
  lastSyncAt,
  tagsItem,
  editGate,
  deleteGate,
  createViewGate = { kind: "allow" },
  onOpenCreateView,
  pinGate = { kind: "allow" },
  onPin,
  onOpenEditDialog,
  onOpenDeleteDialog,
  onNavigate,
}) => (
  <PageHeader
    breadcrumbs={[
      { label: "Dashboard", href: "/" },
      { label: "Entities", href: "/entities" },
      { label: entity.label },
    ]}
    onNavigate={onNavigate}
    title={entity.label}
    icon={<Icon name={IconName.DataObject} />}
    primaryAction={
      editGate.kind === "hide" ? undefined : (
        <GatedButton
          variant="contained"
          startIcon={<EditIcon />}
          onClick={() => onOpenEditDialog?.()}
          gate={editGate}
        >
          Edit
        </GatedButton>
      )
    }
    secondaryActions={[
      ...(onOpenCreateView
        ? [
            {
              label: "Create view",
              icon: <Icon name={IconName.Layers} />,
              onClick: onOpenCreateView,
              gate: createViewGate,
            },
          ]
        : []),
      ...(onPin
        ? [
            {
              label: "Pin",
              icon: <PushPinIcon />,
              onClick: onPin,
              gate: pinGate,
            },
          ]
        : []),
      {
        label: "Delete",
        icon: <DeleteIcon />,
        onClick: () => onOpenDeleteDialog?.(),
        color: "error" as const,
        gate: deleteGate,
      },
    ]}
  >
    <MetadataList
      direction="vertical"
      layout="responsive"
      items={[
        { label: "Key", value: entity.key, variant: "mono" },
        {
          label: "Connector",
          value: connectorInstanceName ?? "",
          hidden: !connectorInstanceName,
        },
        {
          label: "Records",
          value: recordCount != null ? recordCount.toLocaleString() : "",
          hidden: recordCount == null,
        },
        {
          label: "Last sync",
          value: lastSyncAt ? (
            <DateTimeText value={lastSyncAt} zone={zone} />
          ) : (
            ""
          ),
          hidden: !lastSyncAt,
        },
        {
          // #641: provenance only; the entity is still its creator's.
          label: "Provenance",
          value: <SessionGeneratedChipUI />,
          variant: "chip",
          hidden: !isSessionGenerated(entity),
        },
        ...(tagsItem ? [tagsItem] : []),
      ]}
    />
  </PageHeader>
);
