import React, { useState } from "react";

import type { StationListResponsePayload } from "@portalai/core/contracts";
import {
  Button,
  EmptyState,
  GatedButton,
  Icon,
  IconName,
  LinkList,
  Stack,
  StatusMessage,
  pendingGate,
  type ActionGate,
} from "@portalai/core/ui";
import { DateFactory } from "@portalai/core/utils";

import DataResult from "./DataResult.component";
import { RouterLink } from "./RouterLink.component";
import { sdk } from "../api/sdk";
import { usePortalLauncherContext } from "../utils/portal-launcher.context";
import { emptyListHelp } from "../utils/empty-list-help.util";

/** How many favorite stations the dashboard shows (#1080). */
export const FAVORITE_STATIONS_DASHBOARD_MAX = 6;

/** One favorite station on the dashboard. */
export interface FavoriteStationItem {
  station: { id: string; name: string; description?: string | null };
  /** When the caller last opened a portal in it (epoch ms), or null. */
  lastActivity: number | null;
  /** Whether the caller may launch a portal here. Omitted = allow. */
  launchGate?: ActionGate;
  /** A launch from this row is in flight. */
  launching?: boolean;
}

export interface FavoriteStationsUIProps {
  items: FavoriteStationItem[];
  onLaunch: (stationId: string) => void;
}

/**
 * The dashboard's favorite stations (#1150): one compact row per starred
 * station, its name linking to the station, its description cut to one line,
 * its last portal, and Launch beside the link (named by its station, as row
 * actions are, #794). With none starred, the section's empty state.
 */
export const FavoriteStationsUI: React.FC<FavoriteStationsUIProps> = ({
  items,
  onLaunch,
}) => {
  if (items.length === 0) {
    return (
      // #1148: how the section fills, and a link to Help.
      <EmptyState
        icon={<Icon name={IconName.StarBorder} />}
        title="No favorite stations yet"
        headingLevel={3}
        {...emptyListHelp("favoriteStations")}
      />
    );
  }

  return (
    <LinkList
      aria-label="Favorite stations"
      linkComponent={RouterLink}
      items={items.map(
        ({ station, lastActivity, launchGate, launching = false }) => ({
          id: station.id,
          href: `/stations/${station.id}`,
          primary: station.name,
          description: station.description || undefined,
          secondary:
            lastActivity === null
              ? "No portals yet"
              : `Last portal ${DateFactory.relativeTime(lastActivity)}`,
          action: (
            <GatedButton
              size="small"
              variant="outlined"
              startIcon={<Icon name={IconName.RocketLaunch} />}
              aria-label={`Launch Portal in ${station.name}`}
              gate={
                launchGate && launchGate.kind !== "allow"
                  ? launchGate
                  : pendingGate(launching, "Launching…")
              }
              onClick={() => onLaunch(station.id)}
            >
              Launch
            </GatedButton>
          ),
        })
      )}
    />
  );
};

/**
 * The dashboard's Favorite stations (#1080): the caller's first six starred
 * stations they can read, by name, each with their own last portal there.
 * Launch goes through the shell's one launcher (one create, its gate and its
 * failure toast); "Launching…" shows only on the row that started it, since
 * the launcher's pending state is shared by every path.
 */
export const FavoriteStations: React.FC = () => {
  const launcher = usePortalLauncherContext();
  const [launchingId, setLaunchingId] = useState<string | null>(null);
  const result = sdk.stations.list({
    favorite: "true",
    include: "lastPortal",
    sortBy: "name",
    sortOrder: "asc",
    limit: FAVORITE_STATIONS_DASHBOARD_MAX,
    offset: 0,
  });

  // A finished launch releases its row, so a later launch from another path
  // never shows here. Adjusted while rendering when `pending` changes (React's
  // "storing information from previous renders"), not in an effect.
  const [wasPending, setWasPending] = useState(launcher.pending);
  if (wasPending !== launcher.pending) {
    setWasPending(launcher.pending);
    if (!launcher.pending) setLaunchingId(null);
  }

  const handleLaunch = (stationId: string) => {
    setLaunchingId(stationId);
    launcher.launch(stationId);
  };

  return (
    <DataResult
      results={{ stations: result }}
      options={{
        stations: {
          renderError: (error) => (
            <Stack spacing={1} alignItems="flex-start">
              <StatusMessage variant="error" error={error} />
              <Button variant="text" onClick={() => void result.refetch()}>
                Retry
              </Button>
            </Stack>
          ),
        },
      }}
    >
      {(data) => {
        const payload = data.stations as unknown as StationListResponsePayload;
        return (
          <FavoriteStationsUI
            items={payload.stations.map((row) => ({
              station: {
                id: row.id,
                name: row.name,
                description: row.description,
              },
              lastActivity: row.lastPortalAt ?? null,
              // Any launch in flight gates every row: a second station's
              // create isn't deduped, so it would make a second portal.
              launchGate:
                launcher.gate.kind === "allow" &&
                launcher.pending &&
                launchingId !== row.id
                  ? pendingGate(true, "Starting a portal…")
                  : launcher.gate,
              launching: launcher.pending && launchingId === row.id,
            }))}
            onLaunch={handleLaunch}
          />
        );
      }}
    </DataResult>
  );
};
