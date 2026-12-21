import React, { useState, useCallback } from "react";

import type {
  StationGetResponsePayload,
  UpdateStationBody,
  PortalListRequestQuery,
  PortalListResponsePayload,
} from "@portalai/core/contracts";
import {
  DateTimeText,
  Box,
  CardList,
  Button,
  GatedButton,
  Icon,
  IconName,
  MetadataList,
  EmptyState,
  PageHeader,
  PageSection,
  Stack,
  Typography,
  pendingGate,
} from "@portalai/core/ui";
import DeleteIcon from "@mui/icons-material/Delete";
import EditIcon from "@mui/icons-material/Edit";
import ShareIcon from "@mui/icons-material/IosShare";
import { useNavigate } from "@tanstack/react-router";
import DataResult from "../components/DataResult.component";
import { RouterLink } from "../components/RouterLink.component";
import { usePortalLauncherContext } from "../utils/portal-launcher.context";
import { useViewerTimeZone } from "../utils/time-zone.util";
import { STATION_PAGE_INCLUDE } from "../utils/portal-station.util";
import { useRecordRecentVisit } from "../utils/use-recent-visits.util";
import { PortalCardUI } from "../components/PortalCard.component";
import { DeletePortalDialog } from "../components/DeletePortalDialog.component";
import { DeleteStationDialog } from "../components/DeleteStationDialog.component";
import { EditStationDialog } from "../components/EditStationDialog.component";
import { ShareDialog } from "../components/ShareDialog.component";
import { StationAttachmentAlertsUI } from "../components/StationAttachmentAlerts.component";
import { StationAttachmentListUI } from "../components/StationAttachmentList.component";
import { SyncTotal } from "../components/SyncTotal.component";
import { ToolPackChipWithMetadata } from "../components/ToolPackChipWithMetadata.component";
import {
  usePagination,
  PaginationToolbar,
} from "../components/PaginationToolbar.component";
import { sdk, queryKeys } from "../api/sdk";
import { useBuiltinEntitlements } from "../utils/use-builtin-entitlements.util";
import { toServerError } from "../utils/api.util";
import {
  portalDeleteKeys,
  stationDeleteKeys,
} from "../utils/delete-invalidation.util";
import { decideActionGate } from "../utils/action-gate.util";
import { toStationAttachmentItems } from "../utils/station-attachments.util";
import { useObjectTags } from "../utils/use-object-tags.util";
import {
  ToolPackUtil,
  stationDataSetupFor,
  stationToolpackLabels,
} from "../utils/tool-packs.util";
import { TagsDialogUI } from "../components/TagsDialog.component";
import { FavoriteToggle } from "../components/FavoriteToggle.component";

// ── Station data item component ─────────────────────────────────────

interface StationDataItemProps {
  id: string;
  children: (data: ReturnType<typeof sdk.stations.get>) => React.ReactNode;
}

const StationDataItem: React.FC<StationDataItemProps> = ({ id, children }) => {
  // #674: both attachment kinds, each with canRead.
  const res = sdk.stations.get(id, {
    include: STATION_PAGE_INCLUDE,
  });
  return <>{children(res)}</>;
};

// ── Portal data list component ──────────────────────────────────────

interface PortalDataListProps {
  query: PortalListRequestQuery;
  children: (data: ReturnType<typeof sdk.portals.list>) => React.ReactNode;
}

const PortalDataList: React.FC<PortalDataListProps> = ({ query, children }) => {
  const res = sdk.portals.list(query);
  return <>{children(res)}</>;
};

// ── Station detail view ─────────────────────────────────────────────

interface StationDetailViewProps {
  stationId: string;
}

export const StationDetailView: React.FC<StationDetailViewProps> = ({
  stationId,
}) => {
  const navigate = useNavigate();
  const zone = useViewerTimeZone();
  // #1076: the palette's Recent. The same read (and key) as the page's.
  const stationRead = sdk.stations.get(stationId, {
    include: STATION_PAGE_INCLUDE,
  });
  useRecordRecentVisit("station", stationRead.data?.station);
  // #1139: Launch Portal is the shell's one create (its gate, pending state,
  // failure toast and refreshes), and Open Portal continues the caller's
  // latest portal here. Open leads when there is one.
  const launcher = usePortalLauncherContext();
  const latestPortalRead = sdk.portals.list({
    stationId,
    mine: "true",
    sortBy: "lastOpened",
    sortOrder: "desc",
    limit: 1,
    offset: 0,
  });
  const latestPortal = latestPortalRead.data?.portals[0] ?? null;
  const launchGate =
    launcher.gate.kind === "allow"
      ? pendingGate(launcher.pending, "Launching…")
      : launcher.gate;
  const updateMutation = sdk.stations.update(stationId);
  // #284: one read drives both the attached-pack chips and the edit picker.
  const {
    entitledSlugs: entitledBuiltinSlugs,
    isEntitled,
    customPacksEntitled,
  } = useBuiltinEntitlements();

  const [editOpen, setEditOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [deleteStationOpen, setDeleteStationOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  // #690: through the SDK, bound to the current target (was a raw fetch).
  const {
    mutate: deletePortal,
    isPending: deletePortalPending,
    error: deletePortalError,
    reset: resetDeletePortal,
  } = sdk.portals.remove(deleteTarget?.id ?? "");

  const deleteStationMutation = sdk.stations.delete(stationId);
  // #1115: the station's tags, as a metadata row with an Edit dialog.
  const stationTags = useObjectTags({ type: "station", id: stationId });

  const handleEditSubmit = useCallback(
    (body: UpdateStationBody) => {
      updateMutation.mutate(body, {
        // #674: the station's view attachments changed too.
        invalidate: [queryKeys.stations.root, queryKeys.curatedViews.root],
        onSuccess: () => setEditOpen(false),
      });
    },
    [updateMutation]
  );

  const handleDeleteStation = useCallback(() => {
    deleteStationMutation.mutate(undefined, {
      // Its portals go with it, and their pins lose their portal link (#1041).
      invalidate: stationDeleteKeys(),
      // The confirm dialog has no FormAlert, so a failure (e.g. a 403 or a
      // job lock) must surface as a toast rather than fail silently (#621).
      toast: { error: "Could not delete this station." },
      onSuccess: () => {
        setDeleteStationOpen(false);
        navigate({ to: "/stations" });
      },
      onError: () => setDeleteStationOpen(false),
    });
  }, [deleteStationMutation, navigate]);

  const handleConfirmDelete = () => {
    if (!deleteTarget) return;
    deletePortal(undefined, {
      // A portal's pins go with it (cascade), so pins refetch too.
      invalidate: portalDeleteKeys(),
      onSuccess: () => setDeleteTarget(null),
    });
  };

  const portalsPagination = usePagination({
    sortFields: [
      { field: "lastOpened", label: "Last Opened" },
      { field: "created", label: "Created" },
    ],
    defaultSortBy: "lastOpened",
    defaultSortOrder: "desc",
  });

  return (
    <Box>
      <StationDataItem id={stationId}>
        {(itemResult) => (
          <DataResult pageTitle="Station" results={{ item: itemResult }}>
            {({ item }: { item: StationGetResponsePayload }) => {
              const station = item.station;
              const attachments = toStationAttachmentItems(station);
              // #1063: the station read names its packs; one map per station.
              const packLabels = stationToolpackLabels(station.toolpacks);
              return (
                <>
                  <Stack spacing={4}>
                    <PageHeader
                      breadcrumbs={[
                        { label: "Dashboard", href: "/" },
                        { label: "Stations", href: "/stations" },
                        { label: station.name },
                      ]}
                      onNavigate={(href) => navigate({ to: href })}
                      title={station.name}
                      icon={<Icon name={IconName.SatelliteAlt} />}
                      titleAction={
                        <FavoriteToggle
                          target={{ type: "station", id: station.id }}
                          name={station.name}
                          isFavorite={station.isFavorite ?? false}
                        />
                      }
                      primaryAction={
                        <Stack direction="row" spacing={1}>
                          {latestPortal && (
                            <Button
                              variant="contained"
                              component={RouterLink}
                              href={`/portals/${latestPortal.id}`}
                              startIcon={<Icon name={IconName.Portal} />}
                              aria-label={`Open Portal: ${latestPortal.name}`}
                            >
                              Open Portal
                            </Button>
                          )}
                          <GatedButton
                            variant={latestPortal ? "outlined" : "contained"}
                            startIcon={<Icon name={IconName.RocketLaunch} />}
                            onClick={() => launcher.launch(stationId)}
                            gate={launchGate}
                          >
                            Launch Portal
                          </GatedButton>
                        </Stack>
                      }
                      secondaryActions={[
                        // #621/#688: each action is gated on its server-computed
                        // capability (owner/admin/creator, or a grant) — never a
                        // client role check. A read-only grantee sees none of
                        // Share/Edit/Delete rather than an action that 403s.
                        {
                          label: "Share",
                          icon: <ShareIcon />,
                          onClick: () => setShareOpen(true),
                          gate: decideActionGate({
                            allowed: item.station.capabilities.share,
                          }),
                        },
                        {
                          label: "Edit",
                          icon: <EditIcon />,
                          onClick: () => setEditOpen(true),
                          gate: decideActionGate({
                            allowed: item.station.capabilities.write,
                          }),
                        },
                        {
                          label: "Delete",
                          icon: <DeleteIcon />,
                          onClick: () => setDeleteStationOpen(true),
                          color: "error" as const,
                          gate: decideActionGate({
                            allowed: item.station.capabilities.delete,
                          }),
                        },
                      ]}
                    >
                      {station.description && (
                        <Typography variant="body2" color="text.secondary">
                          {station.description}
                        </Typography>
                      )}
                      <MetadataList
                        direction="vertical"
                        layout="responsive"
                        items={[
                          {
                            label: "Tool Packs",
                            value: (
                              <Stack
                                direction="row"
                                sx={{ flexWrap: "wrap", gap: 0.75 }}
                              >
                                {(station.enabledToolpacks ?? []).map(
                                  (pack: string) => (
                                    <ToolPackChipWithMetadata
                                      key={pack}
                                      pack={pack}
                                      name={ToolPackUtil.getLabel(
                                        pack,
                                        packLabels
                                      )}
                                      entitled={isEntitled(pack)}
                                    />
                                  )
                                )}
                              </Stack>
                            ),
                            variant: "chip",
                            hidden:
                              (station.enabledToolpacks ?? []).length === 0,
                          },
                          // #674: both rows always show (— when empty);
                          // the attachment alert below says why.
                          {
                            label: "Connectors",
                            value: (
                              <StationAttachmentListUI
                                kind="connector"
                                items={attachments.connectors}
                              />
                            ),
                            variant: "chip",
                          },
                          {
                            label: "Views",
                            value: (
                              <StationAttachmentListUI
                                kind="view"
                                items={attachments.views}
                              />
                            ),
                            variant: "chip",
                          },
                          {
                            label: "Created",
                            value: (
                              <DateTimeText
                                value={station.created}
                                zone={zone}
                                variant="relative"
                              />
                            ),
                          },
                          stationTags.metadataItem({
                            canWrite: station.capabilities.write,
                            name: station.name,
                          }),
                        ]}
                      />
                      <TagsDialogUI
                        {...stationTags.dialogProps(station.name)}
                      />
                      <StationAttachmentAlertsUI
                        viewCount={attachments.views.length}
                        connectorCount={attachments.connectors.length}
                        {...stationDataSetupFor(
                          station.enabledToolpacks ?? [],
                          isEntitled,
                          customPacksEntitled,
                          packLabels
                        )}
                      />
                    </PageHeader>

                    {/* Portals Section */}
                    <PageSection
                      title="Portals"
                      icon={<Icon name={IconName.Portal} />}
                    >
                      <PaginationToolbar {...portalsPagination.toolbarProps} />

                      <Box sx={{ mt: 2 }}>
                        <PortalDataList
                          query={
                            {
                              stationId,
                              ...portalsPagination.queryParams,
                            } as PortalListRequestQuery
                          }
                        >
                          {(portalsResult) => (
                            <SyncTotal
                              total={portalsResult.data?.total}
                              setTotal={portalsPagination.setTotal}
                            >
                              <DataResult results={{ portals: portalsResult }}>
                                {({
                                  portals,
                                }: {
                                  portals: PortalListResponsePayload;
                                }) => {
                                  if (portals.portals.length === 0) {
                                    return (
                                      <EmptyState
                                        icon={<Icon name={IconName.Portal} />}
                                        title="No portals yet"
                                      />
                                    );
                                  }

                                  return (
                                    <CardList aria-label="Portals">
                                      {portals.portals.map((portal) => (
                                        <PortalCardUI
                                          zone={zone}
                                          key={portal.id}
                                          id={portal.id}
                                          name={portal.name}
                                          created={portal.created}
                                          lastOpened={portal.lastOpened}
                                          canDelete={portal.capabilities.delete}
                                          onDelete={(id) => {
                                            // A previous portal's failed delete
                                            // mustn't show in this one's dialog.
                                            resetDeletePortal();
                                            setDeleteTarget({
                                              id,
                                              name: portal.name,
                                            });
                                          }}
                                        />
                                      ))}
                                    </CardList>
                                  );
                                }}
                              </DataResult>
                            </SyncTotal>
                          )}
                        </PortalDataList>
                      </Box>
                    </PageSection>
                  </Stack>
                  {editOpen && (
                    <EditStationDialog
                      entitledBuiltinSlugs={entitledBuiltinSlugs}
                      customPacksEntitled={customPacksEntitled}
                      key={stationId}
                      open={editOpen}
                      onClose={() => {
                        updateMutation.reset();
                        setEditOpen(false);
                      }}
                      station={station}
                      onSubmit={handleEditSubmit}
                      isPending={updateMutation.isPending}
                      serverError={toServerError(updateMutation.error)}
                    />
                  )}
                  <DeleteStationDialog
                    open={deleteStationOpen}
                    onClose={() => setDeleteStationOpen(false)}
                    station={station}
                    onConfirm={handleDeleteStation}
                    isPending={deleteStationMutation.isPending}
                  />
                  <ShareDialog
                    open={shareOpen}
                    onClose={() => setShareOpen(false)}
                    resourceType="station"
                    resourceId={stationId}
                    resourceLabel={station.name}
                  />
                </>
              );
            }}
          </DataResult>
        )}
      </StationDataItem>

      <DeletePortalDialog
        open={deleteTarget !== null}
        onClose={() => {
          setDeleteTarget(null);
          resetDeletePortal();
        }}
        portalName={deleteTarget?.name ?? ""}
        onConfirm={handleConfirmDelete}
        isPending={deletePortalPending}
        serverError={toServerError(deletePortalError)}
      />
    </Box>
  );
};
