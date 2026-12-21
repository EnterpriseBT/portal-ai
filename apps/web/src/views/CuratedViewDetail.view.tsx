import React, { useState } from "react";

import type {
  CuratedViewGetResponsePayload,
  CuratedViewRecordsResponsePayload,
  ResolvedColumn,
} from "@portalai/core/contracts";
import { isSessionGenerated } from "@portalai/core/models";
import type { DisplayZone } from "@portalai/core/utils";
import {
  Box,
  GatedButton,
  HiddenPageHeading,
  Icon,
  IconName,
  MetadataList,
  EmptyState,
  PageHeader,
  PageSection,
  Stack,
  StatusMessage,
} from "@portalai/core/ui";
import type { ActionGate, MetadataItem } from "@portalai/core/ui";
import CircularProgress from "@mui/material/CircularProgress";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/Delete";
import PushPinIcon from "@mui/icons-material/PushPin";
import { useNavigate, useParams } from "@tanstack/react-router";

import { SessionGeneratedChipUI } from "../components/SessionGeneratedChip.component";
import { EntityRecordDataTableUI } from "../components/EntityRecordDataTable.component";
import { PaginationToolbar } from "../components/PaginationToolbar.component";
import {
  useCuratedViewTablePagination,
  type CuratedViewTableRecovery,
} from "../utils/curated-view-table.util";
import { CuratedViewEditorDialog } from "../components/CuratedViewEditorDialog.component";
import { DeleteCuratedViewDialog } from "../components/DeleteCuratedViewDialog.component";
import { sdk } from "../api/sdk";
import { queryKeys } from "../api/keys";
import { useQueryClient } from "@tanstack/react-query";
import { decideActionGate } from "../utils/action-gate.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { useToast } from "../utils/toast.context";
import { toServerError } from "../utils/api.util";
import { freshData } from "../utils/query-result.util";
import { TagsDialogUI } from "../components/TagsDialog.component";
import { FavoriteToggle } from "../components/FavoriteToggle.component";
import { curatedViewDeleteKeys } from "../utils/delete-invalidation.util";
import { useObjectTags } from "../utils/use-object-tags.util";
import { useRecordRecentVisit } from "../utils/use-recent-visits.util";
import { useCreateGate } from "../utils/use-create-gate.util";

type CuratedView = CuratedViewGetResponsePayload["curatedView"];
type RecordRow = CuratedViewRecordsResponsePayload["records"][number];

// ── Pure UI ──────────────────────────────────────────────────────────

export interface CuratedViewDetailUIProps {
  view: CuratedView;
  /** The zone its times show in (#1407). */
  zone: DisplayZone;
  /** #678: the caller's readable projected columns (server-resolved), in the
   *  entity table's ResolvedColumn shape. The whole set the table can show,
   *  sort, reorder or hide. */
  columns: ResolvedColumn[];
  records: RecordRow[];
  recordsLoading: boolean;
  recordsError: boolean;
  /** The rendered pagination toolbar (search / sort / page controls). */
  paginationToolbar: React.ReactNode;
  sortColumn?: string;
  sortDirection?: "asc" | "desc";
  onSort: (column: string) => void;
  onEdit: () => void;
  onDelete: () => void;
  onNavigate: (href: string) => void;
  /** #1389: pin this view (create a pin of it), gated on creating pins. */
  pinGate?: ActionGate;
  onPin?: () => void;
  /** #1389: a pin is being created. */
  pinPending?: boolean;
  /** #1115: the view's Tags row, appended last to its metadata list. */
  tagsItem?: MetadataItem;
  /** #1072: the control beside the view's name (its favorite star). */
  titleAction?: React.ReactNode;
}

export const CuratedViewDetailUI: React.FC<CuratedViewDetailUIProps> = ({
  view,
  zone,
  columns,
  records,
  recordsLoading,
  recordsError,
  paginationToolbar,
  sortColumn,
  sortDirection,
  onSort,
  onEdit,
  onDelete,
  onNavigate,
  pinGate = { kind: "hide" },
  onPin,
  pinPending = false,
  tagsItem,
  titleAction,
}) => {
  // #688: what this caller may do to this view.
  const editGate = decideActionGate({ allowed: view.capabilities.write });
  const deleteGate = decideActionGate({ allowed: view.capabilities.delete });

  let recordsBody: React.ReactNode;
  if (recordsError) {
    // #794: a failed load is an error (an alert), never "No results found".
    recordsBody = (
      <StatusMessage
        variant="error"
        message="Couldn't load this view's rows."
      />
    );
  } else if (!recordsLoading && records.length === 0) {
    recordsBody = (
      <EmptyState
        icon={<Icon name={IconName.Layers} />}
        title="No rows"
        description="This view currently returns no rows for you."
      />
    );
  } else if (columns.length === 0) {
    // The columns arrive with the first records response. Mounting the table
    // before then would reconcile the saved column config against no columns
    // and drop it, so a hidden or reordered column came back on every reload.
    recordsBody = <CircularProgress size={20} />;
  } else {
    // #678: the same table as the entity records page (normalizedKey headers
    // with a label · type caption, type-aware cells, sortable types only, the
    // column picker), minus what a view doesn't have: no validity column and
    // no Cached/Live chip. Column config is remembered per view.
    recordsBody = (
      <EntityRecordDataTableUI
        zone={zone}
        connectorEntityId={view.connectorEntityId}
        columns={columns}
        rows={records as unknown as Record<string, unknown>[]}
        showValidity={false}
        columnConfigKey={`column-config:curated-view:${view.id}`}
        sortColumn={sortColumn}
        sortDirection={sortDirection}
        onSort={onSort}
      />
    );
  }

  return (
    <Box>
      <Stack spacing={4}>
        <PageHeader
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Views", href: "/views" },
            { label: view.label },
          ]}
          onNavigate={onNavigate}
          title={view.label}
          icon={<Icon name={IconName.Layers} />}
          titleAction={titleAction}
          primaryAction={
            // Edit leads, as on every detail page; the rest are in the menu.
            editGate.kind === "hide" ? undefined : (
              <GatedButton
                gate={editGate}
                variant="contained"
                startIcon={<EditIcon />}
                onClick={onEdit}
              >
                Edit
              </GatedButton>
            )
          }
          secondaryActions={[
            // #1389: pin the view.
            ...(onPin
              ? [
                  {
                    label: "Pin",
                    icon: <PushPinIcon />,
                    onClick: onPin,
                    gate:
                      pinPending && pinGate.kind === "allow"
                        ? { kind: "disable" as const, reason: "Pinning…" }
                        : pinGate,
                  },
                ]
              : []),
            {
              label: "Delete",
              icon: <DeleteIcon />,
              onClick: onDelete,
              color: "error" as const,
              gate: deleteGate,
            },
          ]}
        />

        <MetadataList
          direction="vertical"
          layout="responsive"
          items={[
            { label: "Key", value: view.key, variant: "mono" },
            {
              label: "Description",
              value: view.description ?? "",
              hidden: !view.description,
            },
            {
              label: "Row filter",
              // #680: a reader without write gets filter: null; `filtered` is
              // what every reader may know.
              value: view.filtered ? "Filtered" : "All rows",
            },
            {
              label: "Columns",
              // `fieldMappingIds` holds only the columns this caller can read,
              // so a projected view shows their count, never "All columns".
              value: view.projected
                ? `${view.fieldMappingIds.length} selected`
                : "All columns",
            },
            {
              // #645: provenance only; the view is still its creator's.
              label: "Provenance",
              value: <SessionGeneratedChipUI />,
              variant: "chip",
              hidden: !isSessionGenerated(view),
            },
            ...(tagsItem ? [tagsItem] : []),
          ]}
        />

        <PageSection title="Records" icon={<Icon name={IconName.Layers} />}>
          {paginationToolbar}
          <Box sx={{ mt: 2 }}>{recordsBody}</Box>
        </PageSection>
      </Stack>
    </Box>
  );
};

// ── Container ────────────────────────────────────────────────────────

export const CuratedViewDetail: React.FC = () => {
  const { viewId } = useParams({ from: "/views/$viewId" });
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const zone = useViewerTimeZone();
  const [editOpen, setEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const viewResult = sdk.curatedViews.get(viewId);
  // #1389: pin this view, then open the pin.
  const pinMutation = sdk.portalResults.pinSource();
  const pinGate = useCreateGate("pin", "Needs pin create");
  // #1076: the palette's Recent.
  useRecordRecentVisit("curated_view", viewResult.data?.curatedView);
  // #1115: the view's tags, as a metadata row with an Edit dialog.
  const viewTags = useObjectTags({ type: "curated_view", id: viewId });
  // #678: the caller's readable projected columns, captured from the records
  // response. They drive the table, its column picker and the advanced filter
  // builder; paging and filters are remembered per view.
  const [columns, setColumns] = useState<ResolvedColumn[]>([]);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  // The hook resets a filter or sort the server refused; say why it changed.
  const onRecovered = React.useCallback(
    (what: CuratedViewTableRecovery) =>
      toast.info(
        what === "filter"
          ? "Your filter referenced a column you can't use in this view, so it was cleared."
          : "That column can't be sorted any more, so the table's sort was reset."
      ),
    [toast]
  );
  const pagination = useCuratedViewTablePagination(viewId, columns, {
    errorCode,
    onRecovered,
  });
  const recordsResult = sdk.curatedViews.records(
    viewId,
    pagination.queryParams as Parameters<typeof sdk.curatedViews.records>[1]
  );

  React.useEffect(() => {
    if (recordsResult.data?.columns) setColumns(recordsResult.data.columns);
  }, [recordsResult.data?.columns]);
  React.useEffect(() => {
    setErrorCode(toServerError(recordsResult.error)?.code ?? null);
    // #649: a records 404 means the view is gone for this caller (deleted, or
    // access revoked, under the open page), but its own query is still cached
    // and fresh. Refetch it so the page shows "View not found" rather than
    // the view's header over an empty table.
    if (recordsResult.error?.status === 404) {
      void queryClient.invalidateQueries({
        queryKey: queryKeys.curatedViews.get(viewId),
      });
    }
  }, [recordsResult.error, queryClient, viewId]);

  React.useEffect(() => {
    if (recordsResult.data?.total !== undefined) {
      pagination.setTotal(recordsResult.data.total);
    }
  }, [recordsResult.data?.total, pagination]);
  // #649: keyset paging — Next seeks from the response's cursor.
  const { setNextCursor } = pagination;
  React.useEffect(() => {
    setNextCursor(recordsResult.data?.nextCursor ?? null);
  }, [recordsResult.data?.nextCursor, setNextCursor]);

  const {
    mutate: removeView,
    isPending: isDeleting,
    error: deleteError,
  } = sdk.curatedViews.delete(viewId);

  // #713: a failed refetch (the view deleted, or access revoked under the
  // open page) shows "View not found", not the cached view and its Edit.
  const view = freshData(viewResult)?.curatedView;
  // #982: the page keeps its one h1 (#797) until the view's header renders.
  if (!view) {
    return (
      <>
        <HiddenPageHeading>View</HiddenPageHeading>
        {viewResult.isError && (
          <EmptyState
            icon={<Icon name={IconName.Layers} />}
            title="View not found"
            description="This view does not exist or is not available to you."
          />
        )}
      </>
    );
  }

  const handleDelete = () => {
    removeView(undefined, {
      invalidate: curatedViewDeleteKeys(),
      toast: { success: `Deleted "${view.label}"` },
      onSuccess: () => navigate({ to: "/views" }),
    });
  };

  const handlePin = () => {
    pinMutation.mutate(
      { curatedViewId: view.id },
      {
        invalidate: [queryKeys.portalResults.root],
        toast: { error: "Couldn't pin this view." },
        onSuccess: ({ portalResult }) =>
          navigate({
            to: "/portal-results/$portalResultId",
            params: { portalResultId: portalResult.id },
          }),
      }
    );
  };

  const handleSort = (column: string) => {
    if (pagination.sortBy === column) {
      pagination.toggleSortOrder();
    } else {
      pagination.setSortBy(column);
      pagination.setSortOrder("asc");
    }
    // Keyset mode starts the walk over on a sort change.
  };

  return (
    <Stack spacing={4}>
      <CuratedViewDetailUI
        zone={zone}
        view={view}
        columns={recordsResult.data?.columns ?? columns}
        // The keyset last page arrives in reverse (#433); transformPage puts
        // it back in display order.
        records={pagination.transformPage(recordsResult.data?.records ?? [])}
        recordsLoading={recordsResult.isLoading}
        recordsError={recordsResult.isError}
        paginationToolbar={<PaginationToolbar {...pagination.toolbarProps} />}
        sortColumn={pagination.sortBy}
        sortDirection={pagination.sortOrder}
        onSort={handleSort}
        onEdit={() => setEditOpen(true)}
        onDelete={() => setDeleteOpen(true)}
        onNavigate={(href) => navigate({ to: href })}
        pinGate={pinGate}
        onPin={handlePin}
        pinPending={pinMutation.isPending}
        titleAction={
          <FavoriteToggle
            target={{ type: "curated_view", id: view.id }}
            name={view.label}
            isFavorite={view.isFavorite ?? false}
          />
        }
        tagsItem={viewTags.metadataItem({
          canWrite: view.capabilities.write,
          name: view.label,
        })}
      />
      <TagsDialogUI {...viewTags.dialogProps(view.label)} />
      <CuratedViewEditorDialog
        // #688: only the write-gated Edit button opens it. `open` isn't gated on
        // capabilities itself: a save refused with a 403 refetches the view
        // (onPermissionDenied), and the dialog must stay open to show why.
        open={editOpen}
        mode="edit"
        view={view}
        onClose={() => setEditOpen(false)}
        // The dialog's save refreshes the views itself (#985).
        onSaved={() => setEditOpen(false)}
      />
      <DeleteCuratedViewDialog
        open={deleteOpen}
        viewLabel={view.label}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        isPending={isDeleting}
        serverError={toServerError(deleteError as never)}
      />
    </Stack>
  );
};
