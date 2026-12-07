import { z } from "zod";
import { tool } from "ai";

import { AnalyticsService } from "../services/analytics.service.js";
import { Tool } from "../types/tools.js";

const InputSchema = z.object({
  op: z
    .enum(["pv", "fv", "pmt", "rate", "nper"])
    .describe("The quantity to solve for; give the others."),
  rate: z
    .number()
    .optional()
    .describe(
      "Per-period rate as a decimal (0.005 = 0.5%). Not for op = rate."
    ),
  nper: z.number().optional().describe("Number of periods. Not for op = nper."),
  pmt: z
    .number()
    .optional()
    .describe("Periodic payment, negative for an outflow. Not for op = pmt."),
  pv: z.number().optional().describe("Present value. Not for op = pv."),
  fv: z
    .number()
    .optional()
    .describe("Future value (default 0). Required for op = rate."),
  guess: z
    .number()
    .optional()
    .describe("Solver starting rate for op = rate (default 0.1)."),
});

export class TvmTool extends Tool<typeof InputSchema> {
  slug = "tvm";
  name = "TVM";
  description =
    "Time-value-of-money. Solve for present value, future value, payment, " +
    "rate, or number of periods given the other inputs.";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const validated = this.validate(input);
        return AnalyticsService.tvm(validated);
      },
    });
  }
}
