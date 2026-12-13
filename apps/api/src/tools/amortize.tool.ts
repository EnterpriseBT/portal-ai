import { z } from "zod";
import { tool } from "ai";

import { AnalyticsService } from "../services/analytics.service.js";
import { Tool } from "../types/tools.js";

const InputSchema = z.object({
  principal: z.number().positive().describe("Loan principal amount"),
  annualRate: z
    .number()
    .nonnegative()
    .describe("Annual rate as a decimal (0.06 = 6%)"),
  periods: z
    .number()
    .int()
    .positive()
    .describe(
      "Payment periods at `compounding` (360 for a 30-year monthly mortgage)"
    ),
  compounding: z
    .enum(["weekly", "biweekly", "monthly", "quarterly", "annual"])
    .optional()
    .describe("Payment frequency (default 'monthly')."),
  extraPayment: z
    .number()
    .nonnegative()
    .optional()
    .describe(
      "Extra principal paid each period (default 0); the schedule may end early."
    ),
});

export class AmortizeTool extends Tool<typeof InputSchema> {
  slug = "amortize";
  name = "Amortize";
  description =
    "Loan amortization schedule: payment, principal, interest and balance per period, with optional extra principal.";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const { principal, annualRate, periods, compounding, extraPayment } =
          this.validate(input);
        return AnalyticsService.amortize({
          principal,
          annualRate,
          periods,
          compounding,
          extraPayment,
        });
      },
    });
  }
}
