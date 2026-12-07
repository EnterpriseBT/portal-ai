import { z } from "zod";
import { tool } from "ai";

import { AnalyticsService } from "../services/analytics.service.js";
import { Tool } from "../types/tools.js";

const InputSchema = z.object({
  op: z
    .enum(["price", "ytm", "duration", "convexity"])
    .describe("What to compute: ytm needs `price`, the rest need `yield`."),
  face: z.number().positive().describe("Face value (often 100 or 1000)."),
  couponRate: z
    .number()
    .nonnegative()
    .describe("Annual coupon rate as a decimal; 0 for a zero-coupon bond."),
  maturity: z.number().positive().describe("Years to maturity."),
  frequency: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Coupons per year (default 2)."),
  yield: z.number().optional().describe("Annual yield as a decimal."),
  price: z.number().positive().optional().describe("Current price."),
  guess: z
    .number()
    .optional()
    .describe("Solver starting yield for ytm (default 0.05)."),
});

export class BondMathTool extends Tool<typeof InputSchema> {
  slug = "bond_math";
  name = "Bond Math";
  description =
    "Fixed-coupon bullet bond price, yield-to-maturity, Macaulay and modified duration, and convexity. " +
    "No callable, floating-rate or inflation-linked features, and no day-count conventions.";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const validated = this.validate(input);
        return AnalyticsService.bondMath(validated);
      },
    });
  }
}
