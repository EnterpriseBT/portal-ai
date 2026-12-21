import { z } from "zod";
import { tool } from "ai";

import { DbService } from "../services/db.service.js";
import { PeriodSetService } from "../services/period-set.service.js";
import { Tool } from "../types/tools.js";
import { createLogger } from "../utils/logger.util.js";
import { isValidIanaTimeZone } from "@portalai/core/utils";

import { formatIsoWithOffset } from "../utils/timezone.util.js";

const logger = createLogger({ module: "current-time-tool" });

const InputSchema = z
  .object({})
  .describe("No arguments — returns the current server time.");

/** The org's IANA timezone, or UTC when it's unset or unrecognized. */
export async function resolveOrgTimezone(
  organizationId: string
): Promise<string> {
  const org = await DbService.repository.organizations.findById(organizationId);
  const rawTz = org?.timezone ?? "UTC";
  if (isValidIanaTimeZone(rawTz)) return rawTz;
  logger.warn(
    { organizationId, badValue: rawTz },
    "Org timezone is not a recognized IANA name, falling back to UTC"
  );
  return "UTC";
}

/** Today's date (`YYYY-MM-DD`) in the org's timezone. */
export async function orgLocalDate(organizationId: string): Promise<string> {
  const timezone = await resolveOrgTimezone(organizationId);
  return formatIsoWithOffset(new Date(), timezone).slice(0, 10);
}

export class CurrentTimeTool extends Tool<typeof InputSchema> {
  slug = "current_time";
  name = "Current Time";
  description =
    'Return the current date and time: UTC (`now`) and the organization\'s `localTime`. Call it before resolving a relative time ("today", "next week", "end of month"), and resolve against `localTime`. `periods` gives the current period in every period set; `fiscalYear: true` marks the organization\'s fiscal year.';

  get schema() {
    return InputSchema;
  }

  build(organizationId: string) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async () => {
        const timezone = await resolveOrgTimezone(organizationId);
        const nowDate = new Date();
        const localTime = formatIsoWithOffset(nowDate, timezone);
        return {
          now: nowDate.toISOString(),
          timezone,
          localTime,
          // #1350: the date part of localTime, so a period follows the
          // org's day, not UTC's.
          periods: await PeriodSetService.resolveDate(
            organizationId,
            localTime.slice(0, 10)
          ),
        };
      },
    });
  }
}
