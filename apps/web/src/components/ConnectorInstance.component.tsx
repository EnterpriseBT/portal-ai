import React from "react";

import { UseQueryResult } from "@tanstack/react-query";
import type {
  ConnectorInstanceApi,
  ConnectorInstanceListRequestQuery,
  ConnectorInstanceListResponsePayload,
  ConnectorInstanceListWithDefinitionResponsePayload,
  ConnectorInstanceGetResponsePayload,
  ObjectCapabilities,
} from "@portalai/core/contracts";
import type { ConnectorDefinition } from "@portalai/core/models";
import { DateTimeText, DetailCard, MetadataList } from "@portalai/core/ui";
import type { ActionSuiteItem } from "@portalai/core/ui";
import { type DisplayZone } from "@portalai/core/utils";
import Chip from "@mui/material/Chip";
import DeleteIcon from "@mui/icons-material/Delete";
import { upperFirst } from "lodash-es";

import { sdk } from "../api/sdk";
import { ApiError } from "../utils";
import { RouterLink } from "./RouterLink.component";
import { TagChipListUI } from "./TagChipList.component";
import { ConnectorAvatarUI } from "./ConnectorAvatar.component";

export interface ConnectorInstanceDataListProps {
  query: ConnectorInstanceListRequestQuery;
  children: (
    data: UseQueryResult<ConnectorInstanceListResponsePayload, ApiError>
  ) => React.ReactNode;
}

export const ConnectorInstanceDataList = (
  props: ConnectorInstanceDataListProps
) => {
  const res = sdk.connectorInstances.list(props.query);
  return props.children(res);
};

export interface ConnectorInstanceWithDefinitionDataListProps {
  query: ConnectorInstanceListRequestQuery;
  children: (
    data: UseQueryResult<
      ConnectorInstanceListWithDefinitionResponsePayload,
      ApiError
    >
  ) => React.ReactNode;
}

export const ConnectorInstanceWithDefinitionDataList = (
  props: ConnectorInstanceWithDefinitionDataListProps
) => {
  const res = sdk.connectorInstances.listWithDefinition(props.query);
  return props.children(res);
};

export interface ConnectorInstanceDataItemProps {
  id: string;
  children: (
    data: UseQueryResult<ConnectorInstanceGetResponsePayload, ApiError>
  ) => React.ReactNode;
}

export const ConnectorInstanceDataItem = (
  props: ConnectorInstanceDataItemProps
) => {
  const res = sdk.connectorInstances.get(props.id);
  return props.children(res);
};

const STATUS_COLOR: Record<
  string,
  "success" | "error" | "warning" | "default"
> = {
  active: "success",
  error: "error",
  pending: "warning",
  inactive: "default",
};

export interface ConnectorInstanceCardUIProps {
  /** A list row, with the caller's `capabilities` on it (#689). */
  connectorInstance: ConnectorInstanceApi & {
    capabilities: ObjectCapabilities;
  };
  connectorDefinition?: ConnectorDefinition;
  /** The zone the last sync date is in (#1407). */
  zone: DisplayZone;
  /** Where the card leads (#794): its title links there. */
  href?: string;
  onDelete?: (connectorInstance: ConnectorInstanceApi) => void;
  /** The title's heading level (#794): 2 directly under a page's h1. Default 3. */
  headingLevel?: 2 | 3;
  /** #1072: a control beside the name (the favorite star). */
  titleAction?: React.ReactNode;
}

export const ConnectorInstanceCardUI = ({
  connectorInstance: ci,
  connectorDefinition: cd,
  zone,
  href,
  onDelete,
  headingLevel,
  titleAction,
}: ConnectorInstanceCardUIProps) => {
  const actions: ActionSuiteItem[] = [];
  if (onDelete && ci.capabilities.delete) {
    actions.push({
      label: "Delete",
      icon: <DeleteIcon />,
      onClick: () => onDelete(ci),
      color: "error",
    });
  }

  return (
    <DetailCard
      title={ci.name}
      icon={<ConnectorAvatarUI slug={cd?.slug} label={ci.name} />}
      titleAction={titleAction}
      href={href}
      linkComponent={RouterLink}
      headingLevel={headingLevel}
      actions={actions.length > 0 ? actions : undefined}
    >
      <MetadataList
        items={[
          {
            label: "Status",
            value: (
              <Chip
                label={upperFirst(ci.status)}
                size="small"
                color={STATUS_COLOR[ci.status] ?? "default"}
                variant="outlined"
              />
            ),
            variant: "chip",
          },
          { label: "Connector", value: cd?.display ?? "Unknown connector" },
          {
            label: "Last sync",
            value: ci.lastSyncAt ? (
              <DateTimeText
                value={ci.lastSyncAt}
                zone={zone}
                precision="date"
                variant="absolute-bare"
              />
            ) : (
              ""
            ),
            hidden: !ci.lastSyncAt,
          },
          {
            label: "Error",
            value: ci.lastErrorMessage ?? "",
            hidden: !(ci.status === "error" && ci.lastErrorMessage),
          },
          {
            label: "Tags",
            value: <TagChipListUI tags={ci.tags} />,
            variant: "chip",
            hidden: !ci.tags?.length,
          },
        ]}
      />
    </DetailCard>
  );
};
