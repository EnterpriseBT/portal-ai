import { z } from "zod";
import { tool } from "ai";

import { PeriodSetService } from "../services/period-set.service.js";
import { Tool } from "../types/tools.js";
import { orgLocalDate } from "./current-time.tool.js";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export const PeriodLookupInputSchema = z
  .object({
    date: z
      .string()
      .regex(ISO_DATE, "date is YYYY-MM-DD")
      .optional()
      .describe("A date (YYYY-MM-DD): returns its period in every set."),
    set: z
      .string()
      .min(1)
      .max(63)
      .optional()
      .describe("A set key, e.g. `fiscal_year`, `calendar_quarter`."),
    period: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe('A period name in that set, e.g. "FY2027 Q2".'),
  })
  .strict()
  .refine((i) => !!i.date || (!!i.set && !!i.period), {
    message: "Give a date, or a set and a period",
  });

/**
 * #1350: resolves the organization's named periods. Read-only: it never
 * changes a period set.
 */
export class PeriodLookupTool extends Tool<typeof PeriodLookupInputSchema> {
  slug = "period_lookup";
  name = "Period Lookup";
  description =
    "Resolve the organization's periods. With `date`: the period containing it in every set. With `set` and `period`: that period's start and end dates (inclusive). `fiscal_year` is the organization's fiscal year. A miss returns `error`, `known` names to retry with, and `inSets`: the sets that hold that period name; retry with one of them.";

  get schema() {
    return PeriodLookupInputSchema;
  }

  build(organizationId: string) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        if (input.date) {
          return {
            date: input.date,
            periods: await PeriodSetService.resolveDate(
              organizationId,
              input.date
            ),
          };
        }
        return PeriodSetService.lookup(
          organizationId,
          input.set!,
          input.period!,
          await orgLocalDate(organizationId)
        );
      },
    });
  }
}
