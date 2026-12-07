import { z } from "zod";
import { tool } from "ai";

import { COMPUTE_MAX_ROWS } from "@portalai/core/constants";

import { AnalyticsService } from "../services/analytics.service.js";
import { PortalSqlHandleService } from "../services/portal-sql-handle.service.js";
import { Tool } from "../types/tools.js";
import {
  withComputeInput,
  resolveComputeRecords,
} from "./compute-input.util.js";
import { resolveRecordStream } from "./record-source.js";

const InputSchema = withComputeInput({
  x: z
    .string()
    .optional()
    .describe("One independent-variable column, or use `xColumns`."),
  xColumns: z
    .array(z.string())
    .optional()
    .describe("Independent-variable columns (multivariate)."),
  y: z
    .string()
    .describe("Binary outcome column: 0 or 1 (booleans are coerced)."),
  maxIterations: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum IRLS iterations (default 100)."),
});

export class LogisticRegressionTool extends Tool<typeof InputSchema> {
  slug = "logistic_regression";
  name = "Logistic Regression";
  description =
    "Binary logistic regression over a `queryHandle` from sql_query (or inline `rows`). " +
    "Small data gets an exact IRLS fit with coefficients, per-row probabilities, log-loss, accuracy and iterations; a large handle uses online SGD and returns coefficients with prequential log-loss and accuracy, without per-row probabilities.";

  get schema() {
    return InputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const { queryHandle, rows, ...params } = this.validate(input);

        // Decide exact IRLS vs streaming SGD by source N (#153). Small N (and
        // inline rows) gets the exact fit with per-row probabilities; a large
        // handle folds online with bounded memory (the coefficient vector).
        const sourceCount =
          rows != null
            ? rows.length
            : (await PortalSqlHandleService.getMeta(queryHandle!)).rowCount;

        if (queryHandle == null || sourceCount <= COMPUTE_MAX_ROWS) {
          const records = await resolveComputeRecords({ queryHandle, rows });
          return AnalyticsService.logisticRegression({
            records,
            x: params.x,
            xColumns: params.xColumns,
            y: params.y,
            maxIterations: params.maxIterations,
          });
        }

        // Streaming SGD — order by the outcome column for a stable cursor
        // keyset (the fit is order-tolerant).
        const stream = resolveRecordStream(
          { queryHandle },
          { mode: "streaming" },
          { orderBy: params.y }
        );
        return AnalyticsService.logisticRegressionFromStream(stream, {
          x: params.x,
          xColumns: params.xColumns,
          y: params.y,
        });
      },
    });
  }
}
