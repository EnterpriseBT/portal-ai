import { z } from "zod";
import { tool } from "ai";

import { AnalyticsService } from "../services/analytics.service.js";
import { Tool } from "../types/tools.js";

const InputSchema = z.object({
  cost: z.number().positive().describe("Initial cost of the asset."),
  salvage: z.number().nonnegative().describe("Salvage value at end of life."),
  life: z.number().int().positive().describe("Useful life in periods."),
  method: z
    .enum(["straight_line", "declining_balance", "double_declining_balance"])
    .describe(
      "Declining methods apply factor/life to the current book value, never below salvage."
    ),
  period: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "A 1-indexed period to return alone. Omit for the full schedule."
    ),
  factor: z
    .number()
    .positive()
    .optional()
    .describe("Declining-balance factor (default 1, or 2 for double)."),
});

export class DepreciationTool extends Tool<typeof InputSchema> {
  slug = "depreciation";
  name = "Depreciation";
  description =
    "Compute a depreciation schedule (or a single period) using straight-line, " +
    "declining-balance, or double-declining-balance.";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const validated = this.validate(input);
        return AnalyticsService.depreciation(validated);
      },
    });
  }
}
