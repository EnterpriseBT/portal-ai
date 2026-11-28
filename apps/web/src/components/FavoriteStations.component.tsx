import React, { useState } from "react";

import type { StationListResponsePayload } from "@portalai/core/contracts";
import {
  Button,
  CardList,
  EmptyState,
  Icon,
  IconName,
  Stack,
  StatusMessage,
  pendingGate,
} from "@portalai/core/ui";

import DataResult from "./DataResult.component";
import {
  FavoriteStationCardUI,
  type FavoriteStationItem,
} from "./FavoriteStationCard.component";
import { RouterLink } from "./RouterLink.component";
import { sdk } from "../api/sdk";
import { emptyListHelp } from "../utils/empty-list-help.util";
import { usePortalLauncherContext } from "../utils/portal-launcher.context";

/** How many favorite stations the dashboard shows (#1080). */
export const FAVORITE_STATIONS_DASHBOARD_MAX = 6;

export interface FavoriteStationsUIProps {
  items: FavoriteStationItem[];
  onLaunch: (stationId: string) => void;
}

/**
 * The dashboard's favorite stations (#1123): one card per starred station,
 * up to three across on a wide screen, or, with none starred, a teaching empty state saying how to add one.
 */
export const FavoriteStationsUI: React.FC<FavoriteStationsUIProps> = ({
  items,
  onLaunch,
}) => {
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<Icon name={IconName.StarBorder} />}
        title="No favorite stations yet"
        {...emptyListHelp("favorites")}
        description="Star a station on the Stations page to launch it from here in one click."
        action={
          <Button component={RouterLink} href="/stations" variant="text">
            Go to Stations
          </Button>
        }
      />
    );
  }

  return (
    <CardList aria-label="Favorite stations" columns={{ xs: 1, sm: 2, md: 3 }}>
      {items.map((item) => (
        <FavoriteStationCardUI
          key={item.station.id}
          {...item}
          onLaunch={onLaunch}
        />
      ))}
    </CardList>
  );
};

/**
 * The dashboard's Favorite stations (#1080): the caller's first six starred
 * stations they can read, by name, each with their own last portal there.
 * Launch goes through the shell's one launcher (one create, its gate and its
 * failure toast); "Launching…" shows only on the card that started it, since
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

  // A finished launch releases its card, so a later launch from another path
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
              // Any launch in flight gates every card: a second station's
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
