import { HANDLE_ROW_CAP } from "@portalai/core/constants";

/**
 * #1267: how a result past the saved copy's cap reaches the agent, said once
 * and shared by the four tools that can return one (`sql_query`,
 * `display_entity_records`, `visualize_d3`, `visualize_map`). The total to
 * state is `matchedCount`, and a figure comes from SQL over the whole result,
 * never from the rows it was handed.
 */
export const CAPPED_RESULT_RULE =
  `A result over ${HANDLE_ROW_CAP.toLocaleString("en-US")} rows comes back \`truncated\` with its true \`matchedCount\`; ` +
  "never compute a figure from the returned rows: count, sum or average in SQL over the whole result.";
