import React from "react";

import type { PortalResultListResponsePayload } from "@portalai/core/contracts";
import {
  Button,
  CardList,
  EmptyState,
  Icon,
  IconName,
  Stack,
  StatusMessage,
} from "@portalai/core/ui";

import DataResult from "./DataResult.component";
import { FavoritePinTile } from "./FavoritePinTile.component";
import { PinTileUI, type PinTileStatus } from "./PinTile.component";
import { sdk } from "../api/sdk";
import { emptyListHelp } from "../utils/empty-list-help.util";

/** One favorite pin and the state of its content. */
export interface FavoritePinItem {
  pin: { id: string; title: string };
  status: PinTileStatus;
  content?: React.ReactNode;
}

/** How many pins the dashboard shows by default. */
export const FAVORITE_PINS_MAX = 6;

export interface FavoritePinsUIProps {
  pins: FavoritePinItem[];
  /** At most this many tiles are shown. */
  max?: number;
  onRetry?: (pinId: string) => void;
  /** #1081: renders one tile; defaults to PinTileUI over the item. */
  renderTile?: (item: FavoritePinItem) => React.ReactNode;
}

/**
 * The dashboard's favorite pins (#1123): a tile per starred pin, up to
 * `max` and up to three across on a wide screen, or a teaching empty state saying how to add one.
 */
export const FavoritePinsUI: React.FC<FavoritePinsUIProps> = ({
  pins,
  max = FAVORITE_PINS_MAX,
  onRetry,
  renderTile,
}) => {
  if (pins.length === 0) {
    return (
      <EmptyState
        icon={<Icon name={IconName.PushPin} />}
        title="No favorite pins yet"
        {...emptyListHelp("favorites")}
        description="Star a pinned result on the Pinned results page to keep it on your dashboard."
      />
    );
  }

  return (
    <CardList aria-label="Favorite pins" columns={{ xs: 1, sm: 2, md: 3 }}>
      {pins.slice(0, max).map((item) =>
        renderTile ? (
          <React.Fragment key={item.pin.id}>{renderTile(item)}</React.Fragment>
        ) : (
          <PinTileUI
            key={item.pin.id}
            pin={item.pin}
            status={item.status}
            onRetry={onRetry}
          >
            {item.content}
          </PinTileUI>
        )
      )}
    </CardList>
  );
};

/**
 * The dashboard's Favorite pins (#1081): the caller's newest favorite pins
 * they can read, each a live tile rendering the pin as its detail page does.
 */
export const FavoritePins: React.FC = () => {
  const result = sdk.portalResults.list({
    favorite: "true",
    sortBy: "created",
    sortOrder: "desc",
    limit: FAVORITE_PINS_MAX,
    offset: 0,
  });

  return (
    <DataResult
      results={{ pins: result }}
      options={{
        pins: {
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
        const rows = (data.pins as unknown as PortalResultListResponsePayload)
          .portalResults;
        const byId = new Map(rows.map((row) => [row.id, row]));
        return (
          <FavoritePinsUI
            pins={rows.map((row) => ({
              pin: { id: row.id, title: row.name },
              status: "ready",
            }))}
            renderTile={(item) => {
              const row = byId.get(item.pin.id);
              return row ? <FavoritePinTile result={row} /> : null;
            }}
          />
        );
      }}
    </DataResult>
  );
};
