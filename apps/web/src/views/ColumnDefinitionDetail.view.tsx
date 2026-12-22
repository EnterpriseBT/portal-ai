import React, { useState, useCallback, useMemo } from "react";

import type {
  ColumnDefinitionGetResponsePayload,
  ColumnDefinitionUpdateRequestBody,
  ConnectorEntityListRequestQuery,
  FieldMappingCreateRequestBody,
  FieldMappingListRequestQuery,
  FieldMappingListWithConnectorEntityResponsePayload,
  FieldMappingWithConnectorEntity,
  FieldMappingUpdateRequestBody,
} from "@portalai/core/contracts";
import {
  DateTimeText,
  Box,
  DataTable,
  GatedButton,
  GatedIconButton,
  Icon,
  IconName,
  MetadataList,
  EmptyState,
  PageHeader,
  PageSection,
  Stack,
  useColumnConfig,
} from "@portalai/core/ui";
import type { ColumnConfig, DataTableColumn } from "@portalai/core/ui";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";
import AddIcon from "@mui/icons-material/Add";
import CheckIcon from "@mui/icons-material/Check";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";

import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { sdk, queryKeys } from "../api/sdk";
import { RouterLink } from "../components/RouterLink.component";
import { toServerError } from "../utils/api.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { decideActionGate } from "../utils/action-gate.util";
import { fieldMappingRowGates } from "../utils/entity-actions.util";
import { isConnectorTypeActive } from "../utils/connector-type.util";
import { columnDefinitionActionGates } from "../utils/column-definition-actions.util";
import { jobLockReason } from "../utils/running-job-label.util";
import { useRunningJobSubscriptions } from "../utils/use-running-job-subscriptions.util";
import {
  TYPE_COLOR,
  scaleChangeMessage,
} from "../utils/column-definition-form.util";
import { useStorage } from "../utils/storage.util";
import { ColumnDefinitionDataItem } from "../components/ColumnDefinition.component";
import { ConnectorInstanceLockAlertUI } from "../components/ConnectorInstanceLockAlert.component";
import { CreateFieldMappingDialog } from "../components/CreateFieldMappingDialog.component";
import { DeleteColumnDefinitionDialog } from "../components/DeleteColumnDefinitionDialog.component";
import { EditColumnDefinitionDialog } from "../components/EditColumnDefinitionDialog.component";
import { NumberColumnSettings } from "../components/NumberColumnSettings.component";
import { DeleteFieldMappingDialog } from "../components/DeleteFieldMappingDialog.component";
import { EditFieldMappingDialog } from "../components/EditFieldMappingDialog.component";
import { FieldMappingDataList } from "../components/FieldMapping.component";
import DataResult from "../components/DataResult.component";
import { SyncTotal } from "../components/SyncTotal.component";
import {
  usePagination,
  PaginationToolbar,
} from "../components/PaginationToolbar.component";

interface ColumnDefinitionDetailViewProps {
  columnDefinitionId: string;
}

export const ColumnDefinitionDetailView: React.FC<
  ColumnDefinitionDetailViewProps
> = ({ columnDefinitionId }) => {
  const navigate = useNavigate();
  const zone = useViewerTimeZone();
  const queryClient = useQueryClient();

  // #829: a mapping is part of its entity, so creating one needs write on
  // some entity; the dialog's picker lists only those. One row is enough to
  // know whether there's any.
  const writableEntities = sdk.connectorEntities.list({
    capability: "write",
    limit: 1,
  } as ConnectorEntityListRequestQuery);
  const createFieldMappingGate = decideActionGate({
    allowed: (writableEntities.data?.total ?? 0) > 0,
    primary: {
      plausible: true,
      grantHint: "Ask for access to edit an entity",
    },
  });

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [updateWarnings, setUpdateWarnings] = useState<string[]>([]);
  const [editingFieldMapping, setEditingFieldMapping] =
    useState<FieldMappingWithConnectorEntity | null>(null);
  const [deletingFieldMapping, setDeletingFieldMapping] =
    useState<FieldMappingWithConnectorEntity | null>(null);
  const [createFieldMappingOpen, setCreateFieldMappingOpen] = useState(false);

  const deleteMutation = sdk.columnDefinitions.delete(columnDefinitionId);
  const updateMutation = sdk.columnDefinitions.update(columnDefinitionId);
  const fmCreateMutation = sdk.fieldMappings.create();
  const fmUpdateMutation = sdk.fieldMappings.update(
    editingFieldMapping?.id ?? ""
  );
  const fmDeleteMutation = sdk.fieldMappings.delete(
    deletingFieldMapping?.id ?? ""
  );
  const fmImpactQuery = sdk.fieldMappings.impact(
    deletingFieldMapping?.id ?? "",
    {
      enabled: !!deletingFieldMapping,
    }
  );
  // #1349: also counted while the column is edited, so a unit or
  // decimal-places change says what it reaches.
  const impactQuery = sdk.columnDefinitions.impact(columnDefinitionId, {
    enabled: deleteDialogOpen || editDialogOpen,
  });
  const unitsQuery = sdk.units.list({ limit: 200 });

  // #769: jobs running on any entity that maps this column definition. While
  // any runs, editing or deleting it (and its entities' mappings) is paused;
  // each job's SSE terminal event refreshes the list.
  const runningJobsQuery =
    sdk.columnDefinitions.runningJobs(columnDefinitionId);
  const runningJobs = useMemo(
    () => runningJobsQuery.data?.runningJobs ?? [],
    [runningJobsQuery.data]
  );
  useRunningJobSubscriptions(
    runningJobs,
    useCallback(() => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.columnDefinitions.runningJobs(columnDefinitionId),
      });
    }, [queryClient, columnDefinitionId])
  );
  const lockedReason = jobLockReason(runningJobs, {
    kind: "columnDefinition",
    id: columnDefinitionId,
  });

  const handleDelete = useCallback(() => {
    deleteMutation.mutate(undefined, {
      invalidate: [queryKeys.columnDefinitions.root],
      onSuccess: () => {
        setDeleteDialogOpen(false);
        navigate({ to: "/column-definitions" });
      },
    });
  }, [deleteMutation, navigate]);

  const handleUpdate = useCallback(
    (body: ColumnDefinitionUpdateRequestBody) => {
      updateMutation.mutate(body, {
        invalidate: [
          queryKeys.columnDefinitions.root,
          queryKeys.columnDefinitions.get(columnDefinitionId),
          // #1349: a scale change re-checks the stored values.
          ...(body.scale !== undefined
            ? [queryKeys.entityRecords.root, queryKeys.jobs.root]
            : []),
        ],
        // #1349: a scale change re-checks every entity that maps the column;
        // one held by another job is named so it can be revalidated later.
        toast:
          body.scale !== undefined
            ? {
                success: (data) => scaleChangeMessage(data.revalidation),
                successSeverity: (data) =>
                  data.revalidation.pendingEntityIds.length > 0
                    ? "warning"
                    : "success",
              }
            : undefined,
        onSuccess: (data) => {
          setUpdateWarnings(data.warnings ?? []);
          if (!data.warnings?.length) {
            setEditDialogOpen(false);
          }
        },
      });
    },
    [updateMutation, columnDefinitionId]
  );

  // #829: a mapping is part of its entity, so creating one needs write on
  // it, and the server lists only those entities (filtered there, so pages
  // stay full). The ref-key picker below only references an entity, so it
  // lists every readable one.
  const { onSearch: handleSearchConnectorEntities } =
    sdk.connectorEntities.search({
      defaultParams: { capability: "write" },
    });
  const { onSearch: handleSearchConnectorEntitiesForRefKey } =
    sdk.connectorEntities.search({
      mapItem: (ce) => ({ value: ce.key, label: `${ce.label} (${ce.key})` }),
    });

  const handleFieldMappingCreate = useCallback(
    (body: FieldMappingCreateRequestBody) => {
      fmCreateMutation.mutate(body, {
        invalidate: [
          queryKeys.fieldMappings.root,
          queryKeys.columnDefinitions.root,
        ],
        onSuccess: () => setCreateFieldMappingOpen(false),
      });
    },
    [fmCreateMutation]
  );

  const handleFieldMappingUpdate = useCallback(
    (body: FieldMappingUpdateRequestBody) => {
      fmUpdateMutation.mutate(body, {
        invalidate: body.columnDefinitionId
          ? [queryKeys.fieldMappings.root, queryKeys.columnDefinitions.root]
          : [queryKeys.fieldMappings.root],
        onSuccess: () => setEditingFieldMapping(null),
      });
    },
    [fmUpdateMutation]
  );

  const handleFieldMappingDelete = useCallback(() => {
    fmDeleteMutation.mutate(undefined, {
      invalidate: [
        queryKeys.fieldMappings.root,
        queryKeys.columnDefinitions.root,
      ],
      onSuccess: () => setDeletingFieldMapping(null),
    });
  }, [fmDeleteMutation]);

  const mappingsPagination = usePagination({
    sortFields: [
      { field: "sourceField", label: "Source Field" },
      { field: "created", label: "Created" },
    ],
    defaultSortBy: "created",
    defaultSortOrder: "asc",
  });

  return (
    <Box>
      <ColumnDefinitionDataItem id={columnDefinitionId}>
        {(itemResult) => (
          <DataResult
            pageTitle="Column definition"
            results={{ item: itemResult }}
          >
            {({ item }: { item: ColumnDefinitionGetResponsePayload }) => {
              const cd = item.columnDefinition;
              const gates = columnDefinitionActionGates({
                capabilities: cd.capabilities,
                system: cd.system,
                lockedReason,
              });
              return (
                <Stack spacing={4}>
                  <ConnectorInstanceLockAlertUI
                    zone={zone}
                    runningJobs={runningJobs}
                    paused="Editing or deleting this column definition and changing its field mappings"
                  />
                  <PageHeader
                    breadcrumbs={[
                      { label: "Dashboard", href: "/" },
                      {
                        label: "Column Definitions",
                        href: "/column-definitions",
                      },
                      { label: cd.label },
                    ]}
                    onNavigate={(href) => navigate({ to: href })}
                    title={cd.label}
                    icon={<Icon name={IconName.ViewColumn} />}
                    primaryAction={
                      gates.edit.kind === "hide" ? undefined : (
                        <GatedButton
                          variant="contained"
                          startIcon={<EditIcon />}
                          onClick={() => setEditDialogOpen(true)}
                          gate={gates.edit}
                        >
                          Edit
                        </GatedButton>
                      )
                    }
                    secondaryActions={[
                      {
                        label: "Delete",
                        icon: <DeleteIcon />,
                        onClick: () => setDeleteDialogOpen(true),
                        color: "error",
                        gate: gates.delete,
                      },
                    ]}
                  >
                    <MetadataList
                      direction="vertical"
                      layout="responsive"
                      items={[
                        {
                          label: "Origin",
                          value: (
                            <Box>
                              <Chip
                                label={cd.system ? "System" : "Custom"}
                                size="small"
                                color={cd.system ? "default" : "primary"}
                                variant="outlined"
                              />
                            </Box>
                          ),
                          variant: "chip",
                        },
                        {
                          label: "Type",
                          value: (
                            <Box>
                              <Chip
                                label={cd.type}
                                size="small"
                                color={TYPE_COLOR[cd.type]}
                                variant="outlined"
                              />
                            </Box>
                          ),
                          variant: "chip",
                        },
                        { label: "Key", value: cd.key, variant: "mono" },
                        {
                          label: "Description",
                          value: cd.description ?? "",
                          hidden: !cd.description,
                        },
                        {
                          label: "Validation Pattern",
                          value: cd.validationPattern ?? "",
                          hidden: !cd.validationPattern,
                          variant: "mono",
                        },
                        {
                          label: "Validation Message",
                          value: cd.validationMessage ?? "",
                          hidden: !cd.validationMessage,
                        },
                        {
                          label: "Canonical Format",
                          value: cd.canonicalFormat ?? "",
                          hidden: !cd.canonicalFormat,
                          variant: "mono",
                        },
                        {
                          label: "Created",
                          value: (
                            <DateTimeText value={cd.created} zone={zone} />
                          ),
                        },
                      ]}
                    />
                  </PageHeader>

                  <PageSection
                    title="Field Mappings"
                    icon={<Icon name={IconName.Link} />}
                    primaryAction={
                      <GatedButton
                        variant="outlined"
                        size="small"
                        startIcon={<AddIcon />}
                        onClick={() => setCreateFieldMappingOpen(true)}
                        gate={createFieldMappingGate}
                      >
                        Create
                      </GatedButton>
                    }
                  >
                    <PaginationToolbar {...mappingsPagination.toolbarProps} />

                    <Box sx={{ mt: 2 }}>
                      <FieldMappingDataList<FieldMappingListWithConnectorEntityResponsePayload>
                        query={
                          {
                            columnDefinitionId,
                            include: "connectorEntity",
                            ...mappingsPagination.queryParams,
                          } as FieldMappingListRequestQuery
                        }
                      >
                        {(mappingsResult) => (
                          <SyncTotal
                            total={mappingsResult.data?.total}
                            setTotal={mappingsPagination.setTotal}
                          >
                            <DataResult results={{ mappings: mappingsResult }}>
                              {({
                                mappings,
                              }: {
                                mappings: FieldMappingListWithConnectorEntityResponsePayload;
                              }) => {
                                if (mappings.fieldMappings.length === 0) {
                                  return (
                                    <EmptyState
                                      icon={<Icon name={IconName.Link} />}
                                      title="No field mappings found"
                                    />
                                  );
                                }

                                return (
                                  <FieldMappingTable
                                    fieldMappings={mappings.fieldMappings}
                                    lockedReason={lockedReason}
                                    onEdit={(fm) => setEditingFieldMapping(fm)}
                                    onDelete={(fm) =>
                                      setDeletingFieldMapping(fm)
                                    }
                                  />
                                );
                              }}
                            </DataResult>
                          </SyncTotal>
                        )}
                      </FieldMappingDataList>
                    </Box>
                  </PageSection>
                  <CreateFieldMappingDialog
                    open={createFieldMappingOpen}
                    onClose={() => {
                      fmCreateMutation.reset();
                      setCreateFieldMappingOpen(false);
                    }}
                    onSubmit={handleFieldMappingCreate}
                    onSearchConnectorEntities={handleSearchConnectorEntities}
                    onSearchConnectorEntitiesForRefKey={
                      handleSearchConnectorEntitiesForRefKey
                    }
                    isPending={fmCreateMutation.isPending}
                    serverError={toServerError(fmCreateMutation.error)}
                    columnDefinitionId={columnDefinitionId}
                    columnDefinitionLabel={cd.label}
                    columnDefinitionType={cd.type}
                  />
                  <EditFieldMappingDialog
                    open={!!editingFieldMapping}
                    onClose={() => {
                      fmUpdateMutation.reset();
                      setEditingFieldMapping(null);
                    }}
                    fieldMapping={
                      editingFieldMapping
                        ? {
                            ...editingFieldMapping,
                            columnDefinitionLabel: cd.label,
                            connectorEntityLabel:
                              editingFieldMapping.connectorEntity?.label,
                          }
                        : {
                            sourceField: "",
                            normalizedKey: "",
                            isPrimaryKey: false,
                            required: false,
                            defaultValue: null,
                            format: null,
                            enumValues: null,
                            columnDefinitionId: "",
                            columnDefinitionLabel: "",
                            connectorEntityLabel: "",
                            refNormalizedKey: null,
                            refEntityKey: null,
                          }
                    }
                    onSubmit={handleFieldMappingUpdate}
                    onSearchConnectorEntitiesForRefKey={
                      handleSearchConnectorEntitiesForRefKey
                    }
                    isPending={fmUpdateMutation.isPending}
                    serverError={toServerError(fmUpdateMutation.error)}
                    columnDefinitionType={cd.type}
                  />
                  <DeleteFieldMappingDialog
                    open={!!deletingFieldMapping}
                    onClose={() => {
                      fmDeleteMutation.reset();
                      setDeletingFieldMapping(null);
                    }}
                    fieldMappingSourceField={
                      deletingFieldMapping?.sourceField ?? ""
                    }
                    onConfirm={handleFieldMappingDelete}
                    isPending={fmDeleteMutation.isPending}
                    impact={fmImpactQuery.data ?? null}
                    isLoadingImpact={
                      fmImpactQuery.isLoading && !!deletingFieldMapping
                    }
                    serverError={toServerError(fmDeleteMutation.error)}
                  />
                  <EditColumnDefinitionDialog
                    open={editDialogOpen}
                    onClose={() => {
                      updateMutation.reset();
                      {
                        setEditDialogOpen(false);
                        setUpdateWarnings([]);
                      }
                    }}
                    columnDefinition={cd}
                    onSubmit={handleUpdate}
                    isPending={updateMutation.isPending}
                    serverError={toServerError(updateMutation.error)}
                    warnings={updateWarnings}
                    orgUnits={unitsQuery.data?.units ?? []}
                    usage={
                      impactQuery.data
                        ? {
                            entities: impactQuery.data.fieldMappings,
                            records: impactQuery.data.entityRecords,
                          }
                        : null
                    }
                    renderNumberSettings={(settings) => (
                      <NumberColumnSettings {...settings} />
                    )}
                  />
                  <DeleteColumnDefinitionDialog
                    open={deleteDialogOpen}
                    onClose={() => {
                      deleteMutation.reset();
                      setDeleteDialogOpen(false);
                    }}
                    columnDefinitionLabel={cd.label}
                    onConfirm={handleDelete}
                    isPending={deleteMutation.isPending}
                    impact={impactQuery.data ?? null}
                    isLoadingImpact={impactQuery.isLoading && deleteDialogOpen}
                    serverError={toServerError(deleteMutation.error)}
                  />
                </Stack>
              );
            }}
          </DataResult>
        )}
      </ColumnDefinitionDataItem>
    </Box>
  );
};

// ── Field Mapping Table ─────────────────────────────────────────────

/** A list row, with the caller's `capabilities` on it (#689). */
type FieldMappingRow =
  FieldMappingListWithConnectorEntityResponsePayload["fieldMappings"][number];

interface FieldMappingTableProps {
  fieldMappings: FieldMappingRow[];
  /**
   * #769: why the page's jobs lock the rows. A column definition's running
   * jobs name no entity (a reader mustn't learn which entities others' jobs
   * hold), so a job on any entity that maps it locks every row.
   */
  lockedReason: string | null;
  onEdit?: (fm: FieldMappingWithConnectorEntity) => void;
  onDelete?: (fm: FieldMappingWithConnectorEntity) => void;
}

const FieldMappingTable: React.FC<FieldMappingTableProps> = ({
  fieldMappings,
  lockedReason,
  onEdit,
  onDelete,
}) => {
  const { value: storedConfig, setValue: persistConfig } = useStorage<
    ColumnConfig[]
  >({
    key: "column-config:field-mappings",
    defaultValue: [],
  });

  const dataColumns: DataTableColumn[] = useMemo(
    () => [
      { key: "sourceField", label: "Source Field" },
      {
        key: "connectorEntity",
        label: "Connector Entity",
        // #794: the mapping's entity opens through a link.
        render: (_value, row) => {
          const fm = fieldMappings.find((f) => f.id === row.id) ?? null;
          if (fm?.connectorEntity) {
            return (
              <Link
                component={RouterLink}
                href={`/entities/${fm.connectorEntity.id}`}
              >
                {fm.connectorEntity.label}
              </Link>
            );
          }
          return row.connectorEntityId as string;
        },
      },
      { key: "normalizedKey", label: "Normalized Key" },
      {
        key: "isPrimaryKey",
        label: "Primary Key",
        // #794: the check says "Yes" to a screen reader too.
        render: (value) =>
          value ? <CheckIcon fontSize="small" titleAccess="Yes" /> : null,
      },
      {
        key: "required",
        label: "Required",
        render: (value) =>
          value ? <CheckIcon fontSize="small" titleAccess="Yes" /> : null,
      },
      { key: "defaultValue", label: "Default Value" },
      { key: "format", label: "Format" },
      {
        key: "enumValues",
        label: "Enum Values",
        render: (value) => (Array.isArray(value) ? value.join(", ") : null),
      },
    ],
    [fieldMappings]
  );

  const actionsColumn: DataTableColumn | null = useMemo(
    () =>
      onEdit || onDelete
        ? {
            key: "actions",
            label: "Actions",
            render: (_value: unknown, row: Record<string, unknown>) => {
              const fm = fieldMappings.find((f) => f.id === row.id);
              if (!fm) return null;
              // #794: each action names the mapping it acts on.
              const mappingName = fm.connectorEntity
                ? `${fm.sourceField} in ${fm.connectorEntity.label}`
                : fm.sourceField;
              const gates = fieldMappingRowGates({
                capabilities: fm.capabilities,
                isWriteEnabled:
                  fm.connectorEntity?.connectorInstance?.enabledCapabilityFlags
                    ?.write === true,
                isTypeActive: isConnectorTypeActive(
                  fm.connectorEntity?.connectorInstance
                ),
                lockedReason,
              });
              return (
                <Stack direction="row" spacing={0.5}>
                  {onEdit && (
                    <GatedIconButton
                      size="small"
                      gate={gates.edit}
                      onClick={(e) => {
                        e.stopPropagation();
                        onEdit(fm);
                      }}
                      aria-label={`Edit mapping ${mappingName}`}
                      icon={IconName.Edit}
                    />
                  )}
                  {onDelete && (
                    <GatedIconButton
                      size="small"
                      color="error"
                      gate={gates.delete}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDelete(fm);
                      }}
                      aria-label={`Delete mapping ${mappingName}`}
                      icon={IconName.Delete}
                    />
                  )}
                </Stack>
              );
            },
          }
        : null,
    [onEdit, onDelete, fieldMappings, lockedReason]
  );

  const [columnConfig, setColumnConfig] = useColumnConfig(dataColumns, {
    initialValue: storedConfig.length > 0 ? storedConfig : undefined,
    onPersist: persistConfig,
  });

  const allColumns = useMemo(
    () => (actionsColumn ? [...dataColumns, actionsColumn] : dataColumns),
    [dataColumns, actionsColumn]
  );
  const fullConfig = useMemo(
    () =>
      actionsColumn
        ? [...columnConfig, { key: "actions", visible: true }]
        : columnConfig,
    [columnConfig, actionsColumn]
  );
  const handleColumnConfigChange = useCallback(
    (config: ColumnConfig[]) =>
      setColumnConfig(config.filter((c) => c.key !== "actions")),
    [setColumnConfig]
  );

  return (
    <DataTable
      label="Field mappings"
      columns={allColumns}
      rows={fieldMappings}
      emptyMessage="No field mappings found"
      columnConfig={fullConfig}
      onColumnConfigChange={handleColumnConfigChange}
    />
  );
};
