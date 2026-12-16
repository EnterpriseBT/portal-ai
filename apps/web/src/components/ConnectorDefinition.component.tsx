import {
  ConnectorDefinitionGetResponsePayload,
  ConnectorDefinitionListRequestQuery,
  ConnectorDefinitionListResponsePayload,
} from "@portalai/core/contracts";
import React from "react";
import { sdk } from "../api/sdk";
import { UseQueryResult } from "@tanstack/react-query";
import { ConnectorDefinition } from "@portalai/core/models";
import { ApiError } from "../utils";
import { TYPE_INACTIVE_REASON } from "../utils/connector-type.util";
import { ConnectorAvatarUI } from "./ConnectorAvatar.component";
import { DetailCard, MetadataList, Stack } from "@portalai/core/ui";
import type { ActionSuiteItem } from "@portalai/core/ui";
import Chip from "@mui/material/Chip";
import LinkIcon from "@mui/icons-material/Link";

export interface ConnectorDefinitionDataListProps {
  query: ConnectorDefinitionListRequestQuery;
  children: (
    data: UseQueryResult<ConnectorDefinitionListResponsePayload, ApiError>
  ) => React.ReactNode;
}

export const ConnectorDefinitionDataList = (
  props: ConnectorDefinitionDataListProps
) => {
  const res = sdk.connectorDefinitions.list(props.query);
  return props.children(res);
};

export interface ConnectorDefinitionDataItemProps {
  id: string;
  children: (
    data: UseQueryResult<ConnectorDefinitionGetResponsePayload, ApiError>
  ) => React.ReactNode;
}

export const ConnectorDefinitionDataItem = (
  props: ConnectorDefinitionDataItemProps
) => {
  const res = sdk.connectorDefinitions.get(props.id);
  return props.children(res);
};

export interface ConnectorDefinitionItemProps {
  connectorDefinition: ConnectorDefinition;
  children: (data: ConnectorDefinition) => React.ReactNode;
}

export const ConnectorDefinitionItem = (
  props: ConnectorDefinitionItemProps
) => {
  return props.children(props.connectorDefinition);
};

export interface ConnectorDefinitionCardUIProps {
  connectorDefinition: ConnectorDefinition;
  /** The caller may create connector instances (#689). Omitted = no. */
  canConnect?: boolean;
  onConnect?: (connectorDefinition: ConnectorDefinition) => void;
  /** The title's heading level (#794): 2 directly under a page's h1. Default 3. */
  headingLevel?: 2 | 3;
}

export const ConnectorDefinitionCardUI = ({
  connectorDefinition: cd,
  canConnect = false,
  onConnect,
  headingLevel,
}: ConnectorDefinitionCardUIProps) => {
  const capabilities = (["sync", "read", "write", "push"] as const).filter(
    (c) => cd.capabilityFlags[c]
  );

  // #689: Connect is an owned create. #1276: a type the install doesn't
  // offer stays in the catalog with a disabled "Inactive" button saying why,
  // so people can see what the install could offer.
  const actions: ActionSuiteItem[] = !canConnect
    ? []
    : cd.isActive
      ? [
          {
            label: "Connect",
            icon: <LinkIcon />,
            onClick: () => onConnect?.(cd),
            variant: "contained",
          },
        ]
      : [
          {
            label: "Inactive",
            onClick: () => undefined,
            gate: { kind: "disable", reason: TYPE_INACTIVE_REASON },
          },
        ];

  return (
    <DetailCard
      title={cd.display}
      headingLevel={headingLevel}
      icon={<ConnectorAvatarUI slug={cd.slug} label={cd.display} />}
      actions={actions.length > 0 ? actions : undefined}
    >
      <MetadataList
        items={[
          {
            label: "Status",
            value: (
              <Chip
                label={cd.isActive ? "Active" : "Inactive"}
                size="small"
                color={cd.isActive ? "success" : "default"}
                variant="outlined"
              />
            ),
            variant: "chip",
          },
          { label: "Category", value: cd.category },
          { label: "Auth", value: cd.authType },
          { label: "Version", value: `v${cd.version}` },
          {
            label: "Capabilities",
            value: (
              <Stack direction="row" spacing={0.5}>
                {capabilities.map((cap) => (
                  <Chip key={cap} label={cap} size="small" variant="outlined" />
                ))}
              </Stack>
            ),
            variant: "chip",
            hidden: capabilities.length === 0,
          },
        ]}
      />
    </DetailCard>
  );
};
