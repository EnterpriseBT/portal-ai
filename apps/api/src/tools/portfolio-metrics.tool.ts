import { z } from "zod";
import { tool } from "ai";

import { AnalyticsService } from "../services/analytics.service.js";
import { Tool } from "../types/tools.js";
import { withComputeInput } from "./compute-input.util.js";
import { resolveRecordStream } from "./record-source.js";

// `withComputeInput` supplies the PRIMARY data source (queryHandle / rows)
// for the portfolio's returns. The optional benchmark is a SECOND dataset,
// so it gets its own optional source fields resolved separately.
const InputSchema = withComputeInput({
  returnColumn: z
    .string()
    .describe("Per-period returns as decimals, 0.01 = 1% (a key in the rows)."),
  dateColumn: z
    .string()
    .optional()
    .describe(
      "Orders the returns: total return and max drawdown depend on order. Needed to stream past 100k rows; without it the series keeps its order and is capped in memory."
    ),
  benchmarkDateColumn: z
    .string()
    .optional()
    .describe(
      "Orders the benchmark, aligned by position with the returns. Needed to stream a benchmark past 100k rows."
    ),
  benchmarkQueryHandle: z
    .string()
    .optional()
    .describe("Benchmark returns; adds the benchmark-relative metrics."),
  benchmarkRows: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe("Inline benchmark rows, instead of benchmarkQueryHandle."),
  benchmarkReturnColumn: z
    .string()
    .optional()
    .describe("The benchmark's return column. Required with a benchmark."),
  riskFreeRate: z
    .number()
    .optional()
    .describe("Per-period risk-free rate for Sortino and alpha (default 0)."),
  periodicity: z
    .enum(["daily", "weekly", "monthly", "quarterly", "annual"])
    .optional()
    .describe(
      "Annualizes CAGR, alpha, Sortino, tracking error and information ratio. Omit for per-period values."
    ),
});

export class PortfolioMetricsTool extends Tool<typeof InputSchema> {
  slug = "portfolio_metrics";
  name = "Portfolio Metrics";
  description =
    "Portfolio performance over a returns series (a `queryHandle` from sql_query, or inline `rows`): " +
    "total return, CAGR, Sortino, Calmar and max drawdown; with a benchmark, also beta, alpha, " +
    "information ratio, tracking error and up/down capture.";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const { queryHandle, rows, ...params } = this.validate(input);

        const hasBenchmark =
          params.benchmarkQueryHandle != null || params.benchmarkRows != null;
        if (hasBenchmark && !params.benchmarkReturnColumn) {
          throw new Error(
            "benchmarkReturnColumn is required when a benchmark source is supplied"
          );
        }

        // Streaming reduce (#152): fold over the returns in `dateColumn`
        // order. The cursor delivers any N a batch at a time; small
        // inline/≤cap sources resolve to a single ordered batch — same fold.
        // Total return and max drawdown are order-sensitive, so the order
        // matters; the other metrics are order-independent.
        const returnStream = resolveRecordStream(
          { queryHandle, rows },
          { mode: "streaming" },
          { orderBy: params.dateColumn }
        );
        const benchmarkStream = hasBenchmark
          ? resolveRecordStream(
              {
                queryHandle: params.benchmarkQueryHandle,
                rows: params.benchmarkRows,
              },
              { mode: "streaming" },
              { orderBy: params.benchmarkDateColumn }
            )
          : undefined;

        return AnalyticsService.portfolioMetricsFromStream(
          returnStream,
          benchmarkStream,
          {
            returnColumn: params.returnColumn,
            benchmarkReturnColumn: params.benchmarkReturnColumn,
            riskFreeRate: params.riskFreeRate,
            periodicity: params.periodicity,
          }
        );
      },
    });
  }
}
