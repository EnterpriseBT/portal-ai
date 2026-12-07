import { z } from "zod";
import { tool } from "ai";

import { AnalyticsService } from "../services/analytics.service.js";
import { Tool } from "../types/tools.js";
import { withComputeInput } from "./compute-input.util.js";
import { resolveRecordStream } from "./record-source.js";

const InputSchema = withComputeInput({
  dateColumn: z.string().describe("Date column (a key in the rows)"),
  valueColumn: z.string().describe("Numeric value column (a key in the rows)"),
  horizon: z.number().int().positive().describe("Future periods to forecast."),
  seasonalPeriod: z
    .number()
    .int()
    .min(2)
    .optional()
    .describe(
      "Seasonal cycle length (12 for monthly with yearly seasonality, 7 for daily with weekly). Required with seasonality."
    ),
  seasonality: z
    .enum(["none", "additive", "multiplicative"])
    .optional()
    .describe("Default 'none'. 'multiplicative' needs positive values."),
  trend: z
    .enum(["none", "additive"])
    .optional()
    .describe("Default 'additive'."),
  alpha: z
    .number()
    .gt(0)
    .lt(1)
    .optional()
    .describe("Level smoothing (default 0.5)."),
  beta: z
    .number()
    .gt(0)
    .lt(1)
    .optional()
    .describe("Trend smoothing (default 0.1)."),
  gamma: z
    .number()
    .gt(0)
    .lt(1)
    .optional()
    .describe("Seasonal smoothing (default 0.1)."),
  confidence: z
    .number()
    .gt(0)
    .lt(1)
    .optional()
    .describe(
      "Prediction-interval level (default 0.95), from Gaussian residuals widening with the square root of the step."
    ),
});

export class ForecastTool extends Tool<typeof InputSchema> {
  slug = "forecast";
  name = "Forecast";
  description =
    "Holt-Winters exponential smoothing forecast over a `queryHandle` from sql_query (or inline `rows`): multi-step point forecasts, prediction intervals and MAPE. " +
    "It streams in one ordered pass, so any row count works. Smoothing parameters aren't auto-optimized.";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const { queryHandle, rows, ...rest } = this.validate(input);
        // Streaming reduce (#129): fold over the source in `dateColumn` order.
        // The cursor delivers any N a batch at a time; small inline/≤cap
        // sources resolve to a single ordered batch — same fold either way.
        const stream = resolveRecordStream(
          { queryHandle, rows },
          { mode: "streaming" },
          { orderBy: rest.dateColumn }
        );
        return AnalyticsService.forecastFromStream(stream, rest);
      },
    });
  }
}
