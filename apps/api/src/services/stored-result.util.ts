/**
 * #1038: what a portal message keeps of a result. Rows are never stored:
 *
 * - A table, chart or map block keeps the recipe that re-runs it (its
 *   `pipeline`) and what it showed (columns, program, spec, title). The
 *   widget re-runs the recipe as its reader, so a reader who lost access to
 *   the data behind it sees "no longer available", never a stored copy.
 * - A block with no recipe isn't kept: it becomes `{ notKept, columns,
 *   rowCount }` (`NotKeptContentSchema`). #1321: except a table with a
 *   staged handle and no query to re-run (a custom tool's large result, or
 *   `technical_indicator` over one), which keeps the handle's id, schema and
 *   counts, no rows. Only the user who ran it can read the handle, until it
 *   expires.
 * - A raw `tool-result` (the model's history) keeps a row result's columns,
 *   count, query and handle id, not its rows. A bare array counts as rows
 *   only when every element is an object (a custom tool may return its data
 *   that way); a list of ids or names passes through, as do other results.
 *
 * Applied where a message is persisted (`handleToolResult`) and where one is
 * served (`getPortal`, `replayTurn`), so a message stored before this change
 * never leaves the API with rows either. Every function is idempotent.
 */

import { HANDLE_ROW_CAP } from "@portalai/core/constants";
import { VizPipelineSchema } from "@portalai/core/contracts";

/** The display blocks that draw rows. The migration (0136) names them too. */
export const RESULT_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "data-table",
  "d3",
  "geo",
]);

/** Content keys that hold row values (or a handle to them). */
const ROW_KEYS = new Set(["rows", "samplePeek", "sample", "queryHandle"]);

type Row = Record<string, unknown>;

/** A tool result's stored form: its shape, not its values. */
export interface StoredResultSummary {
  rowsNotKept: true;
  columns: string[];
  rowCount: number;
  sql?: string;
  /** The staged handle's id: not data. Its reads re-check access (#1038). */
  queryHandle?: string;
  /** #1267: the saved copy stopped at `HANDLE_ROW_CAP`; set only when so. */
  truncated?: true;
  /** #1267: the true total the query matched, kept with `truncated`. */
  matchedCount?: number;
  matchedCountExact?: boolean;
}

/** #1267: a capped result's cap and true total, copied from its envelope. */
function cappedOf(content: Record<string, unknown>) {
  if (content.truncated !== true) return {};
  return {
    truncated: true as const,
    ...(typeof content.matchedCount === "number"
      ? { matchedCount: content.matchedCount }
      : {}),
    ...(typeof content.matchedCountExact === "boolean"
      ? { matchedCountExact: content.matchedCountExact }
      : {}),
  };
}

const formatCount = (n: number) => n.toLocaleString("en-US");

/** How many rows a summary says the result holds. */
/**
 * #1267: a capped result's saved rows and its total as the model is told
 * them, live and in replayed history alike. A cut handle's rowCount is the
 * saved count plus one, so it is never the number to state.
 */
export function cappedCounts(result: {
  rowCount: number;
  matchedCount?: number | null;
  matchedCountExact?: boolean | null;
}): { saved: number; savedText: string; totalText: string } {
  const saved = Math.min(result.rowCount, HANDLE_ROW_CAP);
  const matched = result.matchedCount;
  // An inexact total no larger than rowCount is only the "one past the cap"
  // lower bound, which says no more than "more than <saved>".
  const known =
    matched != null &&
    (result.matchedCountExact ? matched > saved : matched > result.rowCount);
  const totalText = known
    ? `${result.matchedCountExact ? "" : "at least "}${formatCount(matched)}`
    : `more than ${formatCount(saved)}`;
  return { saved, savedText: formatCount(saved), totalText };
}

function rowsPhrase(summary: StoredResultSummary): string {
  if (!summary.truncated) return `${summary.rowCount} rows`;
  const { savedText, totalText } = cappedCounts(summary);
  return `the first ${savedText} of ${totalText} rows (capped; compute figures in SQL over the whole result)`;
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value != null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function rowsOf(content: Record<string, unknown>): Row[] | null {
  if (Array.isArray(content.rows)) return content.rows as Row[];
  if (Array.isArray(content.sample)) return content.sample as Row[];
  return null;
}

/** The columns a result showed: declared, else its schema's, else its rows'. */
function columnsOf(content: Record<string, unknown>): string[] {
  if (Array.isArray(content.columns)) return content.columns as string[];
  if (Array.isArray(content.schema)) {
    return (content.schema as Array<{ name?: unknown }>)
      .map((c) => c?.name)
      .filter((n): n is string => typeof n === "string");
  }
  const rows = rowsOf(content) ?? (content.samplePeek as Row[] | undefined);
  const first = Array.isArray(rows) ? rows[0] : undefined;
  return first != null && typeof first === "object" ? Object.keys(first) : [];
}

function rowCountOf(content: Record<string, unknown>): number {
  if (typeof content.rowCount === "number") return content.rowCount;
  return rowsOf(content)?.length ?? 0;
}

function withoutRows(
  content: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(content).filter(([key]) => !ROW_KEYS.has(key))
  );
}

/** The persisted form of a `data-table` / `d3` / `geo` block's content. */
export function toStoredBlockContent(
  type: string,
  content: unknown
): Record<string, unknown> {
  const obj = asObject(content) ?? {};
  if (obj.notKept === true) return obj;
  if (VizPipelineSchema.safeParse(obj.pipeline).success) {
    return withoutRows(obj);
  }
  // #1321: a table with no query to re-run (a custom tool's staged result)
  // keeps its handle's id, schema and counts, never rows. The table reads the
  // handle, whose reads re-check its org and user, until it expires.
  if (type === "data-table" && typeof obj.queryHandle === "string") {
    return {
      type,
      queryHandle: obj.queryHandle,
      rowCount: rowCountOf(obj),
      ...(typeof obj.matchedCount === "number"
        ? { matchedCount: obj.matchedCount }
        : {}),
      ...(typeof obj.matchedCountExact === "boolean"
        ? { matchedCountExact: obj.matchedCountExact }
        : {}),
      schema: Array.isArray(obj.schema) ? obj.schema : [],
      truncated: obj.truncated === true,
      samplePeek: [],
      sql: null,
    };
  }
  return {
    type,
    notKept: true,
    columns: columnsOf(obj),
    rowCount: rowCountOf(obj),
  };
}

export function isStoredResultSummary(
  content: unknown
): content is StoredResultSummary {
  return asObject(content)?.rowsNotKept === true;
}

function isRowArray(content: unknown): content is Row[] {
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every((item) => asObject(item) != null)
  );
}

/** The persisted form of a raw tool result: a row result's shape only. */
export function toStoredToolResult(content: unknown): unknown {
  if (isRowArray(content)) {
    return {
      rowsNotKept: true,
      columns: Object.keys(content[0]),
      rowCount: content.length,
    } satisfies StoredResultSummary;
  }
  const obj = asObject(content);
  if (obj == null || isStoredResultSummary(obj)) return content;
  const hasRows = rowsOf(obj) != null || typeof obj.queryHandle === "string";
  if (!hasRows) return content;
  const pipelineSql = asObject(obj.pipeline)?.sql;
  const sql =
    typeof pipelineSql === "string"
      ? pipelineSql
      : typeof obj.sql === "string"
        ? obj.sql
        : undefined;
  return {
    rowsNotKept: true,
    columns: columnsOf(obj),
    rowCount: rowCountOf(obj),
    ...(sql ? { sql } : {}),
    ...(typeof obj.queryHandle === "string"
      ? { queryHandle: obj.queryHandle }
      : {}),
    ...cappedOf(obj),
  } satisfies StoredResultSummary;
}

/** How the model's history names an earlier row result (no values). */
export function describeStoredResult(
  toolName: string,
  summary: StoredResultSummary
): string {
  const reuse = summary.queryHandle
    ? `pass its queryHandle ${summary.queryHandle} while it's still live, or `
    : "";
  return (
    `[Previous ${toolName} result: ${rowsPhrase(summary)}, ` +
    `columns: [${summary.columns.join(", ")}]. ` +
    `Its rows aren't kept; ${reuse}re-run the query to see values.]`
  );
}

/** A stored message with every result block and tool result stripped. */
export function stripStoredMessage<M extends { blocks: unknown }>(
  message: M
): M {
  if (!Array.isArray(message.blocks)) return message;
  const blocks = (message.blocks as Array<Record<string, unknown>>).map(
    (block) => {
      if (block == null || typeof block !== "object") return block;
      const type = block.type as string;
      if (RESULT_BLOCK_TYPES.has(type)) {
        return { ...block, content: toStoredBlockContent(type, block.content) };
      }
      if (type === "tool-result") {
        return { ...block, content: toStoredToolResult(block.content) };
      }
      return block;
    }
  );
  return { ...message, blocks };
}
