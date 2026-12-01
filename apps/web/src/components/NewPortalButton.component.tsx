import React from "react";

import { Icon, IconName, pendingGate, SplitButton } from "@portalai/core/ui";
import type { ActionGate, ActionMenuItem } from "@portalai/core/ui";

import {
  LAUNCHER_SETTLING_REASON,
  type RecentPortal,
} from "../utils/use-portal-launcher.util";
import { usePortalLauncherContext } from "../utils/portal-launcher.context";
import { CreatePortalDialog } from "./CreatePortalDialog.component";
import { RouterLink } from "./RouterLink.component";

export interface NewPortalStation {
  id: string;
  name: string;
}

export interface NewPortalButtonUIProps {
  /** The station the main click starts a portal in; null when there's no
   *  usable one, so the main click chooses instead. */
  station: NewPortalStation | null;
  onLaunch: () => void;
  /** The current page's station, listed under "On this page". */
  pageStation?: NewPortalStation | null;
  favoriteStations: NewPortalStation[];
  onLaunchIn: (stationId: string) => void;
  onChooseStation: () => void;
  /** Whether the caller may start portals (#688), decided by the wiring. */
  gate?: ActionGate;
  /** A launch is in flight. */
  pending?: boolean;
  /** The view decides: the full label, or an icon at narrow widths. */
  layout?: "full" | "icon";
  /** #1139: the caller's latest portals, listed first under "Open Portal".
   *  None, no section. */
  recentPortals?: RecentPortal[];
}

/**
 * The header's "Launch Portal" split button (#1122; #1139: Launch Portal
 * creates, with the rocket, and Open Portal opens one). The main action names
 * the station it starts a portal in; its menu offers the caller's latest
 * portals to open (#1139), then the page's station, favorite stations (or
 * how to add some) and "Choose station…".
 *
 * A gate that blocks the main action blocks every launch in the menu too,
 * since all of them create a portal, and so does a launch in flight.
 */
export const NewPortalButtonUI: React.FC<NewPortalButtonUIProps> = ({
  station,
  onLaunch,
  pageStation,
  favoriteStations,
  onLaunchIn,
  onChooseStation,
  gate,
  pending = false,
  layout = "full",
  recentPortals = [],
}) => {
  // Every launch in the menu follows the main action: blocked by the same
  // gate, and by a launch already in flight, so a second click can't start
  // a second portal (#1122).
  const itemGate: ActionGate | undefined =
    gate && (gate.kind === "disable" || gate.kind === "upsell")
      ? gate
      : pending
        ? pendingGate(true, "Launching…")
        : undefined;
  const star = <Icon name={IconName.Star} fontSize="small" color="favorite" />;

  const menuItems: ActionMenuItem[] = [
    // #1139: continuing comes before launching. Opening a portal creates
    // nothing, so these rows follow neither a disabled create gate nor a
    // launch in flight, and they're links: they change the route. (A hidden
    // gate hides the whole button, but the create gate hides only for a
    // caller who can't read portals, who has none to open.)
    ...recentPortals.map(
      (portal): ActionMenuItem => ({
        id: `portal:${portal.id}`,
        label: portal.name,
        description: portal.stationName ?? undefined,
        section: "Open Portal",
        icon: <Icon name={IconName.Portal} fontSize="small" />,
        href: `/portals/${portal.id}`,
      })
    ),
    ...(pageStation
      ? [
          {
            id: `page:${pageStation.id}`,
            label: `Launch Portal in ${pageStation.name}`,
            section: "On this page",
            onClick: () => onLaunchIn(pageStation.id),
            gate: itemGate,
          },
        ]
      : []),
    ...(favoriteStations.length > 0
      ? favoriteStations.map((favorite) => ({
          // Station names needn't be unique; ids keep the rows apart.
          id: `favorite:${favorite.id}`,
          label: favorite.name,
          section: "Favorite stations",
          icon: star,
          onClick: () => onLaunchIn(favorite.id),
          gate: itemGate,
        }))
      : [
          {
            id: "favorites-hint",
            label: "Star a station to add it here",
            section: "Favorite stations",
            hint: true,
            onClick: () => undefined,
          },
        ]),
    {
      id: "choose",
      label: "Choose station…",
      onClick: onChooseStation,
      gate: itemGate,
    },
  ];

  return (
    <SplitButton
      label={station ? `Launch Portal in ${station.name}` : "Launch Portal"}
      onClick={station ? onLaunch : onChooseStation}
      gate={gate}
      pending={pending}
      pendingLabel="Launching…"
      icon={IconName.RocketLaunch}
      menuItems={menuItems}
      menuLabel="Open or launch a portal"
      linkComponent={RouterLink}
      layout={layout}
      size="small"
    />
  );
};

export interface NewPortalButtonProps {
  /** The view decides: the full label, or an icon at narrow widths. */
  layout?: "full" | "icon";
}

/**
 * The header's Launch Portal button, wired (#1075): the shell's launcher
 * (`PortalLauncherProvider`, #1076, shared with the command palette)
 * picks the stations, gate and launch, and "Choose station…" opens the
 * existing CreatePortalDialog through the same create, whose error shows in
 * its FormAlert (a launch from the button or a favorite toasts instead).
 * While the main action's station is still being worked out, the main
 * action waits rather than falling through to the chooser.
 */
export const NewPortalButton: React.FC<NewPortalButtonProps> = ({
  layout = "full",
}) => {
  const launcher = usePortalLauncherContext();
  const { chooser } = launcher;
  // Permission first: a caller who can't start portals hears that, not
  // that a station is loading.
  const gate: ActionGate =
    launcher.gate.kind === "allow" && launcher.settling
      ? { kind: "disable", reason: LAUNCHER_SETTLING_REASON }
      : launcher.gate;

  return (
    <>
      <NewPortalButtonUI
        station={launcher.station}
        onLaunch={() =>
          launcher.station && launcher.launch(launcher.station.id)
        }
        pageStation={launcher.pageStation}
        favoriteStations={launcher.favoriteStations}
        recentPortals={launcher.recentPortals}
        onLaunchIn={launcher.launch}
        onChooseStation={chooser.onOpen}
        gate={gate}
        pending={launcher.pending}
        layout={layout}
      />
      <CreatePortalDialog
        open={chooser.open}
        onClose={chooser.onClose}
        onSubmit={chooser.onSubmit}
        isPending={launcher.pending}
        serverError={chooser.serverError}
      />
    </>
  );
};
