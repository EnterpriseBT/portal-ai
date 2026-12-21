import { useCallback, useState } from "react";
import type { ComponentType } from "react";

import {
  Box,
  CardList,
  Icon,
  IconName,
  EmptyState,
  PageHeader,
  Stack,
  Tab,
  TabPanel,
  Tabs,
  useTabs,
} from "@portalai/core/ui";
import type { ConnectorDefinition } from "@portalai/core/models";
import type {
  ConnectorDefinitionListRequestQuery,
  ConnectorInstanceApi,
  ConnectorInstanceListRequestQuery,
} from "@portalai/core/contracts";
import { useNavigate } from "@tanstack/react-router";

import { sdk } from "../api/sdk";
import { connectorInstanceDeleteKeys } from "../utils/delete-invalidation.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { useCapabilities } from "../utils/use-capabilities.util";
import { useConnectorCreateParam } from "../utils/use-connector-create-param.util";
import { UnauthorizedState } from "../components/UnauthorizedState.component";
import {
  ConnectorDefinitionCardUI,
  ConnectorDefinitionDataList,
} from "../components/ConnectorDefinition.component";
import {
  ConnectorInstanceCardUI,
  ConnectorInstanceWithDefinitionDataList,
} from "../components/ConnectorInstance.component";
import DataResult from "../components/DataResult.component";
import { DeleteConnectorInstanceDialog } from "../components/DeleteConnectorInstanceDialog.component";
import { EmptyResults } from "../components/EmptyResults.component";
import { emptyListHelp } from "../utils/empty-list-help.util";
import {
  PaginationToolbar,
  usePagination,
} from "../components/PaginationToolbar.component";
import { SyncTotal } from "../components/SyncTotal.component";
import { FileUploadConnectorWorkflow } from "../workflows/FileUploadConnector";
import { GoogleSheetsConnectorWorkflow } from "../workflows/GoogleSheetsConnector";
import { MicrosoftExcelConnectorWorkflow } from "../workflows/MicrosoftExcelConnector";
import { RestApiConnectorWorkflow } from "../workflows/RestApiConnector";
import { SandboxConnectorWorkflow } from "../workflows/SandboxConnector";
import { useTagFilter } from "../utils/use-tag-filter.util";
import { FAVORITE_FILTER } from "../utils/favorite-filter.util";
import { FavoriteToggle } from "../components/FavoriteToggle.component";
import { FavoritesEmptyResults } from "../components/FavoritesEmptyResults.component";

export interface ConnectorWorkflowProps {
  open: boolean;
  onClose: () => void;
  organizationId: string;
  connectorDefinitionId: string;
}

const WORKFLOW_REGISTRY: Record<
  string,
  ComponentType<ConnectorWorkflowProps>
> = {
  "file-upload": FileUploadConnectorWorkflow,
  "google-sheets": GoogleSheetsConnectorWorkflow,
  "microsoft-excel": MicrosoftExcelConnectorWorkflow,
  "rest-api": RestApiConnectorWorkflow,
  sandbox: SandboxConnectorWorkflow,
};

export const ConnectorView = () => {
  const zone = useViewerTimeZone();
  const { tabsProps, getTabProps, getTabPanelProps } = useTabs();
  const navigate = useNavigate();
  const { canOnResource, capabilitiesKnown } = useCapabilities();

  // #630: the two tabs stay visible; each is gated by the **object read** of the
  // data it shows — Connected on `connector_instance`, Catalog on the global
  // `connector_definition` registry. A gated tab renders an unauthorized panel
  // rather than hiding. Optimistic while the current-org query loads.
  const canReadInstances =
    !capabilitiesKnown || canOnResource("connector_instance", "read");
  const canReadCatalog =
    !capabilitiesKnown || canOnResource("connector_definition", "read");
  // #689: Connect starts a workflow that ends in an owned create of a
  // connector instance; unlike the read gates above, an action fails closed.
  const canCreateInstances = canOnResource("connector_instance", "create");

  const [workflowOpen, setWorkflowOpen] = useState(false);
  const [selectedConnectorDefinitionId, setSelectedConnectorDefinitionId] =
    useState<string | null>(null);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const deleteMutation = sdk.connectorInstances.delete(deleteTarget?.id ?? "");
  const impactQuery = sdk.connectorInstances.impact(deleteTarget?.id ?? "", {
    enabled: deleteDialogOpen && !!deleteTarget,
  });

  const handleDeleteClick = useCallback((ci: ConnectorInstanceApi) => {
    setDeleteTarget({ id: ci.id, name: ci.name });
    setDeleteDialogOpen(true);
  }, []);

  const handleDeleteConfirm = useCallback(() => {
    deleteMutation.mutate(undefined, {
      invalidate: connectorInstanceDeleteKeys(),
      onSuccess: () => {
        setDeleteDialogOpen(false);
        setDeleteTarget(null);
      },
    });
  }, [deleteMutation]);

  const { data: orgData } = sdk.organizations.current();
  const organizationId = orgData?.organization.id ?? "";

  const handleConnect = useCallback((cd: ConnectorDefinition) => {
    setSelectedConnectorDefinitionId(cd.id);
    setSelectedSlug(cd.slug);
    setWorkflowOpen(true);
  }, []);

  // #1076: `?create=<workflow slug>`, the command palette's Import a file.
  useConnectorCreateParam({
    canReadCatalog,
    capabilitiesKnown,
    hasWorkflow: (slug) => !!WORKFLOW_REGISTRY[slug],
    onConnect: handleConnect,
  });

  const handleCloseWorkflow = useCallback(() => {
    setWorkflowOpen(false);
    setSelectedConnectorDefinitionId(null);
    setSelectedSlug(null);
  }, []);

  // --- Instance pagination (Tab 0) ---
  const tagFilter = useTagFilter();
  const instancePagination = usePagination({
    defaultSortBy: "created",
    defaultSortOrder: "desc",
    limit: 10,
    sortFields: [
      { field: "name", label: "Name" },
      { field: "status", label: "Status" },
      { field: "created", label: "Created" },
    ],
    filters: [
      FAVORITE_FILTER,
      {
        type: "multi-select",
        field: "status",
        label: "Status",
        options: [
          { label: "Active", value: "active" },
          { label: "Inactive", value: "inactive" },
          { label: "Error", value: "error" },
          { label: "Pending", value: "pending" },
        ],
      },
      tagFilter,
    ],
  });

  // --- Definition pagination (Tab 1) ---
  const catalogPagination = usePagination({
    defaultSortBy: "display",
    defaultSortOrder: "asc",
    limit: 5,
    sortFields: [
      { field: "display", label: "Name" },
      { field: "category", label: "Category" },
      { field: "created", label: "Created" },
    ],
    filters: [
      {
        type: "boolean",
        field: "isActive",
        // #1276: every type shows by default, inactive ones included, so
        // people can see what the install could offer.
        defaultValue: [],
        label: "Active",
      },
    ],
  });

  return (
    <Box>
      <PageHeader
        breadcrumbs={[
          { label: "Dashboard", href: "/" },
          { label: "Connectors" },
        ]}
        onNavigate={(href) => navigate({ to: href })}
        title="Connectors"
        icon={<Icon name={IconName.MemoryChip} />}
      />
      <Tabs {...tabsProps}>
        <Tab label="Connected" {...getTabProps(0)} />
        <Tab label="Catalog" {...getTabProps(1)} />
      </Tabs>

      <TabPanel {...getTabPanelProps(0)}>
        {!canReadInstances ? (
          <UnauthorizedState message="You don't have permission to view connectors." />
        ) : (
          <Stack spacing={2}>
            <PaginationToolbar {...instancePagination.toolbarProps} />
            <ConnectorInstanceWithDefinitionDataList
              query={
                {
                  ...instancePagination.queryParams,
                  include: "tags",
                } as ConnectorInstanceListRequestQuery
              }
            >
              {(response) => (
                <SyncTotal
                  total={response.data?.total}
                  setTotal={instancePagination.setTotal}
                >
                  <DataResult results={{ connectorInstances: response }}>
                    {({ connectorInstances }) =>
                      connectorInstances.total === 0 ? (
                        instancePagination.isOnlyFilter(
                          FAVORITE_FILTER.field
                        ) ? (
                          <FavoritesEmptyResults noun="connector" />
                        ) : instancePagination.isFiltered ? (
                          <EmptyResults />
                        ) : (
                          <EmptyState
                            icon={<Icon name={IconName.MemoryChip} />}
                            title="No connectors found"
                            {...emptyListHelp("connectors")}
                          />
                        )
                      ) : (
                        <CardList aria-label="Connectors">
                          {connectorInstances.connectorInstances.map((ci) => (
                            <ConnectorInstanceCardUI
                              key={ci.id}
                              zone={zone}
                              connectorInstance={ci}
                              connectorDefinition={
                                ci.connectorDefinition ?? undefined
                              }
                              href={`/connectors/${ci.id}`}
                              headingLevel={2}
                              onDelete={handleDeleteClick}
                              titleAction={
                                <FavoriteToggle
                                  target={{
                                    type: "connector_instance",
                                    id: ci.id,
                                  }}
                                  name={ci.name}
                                  isFavorite={ci.isFavorite ?? false}
                                />
                              }
                            />
                          ))}
                        </CardList>
                      )
                    }
                  </DataResult>
                </SyncTotal>
              )}
            </ConnectorInstanceWithDefinitionDataList>
          </Stack>
        )}
      </TabPanel>

      <TabPanel {...getTabPanelProps(1)}>
        {!canReadCatalog ? (
          <UnauthorizedState message="You don't have permission to view the connector catalog." />
        ) : (
          <Stack spacing={2}>
            <PaginationToolbar {...catalogPagination.toolbarProps} />
            <ConnectorDefinitionDataList
              query={
                catalogPagination.queryParams as ConnectorDefinitionListRequestQuery
              }
            >
              {(response) => (
                <SyncTotal
                  total={response.data?.total}
                  setTotal={catalogPagination.setTotal}
                >
                  <DataResult results={{ connectorDefinitions: response }}>
                    {({ connectorDefinitions }) =>
                      connectorDefinitions.total === 0 ? (
                        catalogPagination.isFiltered ? (
                          <EmptyResults />
                        ) : (
                          <EmptyState
                            icon={<Icon name={IconName.MemoryChip} />}
                            title="No connector definitions found"
                            {...emptyListHelp("connectorDefinitions")}
                          />
                        )
                      ) : (
                        <CardList aria-label="Connector catalog">
                          {connectorDefinitions.connectorDefinitions.map(
                            (cd) => (
                              <ConnectorDefinitionCardUI
                                key={cd.id}
                                connectorDefinition={cd}
                                canConnect={canCreateInstances}
                                onConnect={handleConnect}
                                headingLevel={2}
                              />
                            )
                          )}
                        </CardList>
                      )
                    }
                  </DataResult>
                </SyncTotal>
              )}
            </ConnectorDefinitionDataList>
          </Stack>
        )}
      </TabPanel>

      {selectedConnectorDefinitionId &&
        selectedSlug &&
        (() => {
          const WorkflowComponent = WORKFLOW_REGISTRY[selectedSlug];
          if (!WorkflowComponent) return null;
          return (
            <WorkflowComponent
              open={workflowOpen}
              onClose={handleCloseWorkflow}
              organizationId={organizationId}
              connectorDefinitionId={selectedConnectorDefinitionId}
            />
          );
        })()}

      <DeleteConnectorInstanceDialog
        open={deleteDialogOpen}
        onClose={() => {
          setDeleteDialogOpen(false);
          setDeleteTarget(null);
        }}
        connectorInstanceName={deleteTarget?.name ?? ""}
        onConfirm={handleDeleteConfirm}
        isPending={deleteMutation.isPending}
        impact={impactQuery.data ?? null}
        isLoadingImpact={impactQuery.isLoading && deleteDialogOpen}
      />
    </Box>
  );
};
