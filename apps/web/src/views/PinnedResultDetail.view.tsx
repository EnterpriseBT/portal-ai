import React, { useCallback, useEffect, useRef, useState } from "react";

import type { PortalResult } from "@portalai/core/models";
import {
  Box,
  Button,
  GatedButton,
  Icon,
  IconName,
  MetadataList,
  PageHeader,
  PageSection,
  Stack,
  StatusMessage,
} from "@portalai/core/ui";
import type { MetadataItem } from "@portalai/core/ui";
import { DateFactory } from "@portalai/core/utils";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import ShareIcon from "@mui/icons-material/IosShare";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import PushPinIcon from "@mui/icons-material/PushPin";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import DataResult from "../components/DataResult.component";
import { decideActionGate } from "../utils/action-gate.util";
import { useRecordRecentVisit } from "../utils/use-recent-visits.util";
import { DeletePinnedResultDialog } from "../components/DeletePinnedResultDialog.component";
import { RenamePinnedResultDialog } from "../components/RenamePinnedResultDialog.component";
import { ShareDialog } from "../components/ShareDialog.component";
import { sdk, queryKeys } from "../api/sdk";
import { toServerError } from "../utils/api.util";
import { pinDataRefusal, type PinDataRefusal } from "../utils/pin-data.util";
import { PinnedResultContentUI } from "../components/PinnedResultContent.component";
import { TileErrorBoundary } from "../components/TileErrorBoundary.component";
import { useToast } from "../utils/toast.context";
import type { PortalResultPayload } from "../api/portal-results.api";
import { TagsDialogUI } from "../components/TagsDialog.component";
import { FavoriteToggle } from "../components/FavoriteToggle.component";
import { pinDeleteKeys } from "../utils/delete-invalidation.util";
import { useObjectTags } from "../utils/use-object-tags.util";

// ── Helpers ─────────────────────────────────────────────────────────

/** Type-chip labels — one entry per durable kind (#312). */
const TYPE_LABELS: Record<string, string> = {
  text: "Text",
  "data-table": "Table",
  d3: "Chart",
  geo: "Map",
};

// ── Pure UI ─────────────────────────────────────────────────────────

export interface PinnedResultDetailUIProps {
  result: PortalResult;
  /** #621: per-object capabilities — gate Share / Rename / Delete+Unpin so a
   *  read-only grantee isn't shown an action that 403s. */
  canShare?: boolean;
  canWrite?: boolean;
  canDelete?: boolean;
  onShareClick?: () => void;
  /** Opens the rename dialog (owned by the container, #789). */
  onRenameClick: () => void;
  /** Opens the delete confirmation (owned by the container, #789). */
  onDeleteClick: () => void;
  onUnpin: () => void;
  /** The shared remove request (Unpin or Delete) is in flight: both actions
   *  are disabled until it settles (#789). */
  removing?: boolean;
  onOpenPortal: (portalId: string, messageId: string | null) => void;
  /** #1127: the viewer can open the pin's source portal (a shared pin's
   *  portal is its creator's), so "Open Source Portal" leads somewhere. */
  canOpenPortal?: boolean;
  onNavigate: (href: string) => void;
  /** #640: whose access the pin's data shows, named only when the viewer
   *  isn't them. */
  definerName?: string | null;
  /** #640: the pin's data is refused for a reason its state explains. */
  dataRefusal?: PinDataRefusal | null;
  /** The server's wording for the refusal, which knows whether the viewer is
   *  the definer. Falls back to the built-in notice. */
  dataRefusalMessage?: string | null;
  /** #1115: the pin's Tags row, appended last to its metadata list. */
  tagsItem?: MetadataItem;
  /** #1072: the control beside the pin's name (its favorite star). */
  titleAction?: React.ReactNode;
}

export const PinnedResultDetailUI: React.FC<PinnedResultDetailUIProps> = ({
  result,
  canShare = false,
  canWrite = false,
  canDelete = false,
  onShareClick,
  onRenameClick,
  onDeleteClick,
  onUnpin,
  removing = false,
  onOpenPortal,
  canOpenPortal = false,
  onNavigate,
  definerName = null,
  dataRefusal = null,
  dataRefusalMessage = null,
  tagsItem,
  titleAction,
}) => {
  // Naming the definer beside an unavailable pin would say whose access ended.
  const showDefiner =
    definerName != null &&
    dataRefusal !== "access-lost" &&
    dataRefusal !== "unavailable";
  const removeGate = decideActionGate({
    allowed: canDelete,
    blocked: removing ? "Removing this pin…" : undefined,
  });
  // #1144: a pin whose content can't render fails here, not the whole page.
  // The failure belongs to the content that threw: another pin, or this one
  // refetched with new content, gets a fresh attempt. A data refusal outranks
  // it, since the refusal replaces the content and says why. While failed,
  // the boundary is unmounted, so Retry (clearing the failure) remounts the
  // content; the server answered fine, so there's nothing to refetch.
  const [failedContent, setFailedContent] = useState<unknown>(null);
  const contentFailed =
    failedContent !== null && failedContent === result.content && !dataRefusal;
  // Retry unmounts itself: send focus to the content that drew, or to the
  // next Retry if it failed again, never to the page's start (WCAG 2.4.3).
  const retried = useRef(false);
  const retryRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!retried.current) return;
    if (contentFailed) {
      retried.current = false;
      retryRef.current?.focus();
      return;
    }
    // The boundary reports a new failure after this commit, so wait a tick:
    // if the content throws again, this is cancelled and the branch above
    // focuses the new Retry instead.
    const timer = setTimeout(() => {
      retried.current = false;
      contentRef.current?.focus();
    }, 0);
    return () => clearTimeout(timer);
  }, [contentFailed, failedContent]);
  const handleRetry = () => {
    retried.current = true;
    setFailedContent(null);
  };

  return (
    <Box>
      <Stack spacing={4}>
        <PageHeader
          breadcrumbs={[
            { label: "Dashboard", href: "/" },
            { label: "Pinned Results", href: "/portal-results" },
            { label: result.name },
          ]}
          onNavigate={onNavigate}
          title={result.name}
          icon={<Icon name={IconName.PushPin} />}
          titleAction={titleAction}
          primaryAction={
            // #621/#690: Unpin removes the pin (a delete), so a read-only
            // grantee can view but not remove someone else's pin.
            <GatedButton
              variant="contained"
              size="small"
              startIcon={<PushPinIcon />}
              onClick={onUnpin}
              data-testid="unpin-btn"
              gate={removeGate}
            >
              Unpin
            </GatedButton>
          }
          secondaryActions={[
            // #621/#690: each action gated on the pin's server-computed
            // capabilities (owner/admin/creator, or a grant).
            {
              label: "Rename",
              icon: <EditIcon />,
              onClick: onRenameClick,
              gate: decideActionGate({ allowed: canWrite }),
            },
            {
              label: "Share",
              icon: <ShareIcon />,
              onClick: () => onShareClick?.(),
              gate: decideActionGate({ allowed: canShare && !!onShareClick }),
            },
            // #1127: only when the viewer can open it; a shared pin's portal
            // is its creator's, and a dead link is a bug (#684).
            ...(result.portalId && canOpenPortal
              ? [
                  {
                    label: "Open Source Portal",
                    icon: <OpenInNewIcon />,
                    onClick: () =>
                      onOpenPortal(result.portalId!, result.messageId),
                  },
                ]
              : []),
            {
              label: "Delete",
              icon: <DeleteIcon />,
              onClick: onDeleteClick,
              color: "error" as const,
              gate: removeGate,
            },
          ]}
        >
          <MetadataList
            direction="vertical"
            layout="responsive"
            items={[
              {
                label: "Type",
                value: TYPE_LABELS[result.type] ?? result.type,
                variant: "chip",
              },
              {
                label: "Created",
                value: DateFactory.relativeTime(result.created),
              },
              // Portal/station delete detaches pins (tombstone copy) — say
              // so instead of silently dropping the source link (#312).
              ...(result.portalId == null
                ? [{ label: "Source", value: "Portal deleted" }]
                : []),
              // #640: a shared pin shows its definer's data, not the viewer's.
              ...(showDefiner
                ? [{ label: "Data", value: `As ${definerName} sees it` }]
                : []),
              ...(tagsItem ? [tagsItem] : []),
            ]}
          />
        </PageHeader>

        <PageSection variant="outlined" data-testid="result-content">
          {contentFailed ? (
            // The dashboard tile's words for the same failure (#1081).
            <Stack spacing={1} alignItems="flex-start">
              <StatusMessage
                variant="error"
                message="Couldn't load this result."
              />
              <Button ref={retryRef} variant="text" onClick={handleRetry}>
                Retry
              </Button>
            </Stack>
          ) : (
            // Focusable only by script, as Retry's landing place.
            <Box ref={contentRef} tabIndex={-1}>
              <TileErrorBoundary
                key={result.id}
                resetKey={0}
                onError={() => setFailedContent(result.content)}
              >
                <PinnedResultContentUI
                  result={result}
                  dataRefusal={dataRefusal}
                  dataRefusalMessage={dataRefusalMessage}
                />
              </TileErrorBoundary>
            </Box>
          )}
        </PageSection>
      </Stack>
    </Box>
  );
};

// ── Container ───────────────────────────────────────────────────────

export interface PinnedResultDetailViewProps {
  portalResultId: string;
}

export const PinnedResultDetailView: React.FC<PinnedResultDetailViewProps> = ({
  portalResultId,
}) => {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();

  const renameMutation = sdk.portalResults.rename(portalResultId);
  // #1115: the pin's tags, as a metadata row with an Edit dialog.
  const pinTags = useObjectTags({ type: "pin", id: portalResultId });
  const removeMutation = sdk.portalResults.remove();

  // #789: each dialog stays open until its request succeeds; a failure shows
  // in its FormAlert. A reopened dialog starts without the last attempt's
  // error.
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const openRename = () => {
    renameMutation.reset();
    setRenameOpen(true);
  };

  const openDelete = () => {
    removeMutation.reset();
    setDeleteOpen(true);
  };

  const handleRename = useCallback(
    (name: string) => {
      renameMutation.mutate(
        { name },
        {
          invalidate: [queryKeys.portalResults.root],
          onSuccess: () => setRenameOpen(false),
        }
      );
    },
    [renameMutation]
  );

  const handleDeleteConfirm = useCallback(async () => {
    try {
      await removeMutation.mutateAsync({ id: portalResultId });
    } catch {
      // The dialog is still open: its FormAlert shows the failure.
      return;
    }
    setDeleteOpen(false);
    for (const queryKey of pinDeleteKeys()) {
      queryClient.invalidateQueries({ queryKey });
    }
    navigate({ to: "/portal-results" });
  }, [removeMutation, portalResultId, queryClient, navigate]);

  /**
   * Unpin removes the pin without a confirmation. It shares the remove
   * mutation with Delete (#286); with no dialog to hold a FormAlert, its
   * failure raises a toast.
   */
  const handleUnpin = useCallback(
    // Named so the Retry action can re-invoke it — referring to
    // `handleRemove` here would be a use-before-declaration.
    async function attempt(): Promise<void> {
      try {
        await removeMutation.mutateAsync({ id: portalResultId });
        for (const queryKey of pinDeleteKeys()) {
          queryClient.invalidateQueries({ queryKey });
        }
        navigate({ to: "/portal-results" });
      } catch {
        // Nothing to attach a FormAlert to once the confirm dialog closes, so
        // the failure raises a toast (CLAUDE.md → Toast Pattern). Staying on
        // the view is deliberate: the result still exists.
        toast.error("Could not remove this pinned result. Please try again.", {
          action: { label: "Retry", onClick: () => void attempt() },
        });
      }
    },
    [removeMutation, portalResultId, queryClient, navigate, toast]
  );

  const handleOpenPortal = useCallback(
    (portalId: string, messageId: string | null) => {
      navigate({
        to: `/portals/${portalId}`,
        ...(messageId ? { hash: messageId } : {}),
      });
    },
    [navigate]
  );

  const handleNavigate = useCallback(
    (href: string) => {
      navigate({ to: href });
    },
    [navigate]
  );

  // ── Live data (#312, simplified in #349) ──
  // There is no page-level refresh any more. It existed because `data-table`
  // was the one pinnable type with no widget-level refresh; #349 gave tables
  // their own chrome, so every refreshable pin type (data-table / d3 / geo)
  // now owns its cue, button, and degraded state via the pin `blockRef`
  // threaded down below. Keeping a page-level control duplicated the chrome
  // AND double-fired the mount auto-refresh against the per-org rate cap.
  const resultQuery = sdk.portalResults.get(portalResultId);
  const payload = resultQuery.data as PortalResultPayload | undefined;
  const portalResult = payload?.portalResult as PortalResult | undefined;
  // #1076: the palette's Recent.
  useRecordRecentVisit("pin", portalResult);
  // #688: the caller's capabilities on this pin (missing → fail closed).
  const capabilities = payload?.portalResult.capabilities;
  const [shareOpen, setShareOpen] = useState(false);
  // #640: the same query the pin's widget reads (one request between them);
  // here only its refusal matters, which replaces the block.
  const pinData = sdk.portalResults.data(portalResultId, {
    enabled: portalResult != null && portalResult.type !== "text",
  });
  const dataRefusal = pinDataRefusal(pinData.error);
  const definerName = payload?.portalResult.viewerIsDefiner
    ? null
    : (payload?.portalResult.definer?.displayName ?? null);

  return (
    <DataResult pageTitle="Pinned result" results={{ result: resultQuery }}>
      {() => {
        if (!portalResult) return null;
        return (
          <>
            <PinnedResultDetailUI
              result={portalResult}
              canShare={capabilities?.share ?? false}
              canWrite={capabilities?.write ?? false}
              canDelete={capabilities?.delete ?? false}
              onShareClick={() => setShareOpen(true)}
              onRenameClick={openRename}
              onDeleteClick={openDelete}
              onUnpin={handleUnpin}
              removing={removeMutation.isPending}
              onOpenPortal={handleOpenPortal}
              canOpenPortal={payload?.portalResult.portalReadable ?? false}
              onNavigate={handleNavigate}
              definerName={definerName}
              dataRefusal={dataRefusal}
              dataRefusalMessage={pinData.error?.message ?? null}
              titleAction={
                <FavoriteToggle
                  target={{ type: "pin", id: portalResult.id }}
                  name={portalResult.name}
                  isFavorite={payload?.portalResult.isFavorite ?? false}
                />
              }
              tagsItem={pinTags.metadataItem({
                canWrite: capabilities?.write ?? false,
                name: portalResult.name,
              })}
            />
            <TagsDialogUI {...pinTags.dialogProps(portalResult.name)} />
            {renameOpen && (
              <RenamePinnedResultDialog
                key={portalResult.name}
                open={renameOpen}
                onClose={() => setRenameOpen(false)}
                currentName={portalResult.name}
                onSubmit={handleRename}
                isPending={renameMutation.isPending}
                serverError={toServerError(renameMutation.error)}
              />
            )}
            <DeletePinnedResultDialog
              open={deleteOpen}
              onClose={() => setDeleteOpen(false)}
              resultName={portalResult.name}
              onConfirm={() => void handleDeleteConfirm()}
              isPending={removeMutation.isPending}
              serverError={toServerError(removeMutation.error)}
            />
            <ShareDialog
              open={shareOpen}
              onClose={() => setShareOpen(false)}
              resourceType="pin"
              resourceId={portalResultId}
              resourceLabel={portalResult.name}
            />
          </>
        );
      }}
    </DataResult>
  );
};
