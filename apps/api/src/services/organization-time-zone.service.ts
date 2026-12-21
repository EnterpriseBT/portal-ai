/**
 * The organization's time zone, as every server-side reader resolves it
 * (#1407): `current_time`, `period_lookup`, `station_context`, the system
 * prompt and the agent's SQL session. A stored value that isn't an IANA zone
 * (or a missing org row) falls back to UTC, flagged, so the agent can say UTC
 * rather than state a time in a zone nobody chose.
 */

import { resolveDisplayZone, type DisplayZone } from "@portalai/core/utils";

import { DbService } from "./db.service.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "organization-time-zone" });

export class OrganizationTimeZoneService {
  /** The zone for a stored value; logs a fallback. */
  static fromStored(
    organizationId: string,
    stored: string | null | undefined
  ): DisplayZone {
    const zone = resolveDisplayZone(stored ?? undefined);
    if (zone.fallback && stored) {
      logger.warn(
        { organizationId, badValue: stored },
        "Org timezone is not a recognized IANA name, falling back to UTC"
      );
    }
    return zone;
  }

  /** Reads the org's stored zone and resolves it. */
  static async resolve(organizationId: string): Promise<DisplayZone> {
    const org =
      await DbService.repository.organizations.findById(organizationId);
    return OrganizationTimeZoneService.fromStored(
      organizationId,
      org?.timezone
    );
  }
}
