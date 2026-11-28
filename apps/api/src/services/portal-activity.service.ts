/**
 * #1080: the caller's portal activity per station, for the dashboard's
 * Favorite stations cards ("Last portal 2h ago").
 *
 * Attached by the station list route under `include=lastPortal`, not by
 * `StationQueryService.listForCaller`, so the agent's `station_list` output
 * doesn't change.
 */

import { DbService } from "./db.service.js";
import type { PermissionContext } from "./permission.service.js";

export class PortalActivityService {
  /**
   * The rows with the caller's `lastPortalAt` on each: their latest portal's
   * lastOpened (or created, if never opened) in that station, or null when
   * they have none. One read for the page; rows keep their order. Ownership
   * comes from `ctx`, never from input.
   */
  static async attachLastPortal<T extends { id: string }>(
    ctx: PermissionContext,
    rows: T[]
  ): Promise<(T & { lastPortalAt: number | null })[]> {
    const latest = await DbService.repository.portals.lastActivityByStation(
      ctx.organizationId,
      ctx.userId,
      rows.map((row) => row.id)
    );
    return rows.map((row) => ({
      ...row,
      lastPortalAt: latest.get(row.id) ?? null,
    }));
  }
}
