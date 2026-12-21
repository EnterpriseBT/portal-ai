import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import type {
  ConnectorEntityGetResponsePayload,
  ConnectorEntityPatchRequestBody,
  ResolvedColumn,
  EntityRecordListRequestQuery,
  EntityRecordListResponsePayload,
  EntityRecordCountResponsePayload,
  FieldMappingListResponsePayload,
  RunningJobSummary,
  ConnectorEntityImpactResponsePayload,
} from "@portalai/core/contracts";
import type { BulkSelection } from "@portalai/core/models";
import type { DisplayZone } from "@portalai/core/utils";
import {
  Box,
  BulkActionBar,
  GatedButton,
  SelectAllMatchingBanner,
  Icon,
  IconName,
  PageSection,
  Stack,
} from "@portalai/core/ui";
import type { ActionGate, MetadataItem } from "@portalai/core/ui";
import AddIcon from "@mui/icons-material/Add";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import RefreshIcon from "@mui/icons-material/Refresh";

import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import { sdk, queryKeys } from "../api/sdk";
import { connectorEntityDeleteKeys } from "../utils/delete-invalidation.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { useRecordRecentVisit } from "../utils/use-recent-visits.util";
import { useObjectTags } from "../utils/use-object-tags.util";
import { TagsDialogUI } from "../components/TagsDialog.component";
import { toServerError } from "../utils/api.util";
import type { ServerError } from "../utils/api.util";
import DataResult from "../components/DataResult.component";
import { ClearEntityRecordsDialog } from "../components/ClearEntityRecordsDialog.component";
import { ConnectorInstanceLockAlertUI } from "../components/ConnectorInstanceLockAlert.component";
import { jobLockReason } from "../utils/running-job-label.util";
import { BULK_DELETE_CANCEL_NOTE } from "../utils/bulk-action-messages.util";
import { entityDetailActionGates } from "../utils/entity-actions.util";
import { isConnectorTypeActive } from "../utils/connector-type.util";
import { useToast } from "../utils/toast.context";
import { sse } from "../api/sse.api";
import { awaitJobCompletion } from "../utils/job-stream.util";
import { DeleteConnectorEntityDialog } from "../components/DeleteConnectorEntityDialog.component";
import { EditConnectorEntityDialog } from "../components/EditConnectorEntityDialog.component";
import { CreateEntityRecordDialog } from "../components/CreateEntityRecordDialog.component";
import { CuratedViewEditorDialog } from "../components/CuratedViewEditorDialog.component";
import { EntityDetailHeaderUI } from "../components/EntityDetailHeader.component";
import { useCreateGate } from "../utils/use-create-gate.util";
import type { EntityRecordCreateRequestBody } from "@portalai/core/contracts";
import { BidirectionalConsistencyBanner } from "../components/BidirectionalConsistencyBanner.component";
import { SyncTotal } from "../components/SyncTotal.component";
import { SyncNextCursor } from "../components/SyncNextCursor.component";
import { SyncColumns } from "../components/SyncColumns.component";
import {
  usePagination,
  PaginationToolbar,
  type PaginationPersistedState,
} from "../components/PaginationToolbar.component";
import { useStorage } from "../utils/storage.util";
import { serverErrorMessage } from "../utils/permission-denied.util";
import {
  stripInvalidColumns,
  isFilterExpressionEmpty,
} from "../utils/advanced-filter-builder.util";
import {
  EntityRecordDataTable,
  EntityRecordDataTableUI,
} from "../components/EntityRecordDataTable.component";
import { ConfirmBulkActionDialog } from "../components/ConfirmBulkActionDialog.component";
import { BulkEditRecordsDialog } from "../components/BulkEditRecordsDialog.component";
import {
  OVER_CAP_REASON,
  useTableSelection,
  type TableFilterQuery,
} from "../utils/use-table-selection.util";
import { useStartBulkAction } from "../utils/use-start-bulk-action.util";

/** #1304: a bulk action the records table starts. */
export interface BulkRecordActionRequest {
  actionId: "entity_record.delete" | "entity_record.edit";
  selection: BulkSelection;
  input: Record<string, unknown>;
}

// ── Pure UI ─────────────────────────────────────────────────────────

export interface BidirectionalFieldMappingRef {
  id: string;
  sourceField: string;
}

export interface EntityDetailViewUIProps {
  entity: ConnectorEntityGetResponsePayload["connectorEntity"];
  /** The zone its times show in (#1407). */
  zone: DisplayZone;
  connectorInstanceName?: string;
  recordCount?: number;
  lastSyncAt?: number | null;
  /** Field mappings of type reference-array that have a back-reference configured. */
  bidirectionalFieldMappings?: BidirectionalFieldMappingRef[];
  /** #1115: the entity's Tags row, appended last to its metadata list. */
  tagsItem?: MetadataItem;
  /**
   * #1368: Create view, gated like the Views page's Create (a view is a new
   * object, not a change to the entity, so no entity lock or flag applies).
   * No `onOpenCreateView` = no Create view action.
   */
  createViewGate?: ActionGate;
  onOpenCreateView?: () => void;
  /** #1389: Pin the entity, gated on creating pins (it only reads, so no
   *  job lock or write flag applies). No `onPin` = no Pin action. */
  pinGate?: ActionGate;
  onPin?: () => void;
  isPinning?: boolean;
  /** Whether the connector instance has write capability. */
  isWriteEnabled?: boolean;
  /** #1276: the install offers the connector's type. Omitted = yes. */
  isTypeActive?: boolean;
  /** Called when user confirms entity deletion. */
  onDelete?: () => void;
  /** Whether the delete mutation is in progress. */
  isDeleting?: boolean;
  /** Server error from the delete mutation. */
  deleteServerError?: ServerError | null;
  /** Impact data for deletion. */
  deleteImpact?: ConnectorEntityImpactResponsePayload | null;
  /** Whether impact is loading. */
  isLoadingDeleteImpact?: boolean;
  /** Whether the delete dialog is open. */
  deleteDialogOpen?: boolean;
  /** Open/close the delete dialog. */
  onOpenDeleteDialog?: () => void;
  onCloseDeleteDialog?: () => void;
  /** Called when user submits entity edit. */
  onUpdate?: (body: ConnectorEntityPatchRequestBody) => void;
  isUpdating?: boolean;
  updateServerError?: ServerError | null;
  editDialogOpen?: boolean;
  onOpenEditDialog?: () => void;
  onCloseEditDialog?: () => void;
  /** Create record dialog state */
  createRecordDialogOpen?: boolean;
  onOpenCreateRecordDialog?: () => void;
  onCloseCreateRecordDialog?: () => void;
  onCreateRecord?: (body: EntityRecordCreateRequestBody) => void;
  isCreatingRecord?: boolean;
  createRecordServerError?: ServerError | null;
  /** Called when user clicks "Re-validate All". */
  onRevalidate?: () => void;
  isRevalidating?: boolean;
  /**
   * Non-terminal jobs that would block mutations against this entity
   * (#453). Non-empty ⇒ the lock alert renders and the delete-records
   * action disables with a tooltip naming the running work.
   */
  runningJobs?: RunningJobSummary[];
  /** Clear-records dialog state (#453). */
  clearRecordsDialogOpen?: boolean;
  onOpenClearRecordsDialog?: () => void;
  onCloseClearRecordsDialog?: () => void;
  /** Fires after the typed confirmation validates — enqueues the clear. */
  onClearRecords?: () => void;
  isClearingRecords?: boolean;
  clearRecordsServerError?: ServerError | null;
  /**
   * #1304: start a bulk delete or edit on the selected records. Resolves
   * once the job is enqueued (the dialog closes, the selection clears);
   * rejects on a refusal, which `bulkServerError` shows in the dialog.
   * Omitted = no selection column.
   */
  onBulkRecordAction?: (req: BulkRecordActionRequest) => Promise<unknown>;
  isBulkStarting?: boolean;
  bulkServerError?: ServerError | null;
  /** A bulk dialog opened or closed: the container resets the start. */
  onBulkDialogChange?: () => void;
}

export const EntityDetailViewUI: React.FC<EntityDetailViewUIProps> = ({
  entity,
  zone,
  connectorInstanceName,
  recordCount,
  lastSyncAt,
  bidirectionalFieldMappings,
  tagsItem,
  createViewGate,
  onOpenCreateView,
  pinGate,
  onPin,
  isPinning = false,
  isWriteEnabled,
  isTypeActive = true,
  onDelete,
  isDeleting,
  deleteServerError,
  deleteImpact,
  isLoadingDeleteImpact,
  deleteDialogOpen,
  onOpenDeleteDialog,
  onCloseDeleteDialog,
  onUpdate,
  isUpdating,
  updateServerError,
  editDialogOpen,
  onOpenEditDialog,
  onCloseEditDialog,
  createRecordDialogOpen,
  onOpenCreateRecordDialog,
  onCloseCreateRecordDialog,
  onCreateRecord,
  isCreatingRecord,
  createRecordServerError,
  onRevalidate,
  isRevalidating,
  runningJobs,
  clearRecordsDialogOpen,
  onOpenClearRecordsDialog,
  onCloseClearRecordsDialog,
  onClearRecords,
  isClearingRecords,
  clearRecordsServerError,
  onBulkRecordAction,
  isBulkStarting = false,
  bulkServerError = null,
  onBulkDialogChange,
}) => {
  const navigate = useNavigate();

  const isLockedByJob = (runningJobs?.length ?? 0) > 0;
  const gates = entityDetailActionGates({
    capabilities: entity.capabilities,
    isWriteEnabled: isWriteEnabled === true,
    isTypeActive,
    lockedReason: jobLockReason(runningJobs ?? [], {
      kind: "connectorEntity",
      id: entity.id,
    }),
    isUpdating: isUpdating === true,
    isDeleting: isDeleting === true,
    isClearingRecords: isClearingRecords === true,
    isRevalidating: isRevalidating === true,
  });

  // Column definitions captured from the first successful API response.
  // Used to populate the advanced filter builder and validate persisted filters.
  const [columnDefs, setColumnDefs] = React.useState<ResolvedColumn[]>([]);

  const { value: storedPagination, setValue: persistPagination } =
    useStorage<PaginationPersistedState>({
      key: `pagination:entity-records:${entity.id}`,
      defaultValue: {
        search: "",
        filters: {},
        sortBy: "created",
        sortOrder: "asc",
        limit: 10,
      },
    });

  // 4.4 — Strip persisted filters that reference removed columns on load.
  const cleanedInitialValue = React.useMemo(() => {
    if (
      !storedPagination.advancedFilters ||
      isFilterExpressionEmpty(storedPagination.advancedFilters) ||
      columnDefs.length === 0
    ) {
      return storedPagination;
    }
    const validKeys = new Set(columnDefs.map((c) => c.normalizedKey));
    const [cleaned, removed] = stripInvalidColumns(
      storedPagination.advancedFilters,
      validKeys
    );
    if (removed.length > 0) {
      console.warn(
        `[AdvancedFilters] Stripped filters for removed columns: ${removed.join(", ")}`
      );
      // Persist the cleaned state immediately so the stale refs don't reload
      persistPagination({ ...storedPagination, advancedFilters: cleaned });
    }
    return { ...storedPagination, advancedFilters: cleaned };
  }, [storedPagination, columnDefs, persistPagination]);

  const pagination = usePagination({
    sortFields: [{ field: "created", label: "Created" }],
    defaultSortBy: "created",
    defaultSortOrder: "asc",
    initialValue: cleanedInitialValue,
    onPersist: persistPagination,
    columnDefinitions: columnDefs,
    // #433: this is the one list that reaches hundreds of thousands of rows,
    // where offset pagination stops being flat — the deepest page measured
    // 39s on app-dev. Cursors keep every page the same cost.
    mode: "keyset",
  });

  const handleSort = (column: string) => {
    if (pagination.sortBy === column) {
      pagination.toggleSortOrder();
    } else {
      pagination.setSortBy(column);
      pagination.setSortOrder("asc");
    }
  };

  // #1304: the list's search and filter, which an all-matching selection
  // replays; changing either (or the entity) clears the selection.
  const qp = pagination.queryParams;
  const filterQuery: TableFilterQuery = {
    search: typeof qp.search === "string" ? qp.search : undefined,
    filters: typeof qp.filters === "string" ? qp.filters : undefined,
  };
  const tableSelection = useTableSelection(
    JSON.stringify([entity.id, filterQuery])
  );
  const bulkCount = tableSelection.count(pagination.total);
  const bulkGate = tableSelection.overCap
    ? ({ kind: "disable", reason: OVER_CAP_REASON } as const)
    : gates.bulkRecords;
  const selectable = !!onBulkRecordAction && gates.bulkRecords.kind !== "hide";
  const [bulkDialog, setBulkDialog] = React.useState<"delete" | "edit" | null>(
    null
  );
  const openBulkDialog = (kind: "delete" | "edit" | null) => {
    onBulkDialogChange?.();
    setBulkDialog(kind);
  };
  const startBulk = (
    actionId: BulkRecordActionRequest["actionId"],
    input: Record<string, unknown>
  ) => {
    onBulkRecordAction?.({
      actionId,
      selection: tableSelection.toBulkSelection(filterQuery),
      input,
    }).then(
      () => {
        setBulkDialog(null);
        tableSelection.clear();
      },
      // Shown in the dialog through bulkServerError.
      () => {}
    );
  };
  const recordsNoun = `${bulkCount.toLocaleString()} ${bulkCount === 1 ? "record" : "records"}`;

  return (
    <Box>
      <Stack spacing={4}>
        <EntityDetailHeaderUI
          zone={zone}
          entity={entity}
          connectorInstanceName={connectorInstanceName}
          recordCount={recordCount}
          lastSyncAt={lastSyncAt}
          tagsItem={tagsItem}
          editGate={gates.edit}
          deleteGate={gates.delete}
          createViewGate={createViewGate}
          onOpenCreateView={onOpenCreateView}
          pinGate={
            isPinning && pinGate?.kind === "allow"
              ? { kind: "disable", reason: "Pinning…" }
              : pinGate
          }
          onPin={onPin}
          onOpenEditDialog={onOpenEditDialog}
          onOpenDeleteDialog={onOpenDeleteDialog}
          onNavigate={(href) => navigate({ to: href })}
        />

        {/* Bidirectional consistency warnings */}
        {bidirectionalFieldMappings &&
          bidirectionalFieldMappings.length > 0 && (
            <Stack spacing={1}>
              {bidirectionalFieldMappings.map((fm) => (
                <BidirectionalConsistencyBanner
                  key={fm.id}
                  fieldMappingId={fm.id}
                  sourceField={fm.sourceField}
                />
              ))}
            </Stack>
          )}

        {/* Running-job lock notice (#453 / Async Job State rules) */}
        {isLockedByJob && (
          <ConnectorInstanceLockAlertUI
            zone={zone}
            runningJobs={runningJobs ?? []}
            paused="Editing this entity, changing its records, and re-validating"
          />
        )}

        {/* Data table */}
        <PageSection
          title="Records"
          icon={<Icon name={IconName.DataObject} />}
          primaryAction={
            // Wrap + right-align so the cluster reflows instead of spilling
            // when the section narrows (layout is the view's job).
            <Stack
              direction="row"
              spacing={1}
              useFlexGap
              sx={{ flexWrap: "wrap", justifyContent: "flex-end", rowGap: 1 }}
            >
              {onOpenClearRecordsDialog && (
                <GatedButton
                  variant="outlined"
                  size="small"
                  color="error"
                  startIcon={<DeleteIcon />}
                  onClick={onOpenClearRecordsDialog}
                  gate={gates.clearRecords}
                  data-testid="open-clear-entity-records"
                >
                  {isClearingRecords ? "Deleting…" : "Delete records"}
                </GatedButton>
              )}
              {onRevalidate && (
                <GatedButton
                  variant="outlined"
                  size="small"
                  startIcon={<RefreshIcon />}
                  onClick={onRevalidate}
                  gate={gates.revalidate}
                >
                  {isRevalidating ? "Re-validating..." : "Re-validate All"}
                </GatedButton>
              )}
              {columnDefs.length > 0 && onOpenCreateRecordDialog && (
                <GatedButton
                  variant="outlined"
                  size="small"
                  startIcon={<AddIcon />}
                  onClick={onOpenCreateRecordDialog}
                  gate={gates.createRecord}
                >
                  Create
                </GatedButton>
              )}
            </Stack>
          }
        >
          <PaginationToolbar
            {...pagination.toolbarProps}
            // #821: search matches text columns only (the trigram-indexed
            // ones), as on views; other values are reached through filters.
            searchPlaceholder="Search text columns"
          />

          <Box sx={{ mt: 2 }}>
            <EntityRecordDataTable
              connectorEntityId={entity.id}
              query={pagination.queryParams as EntityRecordListRequestQuery}
            >
              {(listResult) => (
                <SyncNextCursor
                  nextCursor={listResult.data?.nextCursor}
                  setNextCursor={pagination.setNextCursor}
                >
                  <SyncTotal
                    total={listResult.data?.total}
                    setTotal={pagination.setTotal}
                  >
                    <DataResult results={{ records: listResult }}>
                      {({
                        records,
                      }: {
                        records: EntityRecordListResponsePayload;
                      }) => {
                        const rowRecordId = new Map<
                          Record<string, unknown>,
                          string
                        >();
                        // #433: the last page is served by inverting the sort
                        // and taking page one, so its rows arrive reversed —
                        // transformPage puts them back into display order.
                        const rows = pagination
                          .transformPage(records.records)
                          .map((r) => {
                            const row = {
                              ...(r.normalizedData ?? {}),
                              isValid: r.isValid,
                            } as Record<string, unknown>;
                            rowRecordId.set(row, r.id);
                            return row;
                          });
                        // #794: a record opens through its row's link.
                        // A row without a record id gets no link, not a
                        // link to a broken route.
                        const recordHref = (row: Record<string, unknown>) => {
                          const recordId = rowRecordId.get(row);
                          return recordId
                            ? `/entities/${entity.id}/records/${recordId}`
                            : "";
                        };
                        const recordId = (row: Record<string, unknown>) =>
                          rowRecordId.get(row) ?? "";
                        const pageSelected =
                          rows.length > 0 &&
                          rows.every((r) =>
                            tableSelection.selection.selectedIds.has(
                              recordId(r)
                            )
                          );
                        return (
                          <SyncColumns
                            columns={records.columns}
                            setColumns={setColumnDefs}
                          >
                            <EntityRecordDataTableUI
                              zone={zone}
                              connectorEntityId={entity.id}
                              rows={rows}
                              columns={records.columns}
                              source={records.source}
                              sortColumn={pagination.sortBy}
                              sortDirection={pagination.sortOrder}
                              onSort={handleSort}
                              rowHref={recordHref}
                              toolbar={
                                selectable ? (
                                  <Stack spacing={1}>
                                    <BulkActionBar
                                      count={bulkCount}
                                      allMatching={tableSelection.allMatching}
                                      onClear={tableSelection.clear}
                                    >
                                      {(bar) => (
                                        <>
                                          <GatedButton
                                            size="small"
                                            variant="outlined"
                                            startIcon={<EditIcon />}
                                            gate={bar.gate(bulkGate)}
                                            onClick={() =>
                                              openBulkDialog("edit")
                                            }
                                          >
                                            Edit fields
                                          </GatedButton>
                                          <GatedButton
                                            size="small"
                                            variant="outlined"
                                            color="error"
                                            startIcon={<DeleteIcon />}
                                            gate={bar.gate(bulkGate)}
                                            onClick={() =>
                                              openBulkDialog("delete")
                                            }
                                          >
                                            Delete
                                          </GatedButton>
                                        </>
                                      )}
                                    </BulkActionBar>
                                    {(pageSelected ||
                                      tableSelection.allMatching) && (
                                      <SelectAllMatchingBanner
                                        pageCount={rows.length}
                                        totalMatching={records.total}
                                        allMatching={tableSelection.allMatching}
                                        onSelectAllMatching={
                                          tableSelection.selectAllMatching
                                        }
                                      />
                                    )}
                                  </Stack>
                                ) : undefined
                              }
                              {...(selectable
                                ? {
                                    getRowId: recordId,
                                    selection: tableSelection.selection,
                                  }
                                : {})}
                            />
                          </SyncColumns>
                        );
                      }}
                    </DataResult>
                  </SyncTotal>
                </SyncNextCursor>
              )}
            </EntityRecordDataTable>
          </Box>
        </PageSection>

        {editDialogOpen !== undefined && onCloseEditDialog && onUpdate && (
          <EditConnectorEntityDialog
            open={!!editDialogOpen}
            onClose={onCloseEditDialog}
            entity={entity}
            onSubmit={onUpdate}
            isPending={isUpdating}
            serverError={updateServerError ?? null}
          />
        )}

        {createRecordDialogOpen !== undefined &&
          onCloseCreateRecordDialog &&
          onCreateRecord && (
            <CreateEntityRecordDialog
              zone={zone}
              open={!!createRecordDialogOpen}
              onClose={onCloseCreateRecordDialog}
              columns={columnDefs}
              onSubmit={onCreateRecord}
              isPending={isCreatingRecord}
              serverError={createRecordServerError ?? null}
            />
          )}

        {clearRecordsDialogOpen !== undefined &&
          onCloseClearRecordsDialog &&
          onClearRecords && (
            <ClearEntityRecordsDialog
              open={!!clearRecordsDialogOpen}
              entityLabel={entity.label}
              recordCount={recordCount ?? 0}
              isPending={!!isClearingRecords}
              serverError={clearRecordsServerError ?? null}
              onConfirm={onClearRecords}
              onClose={onCloseClearRecordsDialog}
            />
          )}

        {selectable && (
          <>
            <ConfirmBulkActionDialog
              open={bulkDialog === "delete"}
              title="Delete records"
              message={
                tableSelection.allMatching
                  ? `Delete all ${recordsNoun} matching this list from ${entity.label}? Records added after you start aren't included. ${BULK_DELETE_CANCEL_NOTE}`
                  : `Delete ${recordsNoun} from ${entity.label}? ${BULK_DELETE_CANCEL_NOTE}`
              }
              confirmLabel={`Delete ${recordsNoun}`}
              pendingLabel="Starting…"
              destructive
              typedConfirmation={
                tableSelection.allMatching ? entity.label : null
              }
              isPending={isBulkStarting}
              serverError={bulkServerError}
              onConfirm={() => startBulk("entity_record.delete", {})}
              onClose={() => openBulkDialog(null)}
            />
            <BulkEditRecordsDialog
              zone={zone}
              open={bulkDialog === "edit"}
              columns={columnDefs}
              count={bulkCount}
              isPending={isBulkStarting}
              serverError={bulkServerError}
              onSubmit={(data) => startBulk("entity_record.edit", { data })}
              onClose={() => openBulkDialog(null)}
            />
          </>
        )}

        {deleteDialogOpen !== undefined && onCloseDeleteDialog && onDelete && (
          <DeleteConnectorEntityDialog
            open={!!deleteDialogOpen}
            onClose={onCloseDeleteDialog}
            connectorEntityLabel={entity.label}
            onConfirm={onDelete}
            isPending={isDeleting}
            impact={deleteImpact ?? null}
            isLoadingImpact={isLoadingDeleteImpact}
            serverError={deleteServerError ?? null}
          />
        )}
      </Stack>
    </Box>
  );
};

// ── Container ───────────────────────────────────────────────────────

interface EntityDetailViewProps {
  entityId: string;
}

export const EntityDetailView: React.FC<EntityDetailViewProps> = ({
  entityId,
}) => {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const zone = useViewerTimeZone();
  // #1115: the entity's tags, as a metadata row with an Edit dialog.
  const entityTags = useObjectTags({ type: "entity", id: entityId });

  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [createRecordDialogOpen, setCreateRecordDialogOpen] = useState(false);
  const [clearRecordsDialogOpen, setClearRecordsDialogOpen] = useState(false);
  const [createViewOpen, setCreateViewOpen] = useState(false);
  // #1368: the Views page's own Create check (#708).
  const createViewGate = useCreateGate(
    "curated_view",
    "Ask for access to create views"
  );
  // #1389: pin the entity, then open the pin.
  const pinGate = useCreateGate("pin", "Needs pin create");
  const pinMutation = sdk.portalResults.pinSource();
  const handlePin = () => {
    pinMutation.mutate(
      { connectorEntityId: entityId },
      {
        invalidate: [queryKeys.portalResults.root],
        toast: { error: "Couldn't pin this entity." },
        onSuccess: ({ portalResult }) =>
          navigate({
            to: "/portal-results/$portalResultId",
            params: { portalResultId: portalResult.id },
          }),
      }
    );
  };

  const entityResult = sdk.connectorEntities.get(entityId);
  // #1076: the palette's Recent.
  useRecordRecentVisit("entity", entityResult.data?.connectorEntity);
  const connectorInstanceId =
    entityResult.data?.connectorEntity?.connectorInstanceId ?? "";
  const instanceResult = sdk.connectorInstances.get(connectorInstanceId, {
    enabled: !!connectorInstanceId,
  });

  const countResult = sdk.entityRecords.count(entityId);
  const clearRecordsMutation = sdk.entityRecords.clear(entityId);
  // SSE-driven, not polled (ConnectorInstance.view precedent): fetched once,
  // then invalidated when each running job's terminal event lands.
  const runningJobsQuery = sdk.connectorEntities.runningJobs(entityId);
  const runningJobs = useMemo(
    () => runningJobsQuery.data?.runningJobs ?? [],
    [runningJobsQuery.data?.runningJobs]
  );
  const revalidateMutation = sdk.entityRecords.revalidate(entityId);
  const bulk = useStartBulkAction();
  const { start: startBulkAction } = bulk;
  const handleBulkRecordAction = useCallback(
    (req: BulkRecordActionRequest) =>
      startBulkAction(
        {
          actionId: req.actionId,
          target: { kind: "entity_record", connectorEntityId: entityId },
          selection: req.selection,
          input: req.input,
        },
        {
          // The lock alert shows as the job starts.
          lockKeys: [queryKeys.connectorEntities.runningJobs(entityId)],
          refreshKeys: [
            queryKeys.entityRecords.root,
            queryKeys.connectorEntities.root,
          ],
        }
      ),
    [startBulkAction, entityId]
  );
  const createRecordMutation = sdk.entityRecords.create(entityId);
  const updateMutation = sdk.connectorEntities.update(entityId);
  const deleteMutation = sdk.connectorEntities.delete(entityId);
  const impactQuery = sdk.connectorEntities.impact(entityId, {
    enabled: deleteDialogOpen,
  });
  const fieldMappingsResult =
    sdk.fieldMappings.list<FieldMappingListResponsePayload>({
      connectorEntityId: entityId,
      limit: 100,
      offset: 0,
      sortBy: "created",
      sortOrder: "asc",
    });

  // Subscribe to each running job's SSE stream; on the terminal event,
  // refresh the lock state + data and toast the clear's outcome (#453).
  // Mirrors ConnectorInstance.view's lock-SSE effect.
  const connectSseForLock = sse.create();
  const lockSubscriptionsRef = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const subs = lockSubscriptionsRef.current;
    const runningIds = new Set(runningJobs.map((j) => j.id));
    for (const [jobId, ac] of subs.entries()) {
      if (!runningIds.has(jobId)) {
        ac.abort();
        subs.delete(jobId);
      }
    }
    for (const job of runningJobs) {
      if (subs.has(job.id)) continue;
      const ac = new AbortController();
      subs.set(job.id, ac);
      awaitJobCompletion(connectSseForLock, job.id, { signal: ac.signal })
        .then(({ result }) => {
          // Completion toast only for the clear this view enqueues — other
          // job types have their own surfaces (#453 double-toast decision).
          if (job.type === "entity_record_clear") {
            const deleted =
              typeof result?.deleted === "number"
                ? result.deleted.toLocaleString()
                : "all";
            toast.success(`Deleted ${deleted} records`);
          }
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (job.type === "entity_record_clear") {
            toast.error(serverErrorMessage(err, "Deleting records failed"));
          }
        })
        .finally(() => {
          if (subs.get(job.id) === ac) subs.delete(job.id);
          queryClient.invalidateQueries({
            queryKey: queryKeys.connectorEntities.runningJobs(entityId),
          });
          queryClient.invalidateQueries({
            queryKey: queryKeys.entityRecords.root,
          });
          queryClient.invalidateQueries({
            queryKey: queryKeys.connectorEntities.root,
          });
        });
    }
  }, [runningJobs, entityId, connectSseForLock, queryClient, toast]);
  useEffect(() => {
    const subs = lockSubscriptionsRef.current;
    return () => {
      for (const ac of subs.values()) ac.abort();
      subs.clear();
    };
  }, [entityId]);

  const handleClearRecords = useCallback(() => {
    clearRecordsMutation.mutate(undefined, {
      toast: {
        // A success, so it hides itself (#1021): the lock alert carries the
        // running clear, and "Deleted N records" reports its end.
        success: "Deleting records… this can take a few minutes.",
      },
      // The lock alert + disabled action appear immediately rather than
      // waiting for the first SSE event to land.
      invalidate: [queryKeys.connectorEntities.runningJobs(entityId)],
      onSuccess: ({ job }) => {
        setClearRecordsDialogOpen(false);
        clearRecordsMutation.reset();
        // Await THIS job directly rather than relying on the running-jobs
        // effect: a small clear finishes in milliseconds — before the
        // refetch above can even see it — so the effect never subscribes
        // and completion would go unnoticed (#453 smoke finding: the count
        // only updated on a manual reload). The SSE channel replays a
        // snapshot on connect, so this resolves even for an already-
        // terminal job. If the effect *does* also catch it, the toast
        // provider's visible-duplicate dedupe drops the second toast and
        // the invalidations are idempotent.
        awaitJobCompletion(connectSseForLock, job.id)
          .then(({ result }) => {
            const deleted =
              typeof result?.deleted === "number"
                ? result.deleted.toLocaleString()
                : "all";
            toast.success(`Deleted ${deleted} records`);
          })
          .catch((err: unknown) => {
            toast.error(serverErrorMessage(err, "Deleting records failed"));
          })
          .finally(() => {
            queryClient.invalidateQueries({
              queryKey: queryKeys.connectorEntities.runningJobs(entityId),
            });
            queryClient.invalidateQueries({
              queryKey: queryKeys.entityRecords.root,
            });
            queryClient.invalidateQueries({
              queryKey: queryKeys.connectorEntities.root,
            });
          });
      },
    });
  }, [clearRecordsMutation, queryClient, entityId, toast, connectSseForLock]);

  const handleUpdate = useCallback(
    (body: ConnectorEntityPatchRequestBody) => {
      updateMutation.mutate(body, {
        invalidate: [
          queryKeys.connectorEntities.root,
          queryKeys.connectorEntities.get(entityId),
        ],
        onSuccess: () => setEditDialogOpen(false),
      });
    },
    [updateMutation, entityId]
  );

  const handleDelete = useCallback(() => {
    deleteMutation.mutate(undefined, {
      invalidate: connectorEntityDeleteKeys(),
      onSuccess: () => {
        setDeleteDialogOpen(false);
        navigate({ to: "/entities" });
      },
    });
  }, [deleteMutation, navigate]);

  const handleRevalidate = useCallback(() => {
    revalidateMutation.mutate(undefined, {
      invalidate: [queryKeys.entityRecords.root, queryKeys.jobs.root],
    });
  }, [revalidateMutation]);

  const handleCreateRecord = useCallback(
    (body: EntityRecordCreateRequestBody) => {
      createRecordMutation.mutate(body, {
        invalidate: [queryKeys.entityRecords.root],
        onSuccess: () => {
          setCreateRecordDialogOpen(false);
          createRecordMutation.reset();
        },
      });
    },
    [createRecordMutation]
  );

  return (
    <DataResult pageTitle="Entity" results={{ entity: entityResult }}>
      {({
        entity: entityPayload,
      }: {
        entity: ConnectorEntityGetResponsePayload;
      }) => {
        const entity = entityPayload.connectorEntity;
        const countData = countResult.data as
          | EntityRecordCountResponsePayload
          | undefined;

        const bidirectionalFieldMappings = (
          fieldMappingsResult.data?.fieldMappings ?? []
        )
          .filter(
            (fm) => fm.refEntityKey !== null && fm.refNormalizedKey !== null
          )
          .map((fm) => ({ id: fm.id, sourceField: fm.sourceField }));

        const instance = instanceResult.data?.connectorInstance;

        const isWriteEnabled = instance?.enabledCapabilityFlags?.write === true;
        const isTypeActive = isConnectorTypeActive(instance);

        return (
          <>
            <EntityDetailViewUI
              zone={zone}
              entity={entity}
              connectorInstanceName={instance?.name}
              recordCount={countData?.total}
              bidirectionalFieldMappings={
                bidirectionalFieldMappings.length > 0
                  ? bidirectionalFieldMappings
                  : undefined
              }
              // Tagging needs write on the entity only: no capability flag
              // or job lock pauses it (#1070).
              tagsItem={entityTags.metadataItem({
                canWrite: entity.capabilities.write,
                name: entity.label,
              })}
              isWriteEnabled={isWriteEnabled}
              isTypeActive={isTypeActive}
              onDelete={handleDelete}
              isDeleting={deleteMutation.isPending}
              deleteServerError={toServerError(deleteMutation.error)}
              deleteImpact={impactQuery.data ?? null}
              isLoadingDeleteImpact={impactQuery.isLoading && deleteDialogOpen}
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
              createRecordDialogOpen={createRecordDialogOpen}
              onOpenCreateRecordDialog={() => {
                createRecordMutation.reset();
                setCreateRecordDialogOpen(true);
              }}
              onCloseCreateRecordDialog={() => setCreateRecordDialogOpen(false)}
              onCreateRecord={handleCreateRecord}
              isCreatingRecord={createRecordMutation.isPending}
              createRecordServerError={toServerError(
                createRecordMutation.error
              )}
              onRevalidate={handleRevalidate}
              isRevalidating={revalidateMutation.isPending}
              runningJobs={runningJobs}
              clearRecordsDialogOpen={clearRecordsDialogOpen}
              onOpenClearRecordsDialog={() => setClearRecordsDialogOpen(true)}
              onCloseClearRecordsDialog={() => setClearRecordsDialogOpen(false)}
              onClearRecords={handleClearRecords}
              isClearingRecords={clearRecordsMutation.isPending}
              clearRecordsServerError={toServerError(
                clearRecordsMutation.error
              )}
              onBulkRecordAction={handleBulkRecordAction}
              isBulkStarting={bulk.isPending}
              bulkServerError={toServerError(bulk.error)}
              onBulkDialogChange={() => bulk.reset()}
              createViewGate={createViewGate}
              onOpenCreateView={() => setCreateViewOpen(true)}
              pinGate={pinGate}
              onPin={handlePin}
              isPinning={pinMutation.isPending}
            />
            <TagsDialogUI {...entityTags.dialogProps(entity.label)} />
            <CuratedViewEditorDialog
              open={createViewOpen}
              mode="create"
              connectorEntityId={entity.id}
              onClose={() => setCreateViewOpen(false)}
              // The dialog's save refreshes the views itself (#985).
              onSaved={(created) => {
                setCreateViewOpen(false);
                if (created) {
                  navigate({
                    to: "/views/$viewId",
                    params: { viewId: created.id },
                  });
                }
              }}
            />
          </>
        );
      }}
    </DataResult>
  );
};
