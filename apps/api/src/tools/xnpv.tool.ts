import { z } from "zod";
import { tool } from "ai";

import { AnalyticsService } from "../services/analytics.service.js";
import { Tool } from "../types/tools.js";

const InputSchema = z.object({
  rate: z.number().describe("Annual discount rate as a decimal (0.10 = 10%)."),
  cashFlows: z
    .array(
      z.object({
        date: z.string().describe("Date, YYYY-MM-DD."),
        amount: z.number().describe("Amount; an investment is negative."),
      })
    )
    .min(2)
    .describe(
      "Dated cash flows in any order; the earliest date is the anchor."
    ),
});

export class XnpvTool extends Tool<typeof InputSchema> {
  slug = "xnpv";
  name = "XNPV";
  description =
    "Net present value over irregular-date cashflows (Excel XNPV semantics).";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const validated = this.validate(input);
        return AnalyticsService.xnpv(validated);
      },
    });
  }
}
