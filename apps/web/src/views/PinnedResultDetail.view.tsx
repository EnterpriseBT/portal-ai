import React, { useCallback, useRef, useState } from "react";

import type { PortalResult } from "@portalai/core/models";
import {
  DateTimeText,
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
import { type DisplayZone } from "@portalai/core/utils";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import ManageAccountsOutlinedIcon from "@mui/icons-material/ManageAccountsOutlined";
import ShareIcon from "@mui/icons-material/IosShare";
import PushPinIcon from "@mui/icons-material/PushPin";
import Link from "@mui/material/Link";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";

import DataResult from "../components/DataResult.component";
import { PinAccessChipUI } from "../components/PinAccessChip.component";
import { PinAccessDialog } from "../components/PinAccessDialog.component";
import { ViewerSourcePicker } from "../components/ViewerSourcePicker.component";
import {
  pinAccessLabel,
  withDataRefusal,
  type PinAccessLabel,
} from "../utils/pin-access-label.util";
import { RouterLink } from "../components/RouterLink.component";
import { decideActionGate } from "../utils/action-gate.util";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { useRecordRecentVisit } from "../utils/use-recent-visits.util";
import { DeletePinnedResultDialog } from "../components/DeletePinnedResultDialog.component";
import { RenamePinnedResultDialog } from "../components/RenamePinnedResultDialog.component";
import { ShareDialog } from "../components/ShareDialog.component";
import { sdk, queryKeys } from "../api/sdk";
import { toServerError } from "../utils/api.util";
import { pinDataRefusal, type PinDataRefusal } from "../utils/pin-data.util";
import {
  pinSourceLine,
  withSourceRefusal,
  pinSourceText,
  type PinSourceLine,
} from "../utils/pin-source.util";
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
  /** The viewer's zone, for the full time on hover or focus (#1407). */
  zone: DisplayZone;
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
  /** #1127: the viewer can open the pin's source portal (a shared pin's
   *  portal is its creator's), so "Open Portal" leads somewhere. */
  canOpenPortal?: boolean;
  onNavigate: (href: string) => void;
  /** #640/#1248: whose access the pin's data runs with, as a chip; null on
   *  the caller's own pins. */
  access?: PinAccessLabel | null;
  /** #1248: the caller may change whose access the pin runs with
   *  (`publish`, or `write` for each viewer): shows the Data access action. */
  canChangeAccess?: boolean;
  /** Opens the Data access dialog (owned by the container). */
  onDataAccessClick?: () => void;
  /** #1248: on a pin that runs as each viewer, the caller's sources. */
  viewerSources?: React.ReactNode;
  /** #640: the pin's data is refused for a reason its state explains. */
  dataRefusal?: PinDataRefusal | null;
  /** The server's wording for the refusal, which knows whether the viewer is
   *  the definer. Falls back to the built-in notice. */
  dataRefusalMessage?: string | null;
  /** #1115: the pin's Tags row, appended last to its metadata list. */
  tagsItem?: MetadataItem;
  /** #1072: the control beside the pin's name (its favorite star). */
  titleAction?: React.ReactNode;
  /** #1389: a pin of a view or an entity: its source. Null for a pin of a
   *  portal result. */
  source?: PinSourceLine | null;
}

export const PinnedResultDetailUI: React.FC<PinnedResultDetailUIProps> = ({
  result,
  zone,
  canShare = false,
  canWrite = false,
  canDelete = false,
  onShareClick,
  onRenameClick,
  onDeleteClick,
  onUnpin,
  removing = false,
  canOpenPortal = false,
  onNavigate,
  access = null,
  canChangeAccess = false,
  onDataAccessClick,
  viewerSources,
  dataRefusal = null,
  dataRefusalMessage = null,
  tagsItem,
  titleAction,
  source = null,
}) => {
  // Naming the definer beside an unavailable pin would say whose access
  // ended. A deleted group's chip names no one, and says why there's no data.
  const showAccess =
    access != null &&
    dataRefusal !== "access-lost" &&
    dataRefusal !== "unavailable";
  const dataAccessGate = decideActionGate({
    allowed: canChangeAccess && !!onDataAccessClick,
  });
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
  // Retry unmounts itself, and whether the content then draws isn't known
  // until its data arrives. So focus moves first to the section around both
  // outcomes, which never unmounts: it's never lost to the page's start
  // (WCAG 2.4.3), and the next Tab reaches Retry or the content.
  const sectionRef = useRef<HTMLDivElement>(null);
  const handleRetry = () => {
    sectionRef.current?.focus();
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
          linkComponent={RouterLink}
          secondaryActions={[
            // #621/#690: each action gated on the pin's server-computed
            // capabilities (owner/admin/creator, or a grant).
            {
              label: "Rename",
              icon: <EditIcon />,
              onClick: onRenameClick,
              gate: decideActionGate({ allowed: canWrite }),
            },
            // #1248: whose access the pin runs with; only for a caller who
            // may change it.
            {
              label: "Data access",
              icon: <ManageAccountsOutlinedIcon />,
              onClick: () => onDataAccessClick?.(),
              gate: dataAccessGate,
            },
            {
              label: "Share",
              icon: <ShareIcon />,
              onClick: () => onShareClick?.(),
              gate: decideActionGate({ allowed: canShare && !!onShareClick }),
            },
            // #1127: only when the viewer can open it; a shared pin's portal
            // is its creator's, and a dead link is a bug (#684).
            // #1139: "Open Portal" with the portal icon, like every other
            // way to continue a portal, and a link (it changes the route),
            // to the message the pin came from.
            ...(result.portalId && canOpenPortal
              ? [
                  {
                    label: "Open Portal",
                    icon: <Icon name={IconName.Portal} />,
                    href: `/portals/${result.portalId}${
                      result.messageId ? `#${result.messageId}` : ""
                    }`,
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
                value: (
                  <DateTimeText
                    value={result.created}
                    zone={zone}
                    variant="relative"
                  />
                ),
              },
              // Portal/station delete detaches pins (tombstone copy) — say
              // so instead of silently dropping the source link (#312).
              ...(source
                ? [
                    {
                      label: "Source",
                      value: source.href ? (
                        <Link
                          component={RouterLink}
                          href={source.href}
                          data-testid="pin-source-link"
                        >
                          {source.name}
                        </Link>
                      ) : (
                        pinSourceText(source)
                      ),
                    },
                  ]
                : result.portalId == null
                  ? [{ label: "Source", value: "Portal deleted" }]
                  : []),
              // #640/#1248: whose access the pin's data runs with.
              ...(showAccess && access
                ? [
                    {
                      label: "Data access",
                      value: (
                        <PinAccessChipUI
                          kind={access.kind}
                          name={access.name}
                          warning={access.warning}
                          data-testid="pin-access-label"
                        />
                      ),
                    },
                  ]
                : []),
              ...(tagsItem ? [tagsItem] : []),
            ]}
          />
        </PageHeader>

        {viewerSources}

        <PageSection variant="outlined" data-testid="result-content">
          {/* Focusable only by script, as Retry's landing place. */}
          <Box
            ref={sectionRef}
            tabIndex={-1}
            role="region"
            aria-label={`${result.name} content`}
          >
            {contentFailed ? (
              // The dashboard tile's words for the same failure (#1081).
              <Stack spacing={1} alignItems="flex-start">
                <StatusMessage
                  variant="error"
                  message="Couldn't load this result."
                />
                <Button variant="text" onClick={handleRetry}>
                  Retry
                </Button>
              </Stack>
            ) : (
              <TileErrorBoundary
                key={result.id}
                resetKey={0}
                onError={() => setFailedContent(result.content)}
              >
                <PinnedResultContentUI
                  result={result}
                  dataRefusal={dataRefusal}
                  dataRefusalMessage={dataRefusalMessage}
                  refusalAction={
                    dataRefusal === "group-deleted" &&
                    dataAccessGate.kind === "allow" ? (
                      <Button
                        color="inherit"
                        size="small"
                        onClick={() => onDataAccessClick?.()}
                      >
                        Choose access
                      </Button>
                    ) : undefined
                  }
                />
              </TileErrorBoundary>
            )}
          </Box>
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
  const zone = useViewerTimeZone();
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
  const [accessOpen, setAccessOpen] = useState(false);
  // #640: the same query the pin's widget reads (one request between them);
  // here only its refusal matters, which replaces the block.
  const pinData = sdk.portalResults.data(portalResultId, {
    enabled: portalResult != null && portalResult.type !== "text",
  });
  const dataRefusal = pinDataRefusal(pinData.error);
  // The pin as its data last answered: a group deleted since the pin's own
  // read shows as deleted here too.
  const pinRow = payload
    ? withDataRefusal(payload.portalResult, dataRefusal)
    : undefined;
  const access = pinRow ? pinAccessLabel(pinRow, { includeOwn: true }) : null;
  const canChangeAccess =
    portalResult?.type !== "text" &&
    ((capabilities?.publish ?? false) || (capabilities?.write ?? false));

  return (
    <DataResult pageTitle="Pinned result" results={{ result: resultQuery }}>
      {() => {
        if (!portalResult) return null;
        return (
          <>
            <PinnedResultDetailUI
              zone={zone}
              result={portalResult}
              canShare={capabilities?.share ?? false}
              canWrite={capabilities?.write ?? false}
              canDelete={capabilities?.delete ?? false}
              onShareClick={() => setShareOpen(true)}
              onRenameClick={openRename}
              onDeleteClick={openDelete}
              onUnpin={handleUnpin}
              removing={removeMutation.isPending}
              canOpenPortal={payload?.portalResult.portalReadable ?? false}
              source={
                payload
                  ? pinSourceLine(
                      withSourceRefusal(payload.portalResult, dataRefusal)
                    )
                  : null
              }
              onNavigate={handleNavigate}
              access={access}
              canChangeAccess={canChangeAccess}
              onDataAccessClick={() => setAccessOpen(true)}
              viewerSources={
                payload?.portalResult.mode === "viewer" &&
                portalResult.type !== "text" ? (
                  <ViewerSourcePicker pinId={portalResultId} />
                ) : undefined
              }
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
            {/* Mounted while open, like Rename: a reopened dialog starts
                fresh, and a closed one makes no requests. */}
            {pinRow && accessOpen && (
              <PinAccessDialog
                open={accessOpen}
                onClose={() => setAccessOpen(false)}
                result={pinRow}
              />
            )}
            <ShareDialog
              open={shareOpen}
              onClose={() => setShareOpen(false)}
              resourceType="pin"
              resourceId={portalResultId}
              resourceLabel={portalResult.name}
              pinAccessName={
                portalResult.type === "text" || pinRow?.definer?.deleted
                  ? undefined
                  : payload?.portalResult.viewerIsDefiner
                    ? "you"
                    : (payload?.portalResult.definer?.displayName ?? "you")
              }
            />
          </>
        );
      }}
    </DataResult>
  );
};
