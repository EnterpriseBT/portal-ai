import { z } from "zod";

import type { ColumnDataType } from "../models/column-definition.model.js";

// ── Constants ───────────────────────────────────────────────────────

/** Maximum nesting depth for filter groups (prevents abuse). */
export const MAX_FILTER_DEPTH = 4;

/** Maximum total conditions across the entire filter expression. */
export const MAX_CONDITIONS = 20;

// ── Filter operator ─────────────────────────────────────────────────

export const FilterOperatorEnum = z.enum([
  "eq",
  "neq",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "gt",
  "gte",
  "lt",
  "lte",
  "between",
  "in",
  "not_in",
  "is_empty",
  "is_not_empty",
]);

export type FilterOperator = z.infer<typeof FilterOperatorEnum>;

// ── Operators by column data type ───────────────────────────────────

export const OPERATORS_BY_COLUMN_TYPE: Record<
  ColumnDataType,
  FilterOperator[]
> = {
  string: [
    "eq",
    "neq",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "is_empty",
    "is_not_empty",
  ],
  number: [
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "is_empty",
    "is_not_empty",
  ],
  boolean: ["eq", "neq"],
  date: [
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "is_empty",
    "is_not_empty",
  ],
  datetime: [
    "eq",
    "neq",
    "gt",
    "gte",
    "lt",
    "lte",
    "between",
    "is_empty",
    "is_not_empty",
  ],
  enum: ["eq", "neq", "in", "not_in", "is_empty", "is_not_empty"],
  array: ["contains", "not_contains", "is_empty", "is_not_empty"],
  json: ["is_empty", "is_not_empty"],
  reference: ["eq", "neq", "is_empty", "is_not_empty"],
  "reference-array": ["contains", "not_contains", "is_empty", "is_not_empty"],
  // #316: geometry is opaque to the data-table filter — spatial predicates
  // (ST_Contains, ST_DWithin, …) run through agent SQL, not this contract —
  // so only null-presence checks apply, as with json.
  geometry: ["is_empty", "is_not_empty"],
};

// ── Compile-time exhaustiveness check ───────────────────────────────
// Ensures every ColumnDataType is covered in the operator map.
const _exhaustiveCheck: Record<ColumnDataType, FilterOperator[]> =
  OPERATORS_BY_COLUMN_TYPE;
void _exhaustiveCheck;

// ── Filter condition schema ─────────────────────────────────────────

export const FilterConditionSchema = z.object({
  field: z.string().min(1),
  operator: FilterOperatorEnum,
  value: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
    z.null(),
  ]),
});

export type FilterCondition = z.infer<typeof FilterConditionSchema>;

// ── Filter group schema (recursive) ─────────────────────────────────

export const FilterCombinatorEnum = z.enum(["and", "or"]);

export type FilterCombinator = z.infer<typeof FilterCombinatorEnum>;

export type FilterGroup = {
  combinator: FilterCombinator;
  conditions: (FilterCondition | FilterGroup)[];
};

export const FilterGroupSchema: z.ZodType<FilterGroup> = z.lazy(() =>
  z.object({
    combinator: FilterCombinatorEnum,
    conditions: z
      .array(z.union([FilterConditionSchema, FilterGroupSchema]))
      .min(1),
  })
);

// ── Filter expression (top-level) ───────────────────────────────────

export const FilterExpressionSchema = FilterGroupSchema;

export type FilterExpression = FilterGroup;

// ── Validation helpers ──────────────────────────────────────────────

/**
 * Counts total leaf conditions in a filter expression (recursive).
 */
export function countConditions(expression: FilterGroup): number {
  let count = 0;
  for (const item of expression.conditions) {
    if ("combinator" in item) {
      count += countConditions(item);
    } else {
      count += 1;
    }
  }
  return count;
}

/**
 * Every field a filter expression names, anywhere in its tree (#802) — so a
 * caller can tell whether a stored filter depends on a column before that
 * column is removed.
 */
export function collectFilterFields(expression: FilterGroup): Set<string> {
  const fields = new Set<string>();
  for (const item of expression.conditions) {
    if ("combinator" in item) {
      for (const field of collectFilterFields(item)) fields.add(field);
    } else {
      fields.add(item.field);
    }
  }
  return fields;
}

/**
 * #644: every column key a view's row filter names, whichever mode it is in:
 * a `FilterGroup`'s fields, or the keys its SQL filter references (extracted
 * by the validator when the filter was written).
 */
export function collectViewFilterFields(view: {
  filter: FilterGroup | null;
  filterSqlKeys?: readonly string[] | null;
}): Set<string> {
  return view.filter
    ? collectFilterFields(view.filter)
    : new Set(view.filterSqlKeys ?? []);
}

/**
 * Returns the maximum nesting depth of a filter expression.
 * A flat group has depth 1.
 */
export function measureDepth(expression: FilterGroup): number {
  let maxChildDepth = 0;
  for (const item of expression.conditions) {
    if ("combinator" in item) {
      maxChildDepth = Math.max(maxChildDepth, measureDepth(item));
    }
  }
  return 1 + maxChildDepth;
}

/**
 * Validates a filter expression against depth and condition count limits.
 * Returns an error message string or null if valid.
 */
export function validateFilterLimits(expression: FilterGroup): string | null {
  const depth = measureDepth(expression);
  if (depth > MAX_FILTER_DEPTH) {
    return `Filter nesting depth ${depth} exceeds maximum of ${MAX_FILTER_DEPTH}`;
  }
  const conditions = countConditions(expression);
  if (conditions > MAX_CONDITIONS) {
    return `Filter condition count ${conditions} exceeds maximum of ${MAX_CONDITIONS}`;
  }
  return null;
}

/**
 * Validates that all filter operators are compatible with their field's column type.
 * Returns an array of error messages (empty if valid).
 */
/**
 * `YYYY-MM-DD`, then optionally a time (after `T` or a space), seconds and
 * an offset (`Z`, `+00`, `+0000` or `+00:00`).
 */
const ISO_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

function isRealDate(value: string): boolean {
  const m = ISO_DATE_TIME.exec(value);
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  // setUTCFullYear, not Date.UTC: Date.UTC reads years 0-99 as 1900-1999,
  // which refused 0020-03-01, a date Postgres reads.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return false;
  }
  if (m[4] === undefined) return true;
  return (
    Number(m[4]) <= 23 &&
    Number(m[5]) <= 59 &&
    (m[6] === undefined || Number(m[6]) <= 59)
  );
}

/**
 * Whether a date or date-time filter value names a real date (#1398):
 * `YYYY-MM-DD`, optionally with a time and offset, on either column type, as
 * the query layer casts it (a time on a `date` column is cast away). A
 * between range is checked end by end, whether an array or one `"lo,hi"`
 * string, as the query layer splits it. Returns null when the value fits, or
 * the reason it doesn't. An empty or missing value is refused too: it can't
 * be compared to a date (is_empty / is_not_empty carry none and aren't
 * checked). Other column types are never refused here.
 */
export function filterDateValueError(
  colType: ColumnDataType,
  value: FilterCondition["value"],
  operator?: FilterOperator
): string | null {
  if (colType !== "date" && colType !== "datetime") return null;
  const values = Array.isArray(value)
    ? value
    : operator === "between" && typeof value === "string"
      ? value.split(",").map((part) => part.trim())
      : [value];
  // Every value must be a date: an empty, null or missing one reached the
  // query layer as '' and failed the cast with a 500 (#1398 smoke).
  // A list belongs only to between: under another operator the query layer
  // cast "lo,hi" as one date, a 500 (#1398 adversarial).
  const bad =
    (operator !== undefined &&
      operator !== "between" &&
      Array.isArray(value)) ||
    (operator === "between" && values.length < 2) ||
    values.some((v) => typeof v !== "string" || !isRealDate(v));
  if (!bad) return null;
  return colType === "datetime"
    ? "is not a valid date and time"
    : "is not a valid date";
}

export function validateOperatorTypeCompat(
  expression: FilterGroup,
  columnTypes: Record<string, ColumnDataType>
): string[] {
  const errors: string[] = [];

  function walk(group: FilterGroup): void {
    for (const item of group.conditions) {
      if ("combinator" in item) {
        walk(item);
      } else {
        // Own keys only: a plain-object lookup also finds inherited members
        // (`constructor`, `__proto__`, `toString`), which then threw instead of
        // being refused as an unknown field (#678).
        const colType = Object.prototype.hasOwnProperty.call(
          columnTypes,
          item.field
        )
          ? columnTypes[item.field]
          : undefined;
        if (!colType) {
          errors.push(`Unknown field: "${item.field}"`);
          continue;
        }
        const allowed = OPERATORS_BY_COLUMN_TYPE[colType];
        if (!allowed.includes(item.operator)) {
          errors.push(
            `Operator "${item.operator}" is not valid for field "${item.field}" of type "${colType}"`
          );
        }
        const needsValue =
          item.operator !== "is_empty" && item.operator !== "is_not_empty";
        const valueError = needsValue
          ? filterDateValueError(colType, item.value, item.operator)
          : null;
        if (valueError) {
          errors.push(`Value for field "${item.field}" ${valueError}`);
        }
      }
    }
  }

  walk(expression);
  return errors;
}
