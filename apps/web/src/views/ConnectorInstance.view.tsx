import { useState, useCallback, useEffect, useMemo, useRef } from "react";

import type {
  ConnectorEntityCreateRequestBody,
  ConnectorEntityListRequestQuery,
  ConnectorEntityListWithMappingsResponsePayload,
  ConnectorInstanceGetResponsePayload,
  ConnectorInstancePatchRequestBody,
} from "@portalai/core/contracts";
import {
  DateTimeText,
  Box,
  GatedButton,
  Icon,
  IconName,
  MetadataList,
  EmptyState,
  PageHeader,
  PageSection,
  Stack,
} from "@portalai/core/ui";
import Chip from "@mui/material/Chip";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import ViewQuiltIcon from "@mui/icons-material/ViewQuilt";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { upperFirst } from "lodash-es";

import { sdk, queryKeys } from "../api/sdk";
import { connectorInstanceDeleteKeys } from "../utils/delete-invalidation.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { sse } from "../api/sse.api";
import { awaitJobCompletion } from "../utils/job-stream.util";
import { toServerError } from "../utils/api.util";
import { ConnectorInstanceDataItem } from "../components/ConnectorInstance.component";
import { ConnectorInstanceCapabilityFlagsUI } from "../components/ConnectorInstanceCapabilityFlags.component";
import { ConnectorInstanceLockAlertUI } from "../components/ConnectorInstanceLockAlert.component";
import { ConnectorTypeInactiveAlertUI } from "../components/ConnectorTypeInactiveAlert.component";
import { ConnectorInstanceReconnectButtonUI } from "../components/ConnectorInstanceReconnectButton.component";
import { ConnectorInstanceSyncButtonUI } from "../components/ConnectorInstanceSyncButton.component";
import { ConnectorInstanceSyncFeedbackUI } from "../components/ConnectorInstanceSyncFeedback.component";
import { SyncTruncationNoteUI } from "../components/SyncTruncationNote.component";
import { jobLockReason } from "../utils/running-job-label.util";
import {
  connectorInstanceActionGates,
  endpointTestGate,
} from "../utils/connector-instance-actions.util";
import { isConnectorTypeActive } from "../utils/connector-type.util";
import { isTestableEndpointEntity } from "../utils/endpoint-testability.util";
import { useCapabilities } from "../utils/use-capabilities.util";
import { HighlightedCode } from "../components/HighlightedCode.component";
import { useConnectorInstanceSync } from "../utils/use-connector-instance-sync.util";
import { useReconnectConnectorInstance } from "../utils/use-reconnect-connector-instance.util";
import { useObjectTags } from "../utils/use-object-tags.util";
import { useRecordRecentVisit } from "../utils/use-recent-visits.util";
import {
  ConnectorEntityDataList,
  ConnectorEntityCardUI,
} from "../components/ConnectorEntity.component";
import { CreateConnectorEntityDialog } from "../components/CreateConnectorEntityDialog.component";
import DataResult from "../components/DataResult.component";
import { DeleteConnectorInstanceDialog } from "../components/DeleteConnectorInstanceDialog.component";
import { EditConnectorInstanceDialog } from "../components/EditConnectorInstanceDialog.component";
import { SyncTotal } from "../components/SyncTotal.component";
import { EndpointTestDialog } from "../components/EndpointTestDialog.component";
import {
  usePagination,
  PaginationToolbar,
} from "../components/PaginationToolbar.component";
import { TagsDialogUI } from "../components/TagsDialog.component";
import { FavoriteToggle } from "../components/FavoriteToggle.component";

const STATUS_COLOR: Record<
  string,
  "success" | "error" | "warning" | "default"
> = {
  active: "success",
  error: "error",
  pending: "warning",
  inactive: "default",
};

/**
 * Connector slugs whose layout plans can be opened in the edit-plan
 * view. Mirrors the backend's `EDITABLE_SLUGS` in
 * `connector-instance-layout-plans.service.ts` — cloud-only.
 * File-upload connectors don't appear here: the original CSV / XLSX
 * was a one-shot artifact and there's no "live" upstream to reshape
 * the plan against. Recovery for a file-upload's stale layout is to
 * delete and re-upload.
 */
const EDIT_PLAN_SLUGS = new Set(["google-sheets", "microsoft-excel"]);

/**
 * Heuristic: does the sync failure message indicate Google rejected
 * our refresh token? If so, the inline Reconnect CTA appears in the
 * sync-failure alert. We pattern-match the upstream `GoogleAuthError`
 * kinds (`refresh_failed`, `invalid_grant`) which the access-token
 * cache surfaces verbatim. A future plan note (Phase E §Slice 4
 * refactor) is to upgrade the SSE event to carry a structured `code`
 * field so this branch doesn't depend on string matching.
 */
function isAuthFailureMessage(message: string | null): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes("invalid_grant") ||
    lower.includes("refresh_failed") ||
    lower.includes("refresh_token")
  );
}

interface ConnectorInstanceViewProps {
  connectorInstanceId: string;
}

export const ConnectorInstanceView = ({
  connectorInstanceId,
}: ConnectorInstanceViewProps) => {
  const navigate = useNavigate();
  const zone = useViewerTimeZone();
  const queryClient = useQueryClient();
  const { canOnResource } = useCapabilities();
  // #1115: the connector's tags, as a metadata row with an Edit dialog.
  // Tagging is metadata, so a running sync or import doesn't pause it.
  const connectorTags = useObjectTags({
    type: "connector_instance",
    id: connectorInstanceId,
  });

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [createEntityOpen, setCreateEntityOpen] = useState(false);
  // #780: the entity whose REST endpoint the Test dialog dry-runs. Kept
  // after close so the dialog stays mounted and fades out; `testOpen`
  // drives it, and each open re-runs the test.
  const [testingEndpoint, setTestingEndpoint] = useState<{
    entityId: string;
    label: string;
  } | null>(null);
  const [testOpen, setTestOpen] = useState(false);

  const createEntityMutation = sdk.connectorEntities.create();
  const deleteMutation = sdk.connectorInstances.delete(connectorInstanceId);
  const renameMutation = sdk.connectorInstances.rename(connectorInstanceId);
  const updateMutation = sdk.connectorInstances.update(connectorInstanceId);
  const impactQuery = sdk.connectorInstances.impact(connectorInstanceId, {
    enabled: deleteDialogOpen,
  });
  // SSE-driven invalidation: the query fetches once on mount; an
  // effect below subscribes to `/api/sse/jobs/:id/events` for each
  // running job and invalidates this query when the terminal event
  // lands. No polling needed — the alert clears the moment the
  // worker finishes.
  const runningJobsQuery =
    sdk.connectorInstances.runningJobs(connectorInstanceId);
  // Memoize so the array identity is stable across renders — the
  // lock-SSE effect below lists `runningJobs` in its deps and would
  // otherwise re-subscribe on every render (the `?? []` makes a fresh
  // array each time).
  const runningJobs = useMemo(
    () => runningJobsQuery.data?.runningJobs ?? [],
    [runningJobsQuery.data?.runningJobs]
  );
  const connectSseForLock = sse.create();
  /**
   * Tracks which running-job SSE streams we already have open, so
   * re-renders don't double-subscribe. Cleared per-job on terminal
   * event + on connector-instance change + on unmount. Holding
   * AbortControllers lets us cancel a subscription if the job
   * disappears from the running-jobs list without our terminal
   * handler having fired (defensive — e.g., if the backend ever
   * adds a "lock revoked" path that doesn't go through the SSE
   * channel).
   */
  const lockSubscriptionsRef = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const subs = lockSubscriptionsRef.current;
    const runningIds = new Set(runningJobs.map((j) => j.id));
    // Cancel subscriptions whose jobs have left the running list
    // (terminal events normally remove them via the finally hook
    // below, but defend against the backend pruning them another way).
    for (const [jobId, ac] of subs.entries()) {
      if (!runningIds.has(jobId)) {
        ac.abort();
        subs.delete(jobId);
      }
    }
    // Subscribe to any newly-seen running jobs.
    for (const job of runningJobs) {
      if (subs.has(job.id)) continue;
      const ac = new AbortController();
      subs.set(job.id, ac);
      // catch+finally handles both `completed` and `failed`/`cancelled`
      // identically — in every case the lock is released and we need
      // to refetch so the alert + button state reflect reality.
      awaitJobCompletion(connectSseForLock, job.id, { signal: ac.signal })
        .catch(() => undefined)
        .finally(() => {
          if (subs.get(job.id) === ac) subs.delete(job.id);
          queryClient.invalidateQueries({
            queryKey:
              queryKeys.connectorInstances.runningJobs(connectorInstanceId),
          });
          // A terminal job almost always means the connector instance
          // row itself changed: layout_plan_commit flips `status`
          // (pending → ready on success, pending → error on failure),
          // connector_sync bumps `lastSyncAt` / `lastErrorMessage`,
          // etc. Without this invalidation the status chip on the
          // detail view sticks to whatever it was when the page first
          // loaded.
          queryClient.invalidateQueries({
            queryKey: queryKeys.connectorInstances.get(connectorInstanceId),
          });
          queryClient.invalidateQueries({
            queryKey: queryKeys.connectorInstances.root,
          });
          // The same terminal events also reshape downstream data:
          // - `layout_plan_commit` creates / replaces `connector_entities`
          //   rows and writes / clears `entity_records`.
          // - `connector_sync` upserts records into the existing
          //   entities and may soft-delete rows past the watermark.
          // Without these invalidations the entities table on the detail
          // view stays stuck at whatever was cached when the page first
          // loaded — typically empty for a fresh commit — and the
          // records pages a level deeper show stale rows.
          queryClient.invalidateQueries({
            queryKey: queryKeys.connectorEntities.root,
          });
          queryClient.invalidateQueries({
            queryKey: queryKeys.entityRecords.root,
          });
        });
    }
    return () => {
      // On unmount, abort everything. Re-renders only trigger this
      // when `connectorInstanceId` changes — same-id re-renders
      // pass through because the ref persists across them.
    };
  }, [runningJobs, connectorInstanceId, connectSseForLock, queryClient]);
  // Final cleanup: abort every open SSE on view unmount or
  // connector-instance switch.
  useEffect(() => {
    const subs = lockSubscriptionsRef.current;
    return () => {
      for (const ac of subs.values()) ac.abort();
      subs.clear();
    };
  }, [connectorInstanceId]);
  const lockedReason = jobLockReason(runningJobs, {
    kind: "connectorInstance",
    id: connectorInstanceId,
  });
  const syncState = useConnectorInstanceSync(connectorInstanceId);
  // When the user kicks off a sync from inside this view, refetch
  // the runningJobs list so the lock alert appears immediately
  // instead of waiting for the next mount or for the worker's
  // first SSE event to propagate. The backend lock check is the
  // actual safety — this is purely a UX hint.
  useEffect(() => {
    if (syncState.jobStatus !== null) {
      queryClient.invalidateQueries({
        queryKey: queryKeys.connectorInstances.runningJobs(connectorInstanceId),
      });
    }
  }, [syncState.jobStatus, connectorInstanceId, queryClient]);
  // Read slug off the cached connector-instance query so the reconnect
  // hook can dispatch to the right SDK group + popup hook. Same query
  // key as `ConnectorInstanceDataItem` below — React Query dedups, so
  // this isn't a second network round-trip.
  const instanceQueryForSlug = sdk.connectorInstances.get(connectorInstanceId);
  // #1076: the palette's Recent.
  useRecordRecentVisit(
    "connector_instance",
    instanceQueryForSlug.data?.connectorInstance
  );
  const definitionSlug =
    instanceQueryForSlug.data?.connectorInstance.connectorDefinition?.slug ??
    "";
  const reconnectState = useReconnectConnectorInstance(
    connectorInstanceId,
    definitionSlug
  );
  // #780: one query for the instance's own endpoints, fetched only for a
  // REST API connector; `isTestableEndpointEntity` decides from it.
  const isRestApi = definitionSlug === "rest-api";
  const endpointsQuery = sdk.apiConnector.endpoints.list(connectorInstanceId, {
    enabled: isRestApi,
  });
  const endpointEntityIds = useMemo(
    () =>
      new Set((endpointsQuery.data?.endpoints ?? []).map((ep) => ep.entity.id)),
    [endpointsQuery.data]
  );
  const isTestableEntity = (entityId: string) =>
    isTestableEndpointEntity(entityId, {
      isRestApi,
      endpointsFailed: endpointsQuery.isError,
      endpointEntityIds,
    });

  const handleDelete = useCallback(() => {
    deleteMutation.mutate(undefined, {
      invalidate: connectorInstanceDeleteKeys(),
      onSuccess: () => {
        setDeleteDialogOpen(false);
        navigate({ to: "/connectors" });
      },
    });
  }, [deleteMutation, navigate]);

  const handleRename = useCallback(
    (newName: string) => {
      renameMutation.mutate(
        { name: newName },
        {
          invalidate: [
            queryKeys.connectorInstances.root,
            queryKeys.connectorInstances.get(connectorInstanceId),
          ],
          onSuccess: () => setEditDialogOpen(false),
        }
      );
    },
    [renameMutation, connectorInstanceId]
  );

  const handleCapabilityChange = useCallback(
    (body: ConnectorInstancePatchRequestBody) => {
      updateMutation.mutate(body, {
        invalidate: [
          queryKeys.connectorInstances.root,
          queryKeys.connectorInstances.get(connectorInstanceId),
        ],
      });
    },
    [updateMutation, connectorInstanceId]
  );

  const handleCreateEntityClose = useCallback(() => {
    setCreateEntityOpen(false);
    createEntityMutation.reset();
  }, [createEntityMutation]);

  const handleCreateEntitySubmit = useCallback(
    (body: ConnectorEntityCreateRequestBody) => {
      createEntityMutation.mutate(body, {
        invalidate: [queryKeys.connectorEntities.root],
        onSuccess: handleCreateEntityClose,
      });
    },
    [createEntityMutation, handleCreateEntityClose]
  );

  const pagination = usePagination({
    sortFields: [
      { field: "key", label: "Key" },
      { field: "label", label: "Label" },
      { field: "created", label: "Created" },
    ],
    defaultSortBy: "created",
    defaultSortOrder: "asc",
  });

  return (
    <Box>
      <ConnectorInstanceDataItem id={connectorInstanceId}>
        {(instanceResult) => (
          <DataResult
            pageTitle="Connector"
            results={{ instance: instanceResult }}
          >
            {({
              instance,
            }: {
              instance: ConnectorInstanceGetResponsePayload;
            }) => {
              const ci = instance.connectorInstance;
              const isWriteEnabled = ci.enabledCapabilityFlags?.write === true;
              // #1276: the install may not offer this connector's type.
              const isTypeActive = isConnectorTypeActive(ci);
              // Primary action decision tree (ordered from most-urgent
              // to least): error → reconnect; sync configured → sync;
              // else → edit. The reconnect path supersedes sync because
              // sync can't succeed against revoked credentials anyway,
              // and we don't want the user clicking Sync first only to
              // see another auth error.
              const isInError = ci.status === "error";
              const isSyncConfigured = ci.enabledCapabilityFlags?.sync === true;
              const gates = connectorInstanceActionGates({
                capabilities: ci.capabilities,
                canCreateEntity: canOnResource("entity", "create"),
                isWriteEnabled,
                isTypeActive,
                lockedReason,
              });
              const editAction =
                gates.edit.kind === "hide" ? null : (
                  <GatedButton
                    variant="contained"
                    startIcon={<EditIcon />}
                    onClick={() => setEditDialogOpen(true)}
                    gate={gates.edit}
                  >
                    Edit
                  </GatedButton>
                );
              const syncAction = (
                <ConnectorInstanceSyncButtonUI
                  syncEligible={ci.syncEligible ?? false}
                  identityWarnings={ci.identityWarnings}
                  isStarting={syncState.isStarting}
                  jobStatus={syncState.jobStatus}
                  onSync={syncState.onSync}
                  variant="contained"
                  gate={gates.sync}
                />
              );
              const reconnectAction =
                gates.reconnect.kind === "hide" ? null : (
                  <ConnectorInstanceReconnectButtonUI
                    status={ci.status}
                    isReconnecting={reconnectState.isReconnecting}
                    errorMessage={reconnectState.errorMessage}
                    onReconnect={reconnectState.onReconnect}
                    onDismissError={reconnectState.onDismissError}
                    variant="contained"
                  />
                );
              const primaryAction = isInError
                ? reconnectAction
                : isSyncConfigured
                  ? syncAction
                  : editAction;
              const slug = ci.connectorDefinition?.slug ?? "";
              const canEditLayoutPlan = EDIT_PLAN_SLUGS.has(slug);
              // Modify Layout Plan is only meaningful for connectors
              // with a live upstream the user can reshape against
              // (`EDIT_PLAN_SLUGS`). For everything else we don't
              // render the entry at all — a disabled item just
              // clutters the menu with an unactionable affordance.
              const secondaryActions = [
                ...(isInError || isSyncConfigured
                  ? [
                      {
                        label: "Edit",
                        icon: <EditIcon />,
                        onClick: () => setEditDialogOpen(true),
                        gate: gates.edit,
                      },
                    ]
                  : []),
                ...(canEditLayoutPlan
                  ? [
                      {
                        label: "Modify Layout Plan",
                        icon: <ViewQuiltIcon />,
                        onClick: () =>
                          navigate({
                            to: "/connectors/$connectorInstanceId/layout-plan/edit",
                            params: { connectorInstanceId },
                          }),
                        gate: gates.editLayoutPlan,
                      },
                    ]
                  : []),
                {
                  label: "Delete",
                  icon: <DeleteIcon />,
                  onClick: () => setDeleteDialogOpen(true),
                  color: "error" as const,
                  gate: gates.delete,
                },
              ];
              return (
                <Stack spacing={4}>
                  <ConnectorInstanceLockAlertUI
                    zone={zone}
                    runningJobs={runningJobs}
                  />
                  {!isTypeActive && <ConnectorTypeInactiveAlertUI />}
                  <PageHeader
                    breadcrumbs={[
                      { label: "Dashboard", href: "/" },
                      { label: "Connectors", href: "/connectors" },
                      { label: ci.name },
                    ]}
                    onNavigate={(href) => navigate({ to: href })}
                    title={ci.name}
                    icon={<Icon name={IconName.MemoryChip} />}
                    titleAction={
                      <FavoriteToggle
                        target={{ type: "connector_instance", id: ci.id }}
                        name={ci.name}
                        isFavorite={ci.isFavorite ?? false}
                      />
                    }
                    primaryAction={primaryAction}
                    secondaryActions={secondaryActions}
                  >
                    <MetadataList
                      direction="vertical"
                      layout="responsive"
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
                        {
                          label: "Connector",
                          value: ci.connectorDefinition?.display ?? "",
                          hidden: !ci.connectorDefinition,
                        },
                        {
                          label: "Config",
                          value: (
                            <HighlightedCode
                              label="Config"
                              code={JSON.stringify(ci.config, null, 2)}
                              language="json"
                              maxHeight={320}
                            />
                          ),
                          hidden:
                            !ci.config || Object.keys(ci.config).length === 0,
                        },
                        {
                          label: "Last sync",
                          value: ci.lastSyncAt ? (
                            <DateTimeText value={ci.lastSyncAt} zone={zone} />
                          ) : (
                            ""
                          ),
                          hidden: !ci.lastSyncAt,
                        },
                        {
                          // #1164: endpoints the last sync stopped at a limit.
                          label: "Sync limits",
                          value: (
                            <SyncTruncationNoteUI
                              truncations={ci.lastSyncTruncation ?? []}
                            />
                          ),
                          hidden: !ci.lastSyncTruncation?.length,
                        },
                        {
                          label: "Error",
                          value: ci.lastErrorMessage ?? "",
                          hidden: !(
                            ci.status === "error" && ci.lastErrorMessage
                          ),
                        },
                        {
                          label: "Created",
                          value: (
                            <DateTimeText value={ci.created} zone={zone} />
                          ),
                        },
                        {
                          label: "Capabilities",
                          value: (
                            <ConnectorInstanceCapabilityFlagsUI
                              supported={
                                ci.connectorDefinition?.capabilityFlags
                              }
                              flags={ci.enabledCapabilityFlags}
                              canEdit={gates.canEditFlags}
                              lockedReason={lockedReason}
                              isPending={updateMutation.isPending}
                              onChange={(flag, checked) =>
                                handleCapabilityChange({
                                  name: ci.name,
                                  enabledCapabilityFlags: {
                                    ...ci.enabledCapabilityFlags,
                                    read: true,
                                    [flag]: checked,
                                  },
                                })
                              }
                            />
                          ),
                          variant: "chip",
                        },
                        connectorTags.metadataItem({
                          canWrite: ci.capabilities.write,
                          name: ci.name,
                        }),
                      ]}
                    />
                  </PageHeader>
                  <TagsDialogUI {...connectorTags.dialogProps(ci.name)} />

                  <PageSection
                    title="Entities"
                    icon={<Icon name={IconName.DataObject} />}
                    primaryAction={
                      gates.createEntity.kind === "hide" ? null : (
                        <GatedButton
                          variant="contained"
                          size="small"
                          onClick={() => setCreateEntityOpen(true)}
                          gate={gates.createEntity}
                        >
                          Create Entity
                        </GatedButton>
                      )
                    }
                  >
                    <PaginationToolbar {...pagination.toolbarProps} />

                    <Box sx={{ mt: 2 }}>
                      <ConnectorEntityDataList
                        query={
                          {
                            connectorInstanceIds: connectorInstanceId,
                            include: "fieldMappings",
                            ...pagination.queryParams,
                          } as ConnectorEntityListRequestQuery
                        }
                      >
                        {(entitiesResult) => (
                          <SyncTotal
                            total={entitiesResult.data?.total}
                            setTotal={pagination.setTotal}
                          >
                            <DataResult results={{ entities: entitiesResult }}>
                              {({
                                entities,
                              }: {
                                entities: ConnectorEntityListWithMappingsResponsePayload;
                              }) => {
                                if (entities.connectorEntities.length === 0) {
                                  return (
                                    <EmptyState
                                      icon={<Icon name={IconName.DataObject} />}
                                      title="No entities found"
                                    />
                                  );
                                }

                                return (
                                  <Stack spacing={1}>
                                    {entities.connectorEntities.map(
                                      (entity) => (
                                        <ConnectorEntityCardUI
                                          key={entity.id}
                                          connectorEntity={entity}
                                          onTestEndpoint={
                                            isTestableEntity(entity.id)
                                              ? () => {
                                                  setTestingEndpoint({
                                                    entityId: entity.id,
                                                    label: entity.label,
                                                  });
                                                  setTestOpen(true);
                                                }
                                              : undefined
                                          }
                                          testEndpointGate={endpointTestGate({
                                            canReadEntity:
                                              entity.capabilities.read,
                                            isTypeActive,
                                          })}
                                        />
                                      )
                                    )}
                                  </Stack>
                                );
                              }}
                            </DataResult>
                          </SyncTotal>
                        )}
                      </ConnectorEntityDataList>
                    </Box>
                  </PageSection>
                  <DeleteConnectorInstanceDialog
                    open={deleteDialogOpen}
                    onClose={() => {
                      deleteMutation.reset();
                      setDeleteDialogOpen(false);
                    }}
                    connectorInstanceName={ci.name}
                    onConfirm={handleDelete}
                    isPending={deleteMutation.isPending}
                    impact={impactQuery.data ?? null}
                    isLoadingImpact={impactQuery.isLoading && deleteDialogOpen}
                    serverError={toServerError(deleteMutation.error)}
                  />

                  <EditConnectorInstanceDialog
                    open={editDialogOpen}
                    onClose={() => {
                      renameMutation.reset();
                      setEditDialogOpen(false);
                    }}
                    currentName={ci.name}
                    onConfirm={handleRename}
                    isPending={renameMutation.isPending}
                    serverError={toServerError(renameMutation.error)}
                  />

                  {testingEndpoint ? (
                    <EndpointTestDialog
                      open={testOpen}
                      instanceId={connectorInstanceId}
                      endpointEntityId={testingEndpoint.entityId}
                      endpointLabel={testingEndpoint.label}
                      onClose={() => setTestOpen(false)}
                    />
                  ) : null}

                  <CreateConnectorEntityDialog
                    open={createEntityOpen}
                    onClose={handleCreateEntityClose}
                    onSubmit={handleCreateEntitySubmit}
                    isPending={createEntityMutation.isPending}
                    serverError={toServerError(createEntityMutation.error)}
                    lockedConnectorInstance={{
                      id: connectorInstanceId,
                      name: ci.name,
                    }}
                  />
                  {/*
                      Sync feedback floats in a closeable toast (Snackbar)
                      anchored bottom-right — keeps the view surface
                      uncluttered while the job runs. The component renders
                      nothing when there's no in-flight job and no
                      finished result/error to show.
                    */}
                  {isSyncConfigured ? (
                    <ConnectorInstanceSyncFeedbackUI
                      jobStatus={syncState.jobStatus}
                      progress={syncState.progress}
                      progressDetail={syncState.progressDetail}
                      recordCounts={syncState.recordCounts}
                      replayWarnings={syncState.replayWarnings}
                      replayWarningsOmitted={syncState.replayWarningsOmitted}
                      truncations={syncState.truncations}
                      repeatedSourceIds={syncState.repeatedSourceIds}
                      removalsPending={syncState.removalsPending}
                      editLayoutPlanLink={
                        // #1009: the same condition as the Modify Layout
                        // Plan menu item, so the link only goes where the
                        // caller could already go.
                        EDIT_PLAN_SLUGS.has(
                          ci.connectorDefinition?.slug ?? ""
                        ) && gates.editLayoutPlan.kind === "allow"
                          ? { connectorInstanceId }
                          : null
                      }
                      errorMessage={syncState.errorMessage}
                      onDismissResult={syncState.onDismissResult}
                      showReconnect={isAuthFailureMessage(
                        syncState.errorMessage
                      )}
                      onReconnect={reconnectState.onReconnect}
                      isReconnecting={reconnectState.isReconnecting}
                    />
                  ) : null}
                </Stack>
              );
            }}
          </DataResult>
        )}
      </ConnectorInstanceDataItem>
    </Box>
  );
};
