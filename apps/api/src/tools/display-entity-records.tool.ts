import { z } from "zod";
import { tool } from "ai";
import { TABLE_DISPLAY_ROW_LIMIT } from "@portalai/core/constants";

import { PortalSqlHandleService } from "../services/portal-sql-handle.service.js";
import { Tool } from "../types/tools.js";

const InputSchema = z.object({
  entityKey: z.string().describe("The entity's table key (e.g. 'parcels')."),
  columns: z
    .array(z.string())
    .optional()
    .describe(
      "Wide-column names (`c_<normalized_key>`) to show, only when the user asked for fewer columns. Omit for every column."
    ),
});

/**
 * `display_entity_records` — the unambiguous render-this-entity-as-a-
 * table tool. Always goes through the handle path (no inline branch),
 * so the agent has no row-count question to optimize against. Use this
 * for any user "show / display / list" request; `sql_query` stays
 * available for analytical queries (filters, joins, aggregations).
 *
 * Rationale: five rounds of prompt iteration on `sql_query` couldn't
 * stop the agent from issuing defensive LIMIT / OFFSET against a
 * "show all" request. This tool removes the decision: there is no
 * SQL surface to add a LIMIT to, no inline path to optimize for, and
 * no row-count gate.
 */
export class DisplayEntityRecordsTool extends Tool<typeof InputSchema> {
  slug = "display_entity_records";
  name = "Display Entity Records";
  description =
    `Render every record of an entity as one live table for the user. Use it whenever the user asks to show, display, list or see an entity, whatever its size: the rows stage through a query handle and the table hydrates itself, so don't paginate or sample. ` +
    `The table lists at most ${TABLE_DISPLAY_ROW_LIMIT.toLocaleString("en-US")} rows and says so; analysis still sees every row, so never claim the user can see them all, or state a total as the number listed. ` +
    `Returns \`{queryHandle, rowCount, schema, samplePeek}\`. Acknowledge the count in one sentence ('Found 5,402 parcels.', or 'Found 10,254 asteroids; the table lists the first ${TABLE_DISPLAY_ROW_LIMIT.toLocaleString("en-US")}.' over the limit), then stop. ` +
    `Don't place the widget ('below', 'above'). For filters, joins, aggregations or derived columns, use \`sql_query\`.`;

  get schema() {
    return InputSchema;
  }

  build(stationId: string, organizationId: string, userId: string) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const { entityKey, columns } = this.validate(input);

        const projection =
          columns && columns.length > 0
            ? columns.map((c) => `"${c.replace(/"/g, '""')}"`).join(", ")
            : "*";
        const safeTable = `"${entityKey.replace(/"/g, '""')}"`;
        const sql = `SELECT ${projection} FROM ${safeTable}`;

        const { envelope } = await PortalSqlHandleService.produce({
          stationId,
          organizationId,
          userId,
          sql,
        });

        // #1038: the pipeline is what a stored table re-runs as its reader,
        // so a revoked view stops serving it. Without one, refresh answered
        // 422 and the table fell back to its stored copy.
        return {
          type: "data-table",
          ...envelope,
          pipeline: { sql, stationId, organizationId },
        };
      },
    });
  }
}
