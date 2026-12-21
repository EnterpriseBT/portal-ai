import { z } from "zod";
import { tool } from "ai";

import { isValidIanaTimeZone } from "@portalai/core/utils";

import { OrganizationTimeZoneService } from "../services/organization-time-zone.service.js";
import { PeriodSetService } from "../services/period-set.service.js";
import { Tool } from "../types/tools.js";
import { formatIsoWithOffset } from "../utils/timezone.util.js";

const InputSchema = z
  .object({})
  .describe("No arguments — returns the current server time.");

/** Today's date (`YYYY-MM-DD`) in the org's timezone. */
export async function orgLocalDate(organizationId: string): Promise<string> {
  const { timeZone } =
    await OrganizationTimeZoneService.resolve(organizationId);
  return formatIsoWithOffset(new Date(), timeZone).slice(0, 10);
}

export interface CurrentTimeBuildOptions {
  /** #1407: the zone of the browser that sent this turn, when it sent one. */
  viewerTimeZone?: string;
}

export class CurrentTimeTool extends Tool<typeof InputSchema> {
  slug = "current_time";
  name = "Current Time";
  description =
    'The current time: UTC (`now`), the asker\'s (`viewer`) and the organization\'s (`organization`). State times, and resolve one the asker gives ("tomorrow 9am"), in `viewer.localTime`; resolve periods and the business "today" in `organization.localTime`. Name the zone with every time; say UTC when `organization.fallback`. `organization.periods` is the current period in every set; `fiscalYear: true` marks the organization\'s fiscal year.';

  get schema() {
    return InputSchema;
  }

  build(organizationId: string, options: CurrentTimeBuildOptions = {}) {
    const viewerZone =
      options.viewerTimeZone && isValidIanaTimeZone(options.viewerTimeZone)
        ? options.viewerTimeZone
        : null;
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async () => {
        const org = await OrganizationTimeZoneService.resolve(organizationId);
        const nowDate = new Date();
        const orgLocalTime = formatIsoWithOffset(nowDate, org.timeZone);
        return {
          now: nowDate.toISOString(),
          viewer: viewerZone
            ? {
                timeZone: viewerZone,
                localTime: formatIsoWithOffset(nowDate, viewerZone),
                source: "browser" as const,
              }
            : {
                timeZone: org.timeZone,
                localTime: orgLocalTime,
                source: "organization" as const,
              },
          organization: {
            timeZone: org.timeZone,
            localTime: orgLocalTime,
            fallback: org.fallback,
            // #1350: the date part of the org's local time, so a period
            // follows the org's day, not UTC's or the viewer's.
            periods: await PeriodSetService.resolveDate(
              organizationId,
              orgLocalTime.slice(0, 10)
            ),
          },
        };
      },
    });
  }
}
