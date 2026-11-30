import { createContext, useContext } from "react";

import type { PortalLauncher } from "./use-portal-launcher.util";

/**
 * The caller's latest portals, newest first: the launcher reads the first
 * one's station, and the command palette and the dashboard list them as
 * "Recent portals" (#1139: the caller's own, everywhere, with each one's
 * station). One query (one cache key) serves all of them (#1076 code
 * review).
 */
export const RECENT_PORTALS_PARAMS = {
  limit: 5,
  offset: 0,
  sortBy: "lastOpened",
  sortOrder: "desc",
  mine: "true",
  include: "station",
} as const;

/**
 * #1076: one portal launcher for the whole authorized shell, so the header's
 * Launch Portal button and the command palette share a single create (one
 * in-flight dedupe, one pending state) and a single chooser dialog.
 */
export const PortalLauncherContext = createContext<PortalLauncher | null>(null);

export function usePortalLauncherContext(): PortalLauncher {
  const launcher = useContext(PortalLauncherContext);
  if (!launcher) {
    throw new Error(
      "usePortalLauncherContext must be used within a PortalLauncherProvider"
    );
  }
  return launcher;
}
