import React, { useState } from "react";

import { DashboardStartBox } from "../components/DashboardStartBox.component";
import { DashboardRecentPortals } from "../components/DashboardRecentPortals.component";
import { DashboardWorkbenchUI } from "../components/DashboardWorkbench.component";
import { BrowseByTag } from "../components/BrowseByTag.component";
import { FavoriteStations } from "../components/FavoriteStations.component";
import { FavoritePins } from "../components/FavoritePins.component";
import { DeletePortalDialog } from "../components/DeletePortalDialog.component";
import { HealthCheck } from "../components/HealthCheck.component";
import { sdk } from "../api/sdk";
import { toServerError } from "../utils/api.util";
import { portalDeleteKeys } from "../utils/delete-invalidation.util";

// ── Dashboard UI (pure) ─────────────────────────────────────────────

export interface DashboardViewUIProps {
  /** The start box (#1079), in the workbench's start slot. */
  startBox: React.ReactNode;
  /** The API health check, shown under the title. */
  healthCheck: React.ReactNode;
  /** The Recent portals body (its container fetches). */
  recentPortals: React.ReactNode;
  /** The Favorite stations body (#1080; its container fetches). */
  favoriteStations: React.ReactNode;
  /** The Favorite pins body (#1081; its container fetches). */
  favoritePins: React.ReactNode;
  /** The Browse by tag body (#1082; its container fetches). */
  browseByTag: React.ReactNode;
}

/**
 * The dashboard on the workbench layout (#1078). The start box (#1079) is
 * how a portal starts here; the header's launcher stays the shell's.
 * Favorite stations (#1080), favorite pin tiles (#1081) and Browse by tag
 * (#1082) fill their slots; a later child fills Needs attention. Pure: the container hands in each part
 * that fetches.
 */
export const DashboardViewUI: React.FC<DashboardViewUIProps> = ({
  startBox,
  healthCheck,
  recentPortals,
  favoriteStations,
  favoritePins,
  browseByTag,
}) => (
  <DashboardWorkbenchUI
    headerContent={healthCheck}
    start={startBox}
    stations={favoriteStations}
    pins={favoritePins}
    recent={recentPortals}
    tags={browseByTag}
  />
);

// ── Container (wires hooks) ─────────────────────────────────────────

export const DashboardView: React.FC = () => {
  // ── Delete portal ───────────────────────────────────────────
  const [deleteTarget, setDeleteTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  // #690: through the SDK, bound to the current target (was a raw fetch).
  const {
    mutate: deletePortal,
    isPending: deletePending,
    error: deleteError,
    reset: resetDelete,
  } = sdk.portals.remove(deleteTarget?.id ?? "");

  // Plain functions: the React Compiler memoizes them.
  const handleDeletePortal = (portalId: string, portalName: string) => {
    resetDelete();
    setDeleteTarget({ id: portalId, name: portalName });
  };

  const handleDeleteClose = () => {
    setDeleteTarget(null);
    resetDelete();
  };

  const handleDeleteConfirm = () => {
    if (!deleteTarget) return;
    deletePortal(undefined, {
      invalidate: portalDeleteKeys(),
      onSuccess: () => setDeleteTarget(null),
    });
  };

  return (
    <>
      <DashboardViewUI
        startBox={<DashboardStartBox />}
        healthCheck={<HealthCheck showLabel />}
        recentPortals={
          <DashboardRecentPortals onDeletePortal={handleDeletePortal} />
        }
        favoriteStations={<FavoriteStations />}
        favoritePins={<FavoritePins />}
        browseByTag={<BrowseByTag />}
      />

      <DeletePortalDialog
        open={deleteTarget !== null}
        onClose={handleDeleteClose}
        portalName={deleteTarget?.name ?? ""}
        onConfirm={handleDeleteConfirm}
        isPending={deletePending}
        serverError={toServerError(deleteError)}
      />
    </>
  );
};
