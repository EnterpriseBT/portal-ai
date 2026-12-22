import React, { useState, useCallback, useMemo } from "react";

import type { ConnectorEntity, EntityRecord } from "@portalai/core/models";
import type { DisplayZone } from "@portalai/core/utils";
import type {
  ResolvedColumn,
  ConnectorEntityGetResponsePayload,
  EntityRecordGetResponsePayload,
  EntityRecordPatchRequestBody,
  EntityGroupMemberWithDetails,
  RunningJobSummary,
} from "@portalai/core/contracts";
import type { EntityGroup } from "@portalai/core/models";
import {
  Box,
  Icon,
  IconName,
  MetadataList,
  PageGrid,
  PageGridItem,
  PageHeader,
  PageSection,
  Stack,
  Typography,
} from "@portalai/core/ui";
import RefreshIcon from "@mui/icons-material/Refresh";
import Accordion from "@mui/material/Accordion";
import AccordionSummary from "@mui/material/AccordionSummary";
import AccordionDetails from "@mui/material/AccordionDetails";
import Chip from "@mui/material/Chip";
import Link from "@mui/material/Link";
import CircularProgress from "@mui/material/CircularProgress";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import ExpandMoreIcon from "@mui/icons-material/ExpandMore";
import StarIcon from "@mui/icons-material/Star";

import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { sdk, queryKeys } from "../api/sdk";
import { toServerError } from "../utils/api.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import type { ServerError } from "../utils/api.util";
import DataResult from "../components/DataResult.component";
import { DeleteEntityRecordDialog } from "../components/DeleteEntityRecordDialog.component";
import { EditEntityRecordDialog } from "../components/EditEntityRecordDialog.component";
import { EntityRecordFieldValue } from "../components/EntityRecordFieldValue.component";
import { EntityRecordMetadata } from "../components/EntityRecordMetadata.component";
import { entityRecordActionGates } from "../utils/entity-actions.util";
import { isConnectorTypeActive } from "../utils/connector-type.util";
import { jobLockReason } from "../utils/running-job-label.util";
import { useRunningJobSubscriptions } from "../utils/use-running-job-subscriptions.util";
import { ConnectorInstanceLockAlertUI } from "../components/ConnectorInstanceLockAlert.component";

// ── Related Records panel (per group) ────────────────────────────────

interface RelatedRecordsGroupPanelProps {
  group: EntityGroup;
  record: EntityRecord;
  connectorEntityId: string;
}

const RelatedRecordsGroupPanel: React.FC<RelatedRecordsGroupPanelProps> = ({
  group,
  record,
  connectorEntityId,
}) => {
  const navigate = useNavigate();

  // Fetch group details (with members) when the panel is expanded
  const groupDetailResult = sdk.entityGroups.get(group.id);

  // Find the current entity's member to determine the link field
  const groupDetail = groupDetailResult.data?.entityGroup;
  const currentMember = groupDetail?.members.find(
    (m: EntityGroupMemberWithDetails) =>
      m.connectorEntityId === connectorEntityId
  );
  const linkFieldKey = currentMember?.linkFieldMappingSourceField;
  const linkValue = linkFieldKey
    ? String(record.normalizedData[linkFieldKey] ?? "")
    : "";

  // Resolve identity automatically when linkValue is available
  const resolveResult = sdk.entityGroups.resolve(
    group.id,
    { linkValue },
    { enabled: !!linkValue }
  );

  // Filter out the current record from the resolved results
  const filteredResults = (resolveResult.data?.results ?? [])
    .map((result) => ({
      ...result,
      records: result.records.filter((rec) => rec.id !== record.id),
    }))
    .filter((result) => result.records.length > 0);

  return (
    <Accordion data-testid={`related-records-group-${group.id}`}>
      {/* The id and aria-controls let MUI name the group's region by its
          name (#799); unnamed, two open groups were identical landmarks
          (axe landmark-unique). */}
      <AccordionSummary
        id={`related-records-group-${group.id}-header`}
        aria-controls={`related-records-group-${group.id}-content`}
        expandIcon={<ExpandMoreIcon />}
      >
        <Typography variant="subtitle1">{group.name}</Typography>
      </AccordionSummary>
      <AccordionDetails>
        {groupDetailResult.isLoading ? (
          <CircularProgress size={20} />
        ) : !currentMember ? (
          <Typography variant="body2" color="text.secondary">
            Unable to determine link field for this entity.
          </Typography>
        ) : (
          <Stack spacing={2}>
            <Typography variant="body2" color="text.secondary">
              Link field: <strong>{linkFieldKey}</strong> = &quot;{linkValue}
              &quot;
            </Typography>

            {resolveResult.isLoading ? (
              <CircularProgress size={20} />
            ) : filteredResults.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                No matching records found
              </Typography>
            ) : (
              <Stack spacing={2}>
                {filteredResults.map((result) => (
                  <Box key={result.connectorEntityId}>
                    <Stack
                      direction="row"
                      spacing={1}
                      alignItems="center"
                      sx={{ mb: 1 }}
                    >
                      <Typography
                        variant="body1"
                        sx={{
                          fontWeight: result.isPrimary ? "bold" : "normal",
                        }}
                      >
                        {result.connectorEntityLabel}
                      </Typography>
                      {result.isPrimary && (
                        <StarIcon
                          fontSize="small"
                          color="warning"
                          data-testid="primary-star-icon"
                        />
                      )}
                      <Chip
                        label={`${result.records.length} record${result.records.length !== 1 ? "s" : ""}`}
                        size="small"
                        variant="outlined"
                      />
                    </Stack>
                    {result.records.map((rec) => (
                      <Box
                        key={rec.id}
                        sx={{
                          pl: 2,
                          py: 0.5,
                          borderLeft: 2,
                          borderColor: "divider",
                          mb: 0.5,
                        }}
                      >
                        <Link
                          component="button"
                          variant="body2"
                          onClick={() =>
                            navigate({
                              to: `/entities/${result.connectorEntityId}/records/${rec.id}`,
                            })
                          }
                          sx={{ cursor: "pointer" }}
                        >
                          Source ID: {rec.sourceId}
                        </Link>
                      </Box>
                    ))}
                  </Box>
                ))}
              </Stack>
            )}
          </Stack>
        )}
      </AccordionDetails>
    </Accordion>
  );
};

// ── Related Records section ──────────────────────────────────────────

interface RelatedRecordsSectionProps {
  groups: EntityGroup[];
  record: EntityRecord;
  connectorEntityId: string;
}

export const RelatedRecordsSection: React.FC<RelatedRecordsSectionProps> = ({
  groups,
  record,
  connectorEntityId,
}) => {
  if (groups.length === 0) return null;

  return (
    <PageSection
      title="Related Records"
      icon={<Icon name={IconName.Link} />}
      data-testid="related-records-section"
    >
      <Stack spacing={1}>
        {groups.map((group) => (
          <RelatedRecordsGroupPanel
            key={group.id}
            group={group}
            record={record}
            connectorEntityId={connectorEntityId}
          />
        ))}
      </Stack>
    </PageSection>
  );
};

// ── Pure UI ──────────────────────────────────────────────────────────

const NO_RUNNING_JOBS: RunningJobSummary[] = [];

export interface EntityRecordDetailViewUIProps {
  entity: ConnectorEntity;
  /** The record, with the caller's `capabilities` on it (#689). */
  record: EntityRecordGetResponsePayload["record"];
  columns: ResolvedColumn[];
  /** The zone the record's times show in (#1407). */
  zone: DisplayZone;
  groups?: EntityGroup[];
  isWriteEnabled?: boolean;
  /** #1276: the install offers the connector's type. Omitted = yes. */
  isTypeActive?: boolean;
  /** #689: re-validate covers the whole entity, so it needs the entity's
   *  write (#829: the record's capabilities mirror it). Omitted = no. */
  canRevalidate?: boolean;
  /** Jobs holding the connector (#689): an alert names them, and the record
   *  writes they block are disabled with the same reason. */
  runningJobs?: RunningJobSummary[];
  onDelete?: () => void;
  isDeleting?: boolean;
  deleteServerError?: ServerError | null;
  deleteDialogOpen?: boolean;
  onOpenDeleteDialog?: () => void;
  onCloseDeleteDialog?: () => void;
  onUpdate?: (body: EntityRecordPatchRequestBody) => void;
  isUpdating?: boolean;
  updateServerError?: ServerError | null;
  editDialogOpen?: boolean;
  onOpenEditDialog?: () => void;
  onCloseEditDialog?: () => void;
  onRevalidate?: () => void;
  isRevalidating?: boolean;
}

export const EntityRecordDetailViewUI: React.FC<
  EntityRecordDetailViewUIProps
> = ({
  entity,
  record,
  columns,
  zone,
  groups = [],
  isWriteEnabled,
  isTypeActive = true,
  canRevalidate = false,
  runningJobs = NO_RUNNING_JOBS,
  onDelete,
  isDeleting,
  deleteServerError,
  deleteDialogOpen,
  onOpenDeleteDialog,
  onCloseDeleteDialog,
  onUpdate,
  isUpdating,
  updateServerError,
  editDialogOpen,
  onOpenEditDialog,
  onCloseEditDialog,
  onRevalidate,
  isRevalidating,
}) => {
  const navigate = useNavigate();
  const gates = entityRecordActionGates({
    capabilities: record.capabilities,
    canRevalidate,
    isWriteEnabled: isWriteEnabled === true,
    isTypeActive,
    lockedReason: jobLockReason(runningJobs, {
      kind: "connectorEntity",
      id: entity.id,
    }),
    isUpdating: isUpdating === true,
    isDeleting: isDeleting === true,
    isRevalidating: isRevalidating === true,
  });

  return (
    <Box>
      <Stack spacing={4}>
        <PageHeader
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Entities", href: "/entities" },
            { label: entity.label, href: `/entities/${entity.id}` },
            { label: `Record ${record.sourceId}` },
          ]}
          onNavigate={(href) => navigate({ to: href })}
          title="Record Details"
          icon={<Icon name={IconName.DataObject} />}
          secondaryActions={[
            ...(onRevalidate
              ? [
                  {
                    label: "Re-validate",
                    icon: <RefreshIcon />,
                    onClick: onRevalidate,
                    gate: gates.revalidate,
                  },
                ]
              : []),
            {
              label: "Edit",
              icon: <EditIcon />,
              onClick: () => onOpenEditDialog?.(),
              gate: gates.edit,
            },
            {
              label: "Delete",
              icon: <DeleteIcon />,
              onClick: () => onOpenDeleteDialog?.(),
              color: "error" as const,
              gate: gates.delete,
            },
          ]}
        />

        {runningJobs.length > 0 && (
          <ConnectorInstanceLockAlertUI
            zone={zone}
            runningJobs={runningJobs}
            paused="Editing, deleting, and re-validating this record"
          />
        )}

        <PageGrid columns={{ xs: 1, md: 2 }}>
          {/* Metadata */}
          <PageGridItem>
            <PageSection title="Metadata" variant="outlined">
              <EntityRecordMetadata record={record} zone={zone} />
              {groups.length > 0 && (
                <MetadataList
                  data-testid="entity-groups-metadata"
                  direction="vertical"
                  layout="responsive"
                  items={[
                    {
                      label: "Entity Groups",
                      value: (
                        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
                          {groups.map((g) => (
                            <Link
                              key={g.id}
                              component="button"
                              variant="body2"
                              onClick={() =>
                                navigate({ to: `/entity-groups/${g.id}` })
                              }
                              sx={{ cursor: "pointer" }}
                            >
                              {g.name}
                            </Link>
                          ))}
                        </Box>
                      ),
                    },
                  ]}
                />
              )}
            </PageSection>
          </PageGridItem>

          {/* Fields */}
          <PageGridItem span={{ xs: 1, md: 2 }}>
            <PageSection title="Fields" variant="outlined">
              <MetadataList
                direction="vertical"
                layout="responsive"
                spacing={2}
                items={columns.map((col) => ({
                  // Use normalizedKey (field-mapping-level identifier) so
                  // per-source fields stay distinct — matches the data-table
                  // header convention.
                  label: col.normalizedKey,
                  value: (
                    <EntityRecordFieldValue
                      zone={zone}
                      value={record.normalizedData[col.normalizedKey]}
                      type={col.type}
                      canonicalFormat={col.canonicalFormat}
                      display={{
                        scale: col.scale ?? null,
                        unit: col.unit ?? null,
                      }}
                      label={`${col.normalizedKey} value`}
                    />
                  ),
                }))}
              />
            </PageSection>
          </PageGridItem>

          {/* Related Records */}
          <PageGridItem span={{ xs: 1, md: 2 }}>
            <RelatedRecordsSection
              groups={groups}
              record={record}
              connectorEntityId={entity.id}
            />
          </PageGridItem>
        </PageGrid>

        {editDialogOpen !== undefined && onCloseEditDialog && onUpdate && (
          <EditEntityRecordDialog
            zone={zone}
            open={!!editDialogOpen}
            onClose={onCloseEditDialog}
            columns={columns}
            normalizedData={record.normalizedData}
            validationErrors={record.validationErrors}
            onSubmit={onUpdate}
            isPending={isUpdating}
            serverError={updateServerError ?? null}
          />
        )}

        {deleteDialogOpen !== undefined && onCloseDeleteDialog && onDelete && (
          <DeleteEntityRecordDialog
            open={!!deleteDialogOpen}
            onClose={onCloseDeleteDialog}
            recordSourceId={record.sourceId}
            onConfirm={onDelete}
            isPending={isDeleting}
            serverError={deleteServerError ?? null}
          />
        )}
      </Stack>
    </Box>
  );
};

// ── Container ────────────────────────────────────────────────────────

export interface EntityRecordDetailViewProps {
  entityId: string;
  recordId: string;
}

export const EntityRecordDetailView: React.FC<EntityRecordDetailViewProps> = ({
  entityId,
  recordId,
}) => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const zone = useViewerTimeZone();

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);

  // #689: record writes are refused while a job holds the connector. The
  // job's SSE stream says when it ends, so the lock lifts without a reload.
  const runningJobsQuery = sdk.connectorEntities.runningJobs(entityId);
  const runningJobs = useMemo(
    () => runningJobsQuery.data?.runningJobs ?? NO_RUNNING_JOBS,
    [runningJobsQuery.data?.runningJobs]
  );
  useRunningJobSubscriptions(
    runningJobs,
    useCallback(() => {
      queryClient.invalidateQueries({
        queryKey: queryKeys.connectorEntities.runningJobs(entityId),
      });
      queryClient.invalidateQueries({ queryKey: queryKeys.entityRecords.root });
    }, [queryClient, entityId])
  );

  const entityResult = sdk.connectorEntities.get(entityId);
  const recordResult = sdk.entityRecords.get(entityId, recordId);
  const groupsResult = sdk.entityGroups.listByEntity(entityId);
  const updateMutation = sdk.entityRecords.update(entityId, recordId);
  const deleteMutation = sdk.entityRecords.delete(entityId, recordId);
  const revalidateMutation = sdk.entityRecords.revalidate(entityId);

  // Resolve write capability
  const connectorInstanceId =
    entityResult.data?.connectorEntity?.connectorInstanceId ?? "";
  const instanceResult = sdk.connectorInstances.get(connectorInstanceId, {
    enabled: !!connectorInstanceId,
  });
  const instance = instanceResult.data?.connectorInstance;
  const isWriteEnabled = instance?.enabledCapabilityFlags?.write === true;
  const isTypeActive = isConnectorTypeActive(instance);

  const handleUpdate = useCallback(
    (body: EntityRecordPatchRequestBody) => {
      updateMutation.mutate(body, {
        invalidate: [
          queryKeys.entityRecords.root,
          queryKeys.entityRecords.get(entityId, recordId),
        ],
        onSuccess: () => setEditDialogOpen(false),
      });
    },
    [updateMutation, entityId, recordId]
  );

  const handleRevalidate = useCallback(() => {
    revalidateMutation.mutate(undefined, {
      invalidate: [queryKeys.entityRecords.root, queryKeys.jobs.root],
    });
  }, [revalidateMutation]);

  const handleDelete = useCallback(() => {
    deleteMutation.mutate(undefined, {
      invalidate: [queryKeys.entityRecords.root],
      onSuccess: () => {
        setDeleteDialogOpen(false);
        navigate({ to: `/entities/${entityId}` });
      },
    });
  }, [deleteMutation, navigate, entityId]);

  return (
    <DataResult
      pageTitle="Record"
      results={{ entity: entityResult, record: recordResult }}
    >
      {({
        entity: entityPayload,
        record: recordPayload,
      }: {
        entity: ConnectorEntityGetResponsePayload;
        record: EntityRecordGetResponsePayload;
      }) => (
        <EntityRecordDetailViewUI
          zone={zone}
          entity={entityPayload.connectorEntity}
          record={recordPayload.record}
          columns={recordPayload.columns}
          groups={groupsResult.data?.entityGroups ?? []}
          isWriteEnabled={isWriteEnabled}
          isTypeActive={isTypeActive}
          canRevalidate={recordPayload.record.capabilities.write}
          runningJobs={runningJobs}
          onDelete={handleDelete}
          isDeleting={deleteMutation.isPending}
          deleteServerError={toServerError(deleteMutation.error)}
          deleteDialogOpen={deleteDialogOpen}
          onOpenDeleteDialog={() => {
            deleteMutation.reset();
            setDeleteDialogOpen(true);
          }}
          onCloseDeleteDialog={() => setDeleteDialogOpen(false)}
          onUpdate={handleUpdate}
          isUpdating={updateMutation.isPending}
          updateServerError={toServerError(updateMutation.error)}
          editDialogOpen={editDialogOpen}
          onOpenEditDialog={() => {
            updateMutation.reset();
            setEditDialogOpen(true);
          }}
          onCloseEditDialog={() => setEditDialogOpen(false)}
          onRevalidate={handleRevalidate}
          isRevalidating={revalidateMutation.isPending}
        />
      )}
    </DataResult>
  );
};
