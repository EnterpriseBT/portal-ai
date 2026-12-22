/**
 * #1370: every function portal SQL may call, and the source of everything
 * that describes one. The API derives its SQL allowlist from this list, the
 * `function_lookup` tool and Help's Functions tab render it, and the formula
 * grammar (#1371) and editor (#1261) read it. Adding a function is an entry
 * here, plus its migration when the platform installs it.
 *
 * Two kinds of entry:
 * - A library entry (math, text, date, period, financial, statistical,
 *   ratio, schedule, logic): the functions people write by their
 *   spreadsheet names. Each carries its signature, unit rule, example and
 *   when it returns NULL, and Help lists it.
 * - A compact entry (`sql`, `spatial`): the rest of what Postgres and
 *   PostGIS allow, by name and one line. Lookup finds them; Help doesn't
 *   list them.
 *
 * Every name here is reserved: a custom formula or metric (#1372) can't take
 * one (`isReservedFunctionName`).
 */
import { z } from "zod";

export type FunctionFamily =
  | "math"
  | "text"
  | "date"
  | "period"
  | "financial"
  | "statistical"
  | "ratio"
  | "schedule"
  | "logic"
  | "sql"
  | "spatial";

/** The families Help lists, in display order. */
export const LIBRARY_FAMILIES = [
  "math",
  "text",
  "date",
  "period",
  "financial",
  "statistical",
  "ratio",
  "schedule",
  "logic",
] as const satisfies readonly FunctionFamily[];

export type LibraryFamily = (typeof LIBRARY_FAMILIES)[number];

/** A family's heading in Help's Functions tab. */
export const LIBRARY_FAMILY_LABELS: Record<LibraryFamily, string> = {
  math: "Math",
  text: "Text",
  date: "Dates",
  period: "Periods",
  financial: "Financial",
  statistical: "Statistics",
  ratio: "Ratios",
  schedule: "Schedules",
  logic: "Logic",
};

export type FunctionValueType =
  | "number"
  | "integer"
  | "string"
  | "boolean"
  | "date"
  | "datetime"
  | "number[]"
  | "date[]"
  | "any";

export interface FunctionParam {
  name: string;
  type: FunctionValueType;
  description: string;
  /** May be left out. Optional parameters follow the required ones. */
  optional?: true;
  /** The last parameter only: it repeats. */
  variadic?: true;
  /** The argument must be a string literal; today only a period-set key. */
  literal?: "period_set_key";
}

export type FunctionUnitRule =
  | { kind: "unitless" }
  /** The unit of argument `arg` (1-based). */
  | { kind: "same_as"; arg: number }
  /** A rate: the numerator argument's unit over the denominator's. */
  | { kind: "per"; numerator: number; denominator: number }
  /** A built-in unit, by its `BUILTIN_UNITS` key. */
  | { kind: "builtin"; key: string };

export type FunctionKind = "scalar" | "aggregate" | "window" | "table";

interface FunctionEntryBase {
  /** Display name, upper case: "PMT", "PERIOD_OF". */
  name: string;
  /** What SQL calls, lower case. */
  sqlName: string;
  family: FunctionFamily;
  /** "native": Postgres provides it. "platform": a #1370 migration installs it. */
  implementation: "native" | "platform";
  kind: FunctionKind;
  /** One line. */
  description: string;
  /** Other ways people ask for it: "loan payment", "debt service coverage". */
  aliases: readonly string[];
  /** Its result changes with the clock (TODAY, NOW); #1377 refuses it in
   *  stored computed columns. */
  volatile: boolean;
  /** The name the SQL parser reports when the grammar rewrites the call:
   *  `trim(x)` arrives as `btrim`. */
  parsedAs?: string;
  /** SQL syntax rather than a function call (COALESCE): the parser never
   *  reports it, so it isn't on the allowlist the gate checks names against. */
  construct?: true;
}

export interface LibraryFunction extends FunctionEntryBase {
  family: LibraryFamily;
  params: readonly FunctionParam[];
  minArity: number;
  /** null: the last parameter repeats. */
  maxArity: number | null;
  returns:
    | FunctionValueType
    | { table: readonly { name: string; type: FunctionValueType }[] };
  unit: FunctionUnitRule;
  /** A runnable SQL expression or query. */
  example: string;
  /** When it returns NULL; null when it never does. */
  nullWhen: string | null;
  /** #1370: an aggregate that also has a non-aggregate overload, shown as a
   *  call: `NPV(rate, ARRAY[…])`, `MIN(a, b, …)`. SQL syntax can't always
   *  tell the two apart, so aggregate detection (the implicit LIMIT, view
   *  filters) treats only an aggregate without one as always an aggregate. */
  scalarForm?: string;
}

export interface CompactFunction extends FunctionEntryBase {
  family: "sql" | "spatial";
  implementation: "native";
}

export type FunctionEntry = LibraryFunction | CompactFunction;

type LibraryInput = Omit<
  LibraryFunction,
  "minArity" | "maxArity" | "sqlName" | "aliases" | "volatile"
> & { aliases?: readonly string[]; volatile?: boolean };

/** A library entry, with its arity derived from its parameters. */
function lib(input: LibraryInput): LibraryFunction {
  const required = input.params.filter((p) => !p.optional).length;
  const variadic = input.params.some((p) => p.variadic);
  return {
    ...input,
    sqlName: input.name.toLowerCase(),
    aliases: input.aliases ?? [],
    volatile: input.volatile ?? false,
    minArity: required,
    maxArity: variadic ? null : input.params.length,
  };
}

const p = (
  name: string,
  type: FunctionValueType,
  description: string,
  extra: Partial<Pick<FunctionParam, "optional" | "variadic" | "literal">> = {}
): FunctionParam => ({ name, type, description, ...extra });

// ── Library: functions Postgres already provides ─────────────────────────

const NATIVE_LIBRARY: readonly LibraryFunction[] = [
  lib({
    name: "ROUND",
    family: "math",
    implementation: "native",
    kind: "scalar",
    description:
      "Rounds a number to a number of decimal places, halves away from zero.",
    params: [
      p("number", "number", "The number to round."),
      p("digits", "integer", "Decimal places to keep; 0 when left out.", {
        optional: true,
      }),
    ],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: "ROUND(2.345, 2)",
    nullWhen: null,
  }),
  lib({
    name: "CEILING",
    family: "math",
    implementation: "native",
    kind: "scalar",
    description: "The smallest whole number at or above a number.",
    aliases: ["round up"],
    params: [p("number", "number", "The number to round up.")],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: "CEILING(2.1)",
    nullWhen: null,
  }),
  lib({
    name: "FLOOR",
    family: "math",
    implementation: "native",
    kind: "scalar",
    description: "The largest whole number at or below a number.",
    aliases: ["round down"],
    params: [p("number", "number", "The number to round down.")],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: "FLOOR(2.9)",
    nullWhen: null,
  }),
  lib({
    name: "ABS",
    family: "math",
    implementation: "native",
    kind: "scalar",
    description: "A number without its sign.",
    aliases: ["absolute value"],
    params: [p("number", "number", "The number.")],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: "ABS(-4.5)",
    nullWhen: null,
  }),
  lib({
    name: "MOD",
    family: "math",
    implementation: "native",
    kind: "scalar",
    description:
      "The remainder after dividing one number by another. Dividing by zero is an error.",
    aliases: ["remainder", "modulo"],
    params: [
      p("number", "number", "The number to divide."),
      p("divisor", "number", "The number to divide by."),
    ],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: "MOD(10, 3)",
    nullWhen: null,
  }),
  lib({
    name: "POWER",
    family: "math",
    implementation: "native",
    kind: "scalar",
    description: "A number raised to a power.",
    aliases: ["exponent"],
    params: [
      p("number", "number", "The base."),
      p("power", "number", "The exponent."),
    ],
    returns: "number",
    unit: { kind: "unitless" },
    example: "POWER(1.05, 10)",
    nullWhen: null,
  }),
  lib({
    name: "CONCAT",
    family: "text",
    implementation: "native",
    kind: "scalar",
    description: "Joins values into one text value, skipping NULLs.",
    aliases: ["join text", "combine text"],
    params: [p("value", "any", "A value to join.", { variadic: true })],
    returns: "string",
    unit: { kind: "unitless" },
    example: "CONCAT(first_name, ' ', last_name)",
    nullWhen: null,
  }),
  lib({
    name: "LEFT",
    family: "text",
    implementation: "native",
    kind: "scalar",
    description: "The first characters of a text value.",
    params: [
      p("text", "string", "The text."),
      p("count", "integer", "How many characters to keep."),
    ],
    returns: "string",
    unit: { kind: "unitless" },
    example: "LEFT(postcode, 3)",
    nullWhen: null,
  }),
  lib({
    name: "RIGHT",
    family: "text",
    implementation: "native",
    kind: "scalar",
    description: "The last characters of a text value.",
    params: [
      p("text", "string", "The text."),
      p("count", "integer", "How many characters to keep."),
    ],
    returns: "string",
    unit: { kind: "unitless" },
    example: "RIGHT(account_number, 4)",
    nullWhen: null,
  }),
  lib({
    name: "UPPER",
    family: "text",
    implementation: "native",
    kind: "scalar",
    description: "A text value in upper case.",
    aliases: ["uppercase", "capitals"],
    params: [p("text", "string", "The text.")],
    returns: "string",
    unit: { kind: "unitless" },
    example: "UPPER(country_code)",
    nullWhen: null,
  }),
  lib({
    name: "TRIM",
    family: "text",
    implementation: "native",
    kind: "scalar",
    description:
      "Removes spaces (or the given characters) from both ends of a text value. Spaces inside are kept.",
    aliases: ["strip spaces"],
    parsedAs: "btrim",
    params: [
      p("text", "string", "The text."),
      p("characters", "string", "Characters to remove instead of spaces.", {
        optional: true,
      }),
    ],
    returns: "string",
    unit: { kind: "unitless" },
    example: "TRIM(name)",
    nullWhen: null,
  }),
  lib({
    name: "COALESCE",
    family: "logic",
    implementation: "native",
    kind: "scalar",
    construct: true,
    description: "The first of its values that isn't NULL.",
    aliases: ["first non-empty", "default value", "if null"],
    params: [
      p("value", "any", "A value to try, in order.", { variadic: true }),
    ],
    returns: "any",
    unit: { kind: "same_as", arg: 1 },
    example: "COALESCE(discount, 0)",
    nullWhen: "Every value is NULL.",
  }),
  lib({
    name: "NOW",
    family: "date",
    implementation: "native",
    kind: "scalar",
    volatile: true,
    description: "The current date and time, in the organization's time zone.",
    aliases: ["current time"],
    params: [],
    returns: "datetime",
    unit: { kind: "unitless" },
    example: "NOW()",
    nullWhen: null,
  }),
];

// ── Library: functions the platform installs (#1370 migrations) ─────────

const ratio = (
  name: string,
  description: string,
  value: [string, string],
  base: [string, string],
  aliases: readonly string[],
  unit: FunctionUnitRule = { kind: "unitless" }
): LibraryFunction =>
  lib({
    name,
    family: "ratio",
    implementation: "platform",
    kind: "scalar",
    description,
    aliases,
    params: [p(value[0], "number", value[1]), p(base[0], "number", base[1])],
    returns: "number",
    unit,
    example: `${name}(${value[0]}, ${base[0]})`,
    nullWhen: `${base[0]} is 0.`,
  });

const PLATFORM_LIBRARY: readonly LibraryFunction[] = [
  lib({
    name: "MIN",
    family: "math",
    implementation: "platform",
    kind: "aggregate",
    description:
      "With one argument, the smallest value across the rows; with two or more, the smallest of those values.",
    aliases: ["minimum", "smallest", "lesser of"],
    params: [
      p("value", "any", "A column, or the first value to compare."),
      p("more", "any", "Further values to compare.", {
        optional: true,
        variadic: true,
      }),
    ],
    returns: "any",
    unit: { kind: "same_as", arg: 1 },
    example: "MIN(amount)",
    scalarForm: "MIN(list_price, floor_price)",
    nullWhen: "Every value is NULL.",
  }),
  lib({
    name: "MAX",
    family: "math",
    implementation: "platform",
    kind: "aggregate",
    description:
      "With one argument, the largest value across the rows; with two or more, the largest of those values.",
    aliases: ["maximum", "largest", "greater of"],
    params: [
      p("value", "any", "A column, or the first value to compare."),
      p("more", "any", "Further values to compare.", {
        optional: true,
        variadic: true,
      }),
    ],
    returns: "any",
    unit: { kind: "same_as", arg: 1 },
    example: "MAX(amount)",
    scalarForm: "MAX(actual, 0)",
    nullWhen: "Every value is NULL.",
  }),
  lib({
    name: "SUBSTITUTE",
    family: "text",
    implementation: "platform",
    kind: "scalar",
    description: "Replaces every occurrence of one text with another.",
    aliases: ["replace text", "find and replace"],
    params: [
      p("text", "string", "The text to change."),
      p("old_text", "string", "The text to find."),
      p("new_text", "string", "The text to put in its place."),
    ],
    returns: "string",
    unit: { kind: "unitless" },
    example: "SUBSTITUTE(phone, '-', '')",
    nullWhen: "Any argument is NULL.",
  }),
  lib({
    name: "DATEDIFF",
    family: "date",
    implementation: "platform",
    kind: "scalar",
    description:
      "Whole days, months or years from one date to another (negative when the end is earlier).",
    aliases: [
      "days between",
      "date difference",
      "months between",
      "age in years",
    ],
    params: [
      p("start_date", "date", "The earlier date."),
      p("end_date", "date", "The later date."),
      p("unit", "string", "'day' (the default), 'month' or 'year'.", {
        optional: true,
      }),
    ],
    returns: "integer",
    unit: { kind: "unitless" },
    example: "DATEDIFF(signed_on, closed_on, 'month')",
    nullWhen: "unit isn't 'day', 'month' or 'year'.",
  }),
  lib({
    name: "EDATE",
    family: "date",
    implementation: "platform",
    kind: "scalar",
    description:
      "The date a number of months later (or earlier, when negative), on the same day, or the month's last day when it's shorter.",
    aliases: ["add months", "months later"],
    params: [
      p("start_date", "date", "The date to start from."),
      p("months", "integer", "Months to add; negative to go back."),
    ],
    returns: "date",
    unit: { kind: "unitless" },
    example: "EDATE(start_date, 12)",
    nullWhen: null,
  }),
  lib({
    name: "EOMONTH",
    family: "date",
    implementation: "platform",
    kind: "scalar",
    description: "The last day of the month a number of months from a date.",
    aliases: ["end of month", "month end"],
    params: [
      p("start_date", "date", "The date to start from."),
      p("months", "integer", "Months to move; 0 for the date's own month."),
    ],
    returns: "date",
    unit: { kind: "unitless" },
    example: "EOMONTH(invoice_date, 0)",
    nullWhen: null,
  }),
  lib({
    name: "WEEKDAY",
    family: "date",
    implementation: "platform",
    kind: "scalar",
    description:
      "The day of the week as a number: 1 (Sunday) to 7 by default, 1 (Monday) to 7 with type 2, 0 (Monday) to 6 with type 3.",
    aliases: ["day of week"],
    params: [
      p("day", "date", "The date."),
      p("return_type", "integer", "1 (the default), 2 or 3.", {
        optional: true,
      }),
    ],
    returns: "integer",
    unit: { kind: "unitless" },
    example: "WEEKDAY(order_date, 2)",
    nullWhen: "return_type isn't 1, 2 or 3.",
  }),
  lib({
    name: "TODAY",
    family: "date",
    implementation: "platform",
    kind: "scalar",
    volatile: true,
    description: "Today's date, in the organization's time zone.",
    aliases: ["current date"],
    params: [],
    returns: "date",
    unit: { kind: "unitless" },
    example: "TODAY()",
    nullWhen: null,
  }),
  lib({
    name: "IF",
    family: "logic",
    implementation: "platform",
    kind: "scalar",
    description:
      "One value when a condition is true and another when it isn't. Only the branch taken is evaluated.",
    aliases: ["conditional", "if then else"],
    params: [
      p("condition", "boolean", "The test."),
      p("then_value", "any", "The result when the test is true."),
      p("else_value", "any", "The result otherwise; NULL when left out.", {
        optional: true,
      }),
    ],
    returns: "any",
    unit: { kind: "same_as", arg: 2 },
    example: "IF(units = 0, NULL, revenue / units)",
    nullWhen: "The condition isn't true and there's no else value.",
  }),
  lib({
    name: "IFS",
    family: "logic",
    implementation: "platform",
    kind: "scalar",
    description:
      "The value paired with the first true condition, from up to 10 condition, value pairs.",
    aliases: ["multiple conditions", "nested if"],
    params: [
      p("condition", "boolean", "The first test."),
      p("value", "any", "The result when it's true."),
      p("more", "any", "Further condition, value pairs.", {
        optional: true,
        variadic: true,
      }),
    ],
    returns: "any",
    unit: { kind: "same_as", arg: 2 },
    example: "IFS(score >= 90, 'A', score >= 80, 'B', TRUE, 'C')",
    nullWhen: "No condition is true.",
  }),
  lib({
    name: "SWITCH",
    family: "logic",
    implementation: "platform",
    kind: "scalar",
    description:
      "The value paired with the first match for an expression, from up to 10 match, value pairs, then an optional default.",
    aliases: ["lookup value", "map values", "case"],
    params: [
      p("expression", "any", "The value to match."),
      p("match", "any", "The first value to compare it with."),
      p("value", "any", "The result for that match."),
      p("more", "any", "Further match, value pairs, then a default.", {
        optional: true,
        variadic: true,
      }),
    ],
    returns: "any",
    unit: { kind: "same_as", arg: 3 },
    example: "SWITCH(stage, 'won', 1, 'lost', 0, 0.5)",
    nullWhen: "Nothing matches and there's no default.",
  }),
  ratio(
    "MARGIN",
    "The share of revenue left after a cost: (revenue - cost) / revenue. Gross or net depends on the cost passed in.",
    ["revenue", "The revenue."],
    ["cost", "The cost to take away."],
    ["gross margin", "net margin", "profit margin", "margin percent"]
  ),
  ratio(
    "GROWTH_RATE",
    "The change from a prior value as a fraction of it: (current - prior) / prior.",
    ["current_value", "The newer value."],
    ["prior_value", "The value to compare with."],
    ["growth", "percent change", "year over year", "period over period"]
  ),
  ratio(
    "SHARE_OF_TOTAL",
    "A part as a fraction of a total.",
    ["part", "The part."],
    ["total", "The total."],
    ["percent of total", "share", "proportion"]
  ),
  ratio(
    "PER_UNIT",
    "An amount divided by a count of units: the rate per unit, carrying both units.",
    ["amount", "The amount."],
    ["units", "The count of units."],
    ["per square foot", "rate per unit", "unit price", "per head"],
    { kind: "per", numerator: 1, denominator: 2 }
  ),
  ratio(
    "CAP_RATE",
    "Capitalization rate: net operating income divided by property value.",
    ["noi", "Net operating income."],
    ["value", "The property's value."],
    ["cap rate", "capitalization rate"]
  ),
  ratio(
    "DEBT_YIELD",
    "Net operating income divided by the loan amount.",
    ["noi", "Net operating income."],
    ["loan", "The loan amount."],
    ["debt yield"]
  ),
  ratio(
    "DSCR",
    "Debt service coverage ratio: net operating income divided by debt service.",
    ["noi", "Net operating income."],
    ["debt_service", "Principal and interest due over the same period."],
    ["debt service coverage", "debt service coverage ratio", "coverage ratio"]
  ),
  lib({
    name: "CHANGE",
    family: "ratio",
    implementation: "platform",
    kind: "scalar",
    description: "The difference from a prior value: current - prior.",
    aliases: ["difference", "delta", "change from prior"],
    params: [
      p("current_value", "number", "The newer value."),
      p("prior_value", "number", "The value to compare with."),
    ],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: "CHANGE(revenue, prior_revenue)",
    nullWhen: null,
  }),
];

// ── Library: financial functions (#1370, migration 0163) ───────────────

const fin = (
  input: Omit<
    Parameters<typeof lib>[0],
    "family" | "implementation" | "kind" | "returns"
  > & {
    returns?: LibraryFunction["returns"];
    kind?: LibraryFunction["kind"];
  }
): LibraryFunction =>
  lib({
    family: "financial",
    implementation: "platform",
    kind: "scalar",
    returns: "number",
    ...input,
  });

const rateP = p(
  "rate",
  "number",
  "The interest rate per period, e.g. 0.06/12 for 6% a year paid monthly."
);
const nperP = p("nper", "number", "The number of payment periods.");
const fvP = p(
  "fv",
  "number",
  "The balance wanted after the last payment; 0 when left out.",
  { optional: true }
);
const typeP = p(
  "type",
  "integer",
  "0 (the default) when payments fall at the end of each period, 1 at the start.",
  {
    optional: true,
  }
);
const LOAN_NULL = "nper is 0, type isn't 0 or 1, or rate is -100% or less.";
const settleP = p(
  "settlement",
  "date",
  "The date the buyer takes the security."
);
const maturityP = p("maturity", "date", "The date the security matures.");
const freqP = p("frequency", "integer", "Coupons a year: 1, 2 or 4.");
const basisP = p(
  "basis",
  "integer",
  "Day count: 0 US 30/360 (the default), 1 actual/actual, 2 actual/360, 3 actual/365, 4 European 30/360.",
  { optional: true }
);
const BOND_NULL =
  "settlement isn't before maturity, frequency isn't 1, 2 or 4, or basis isn't 0 to 4";

const FINANCIAL_LIBRARY: readonly LibraryFunction[] = [
  fin({
    name: "PMT",
    description:
      "The payment each period on a loan or annuity at a fixed rate. Money paid out is negative.",
    aliases: [
      "loan payment",
      "mortgage payment",
      "annuity payment",
      "monthly payment",
    ],
    params: [
      rateP,
      nperP,
      p("pv", "number", "The amount borrowed (present value)."),
      fvP,
      typeP,
    ],
    unit: { kind: "same_as", arg: 3 },
    example: "PMT(0.06/12, 360, loan_amount)",
    nullWhen: LOAN_NULL,
  }),
  fin({
    name: "PV",
    description:
      "The present value of a series of equal payments at a fixed rate.",
    aliases: ["present value", "discounted value"],
    params: [
      rateP,
      nperP,
      p("pmt", "number", "The payment each period."),
      fvP,
      typeP,
    ],
    unit: { kind: "same_as", arg: 3 },
    example: "PV(0.05, 10, -1000)",
    nullWhen: LOAN_NULL,
  }),
  fin({
    name: "FV",
    description:
      "The future value of an investment of equal payments at a fixed rate.",
    aliases: ["future value", "compound growth"],
    params: [
      rateP,
      nperP,
      p("pmt", "number", "The payment each period."),
      p("pv", "number", "The starting balance; 0 when left out.", {
        optional: true,
      }),
      typeP,
    ],
    unit: { kind: "same_as", arg: 3 },
    example: "FV(0.005, 120, -200)",
    nullWhen: LOAN_NULL,
  }),
  fin({
    name: "IPMT",
    description: "The interest part of payment number per on a loan.",
    aliases: ["interest payment", "interest portion"],
    params: [
      rateP,
      p("per", "integer", "Which payment, from 1 to nper."),
      nperP,
      p("pv", "number", "The amount borrowed."),
      fvP,
      typeP,
    ],
    unit: { kind: "same_as", arg: 4 },
    example: "IPMT(0.1/12, 1, 36, 8000)",
    nullWhen: `per isn't a whole number from 1 to nper, or ${LOAN_NULL}`,
  }),
  fin({
    name: "PPMT",
    description: "The principal part of payment number per on a loan.",
    aliases: ["principal payment", "principal portion"],
    params: [
      rateP,
      p("per", "integer", "Which payment, from 1 to nper."),
      nperP,
      p("pv", "number", "The amount borrowed."),
      fvP,
      typeP,
    ],
    unit: { kind: "same_as", arg: 4 },
    example: "PPMT(0.1/12, 1, 24, 2000)",
    nullWhen: `per isn't a whole number from 1 to nper, or ${LOAN_NULL}`,
  }),
  fin({
    name: "CUMIPMT",
    description:
      "The total interest paid on a loan from payment start_period to end_period.",
    aliases: ["cumulative interest", "total interest paid"],
    params: [
      rateP,
      nperP,
      p("pv", "number", "The amount borrowed."),
      p("start_period", "integer", "The first payment counted, from 1."),
      p("end_period", "integer", "The last payment counted."),
      p(
        "type",
        "integer",
        "0 when payments fall at the end of each period, 1 at the start."
      ),
    ],
    unit: { kind: "same_as", arg: 3 },
    example: "CUMIPMT(0.09/12, 360, 125000, 13, 24, 0)",
    nullWhen:
      "rate, nper or pv isn't positive, the periods aren't whole numbers with 1 ≤ start ≤ end ≤ nper, or type isn't 0 or 1.",
  }),
  fin({
    name: "CUMPRINC",
    description:
      "The total principal repaid on a loan from payment start_period to end_period.",
    aliases: ["cumulative principal", "total principal repaid"],
    params: [
      rateP,
      nperP,
      p("pv", "number", "The amount borrowed."),
      p("start_period", "integer", "The first payment counted, from 1."),
      p("end_period", "integer", "The last payment counted."),
      p(
        "type",
        "integer",
        "0 when payments fall at the end of each period, 1 at the start."
      ),
    ],
    unit: { kind: "same_as", arg: 3 },
    example: "CUMPRINC(0.09/12, 360, 125000, 13, 24, 0)",
    nullWhen:
      "rate, nper or pv isn't positive, the periods aren't whole numbers with 1 ≤ start ≤ end ≤ nper, or type isn't 0 or 1.",
  }),
  fin({
    name: "SLN",
    description:
      "Straight-line depreciation for one period: (cost - salvage) / life.",
    aliases: ["straight line depreciation", "depreciation"],
    params: [
      p("cost", "number", "The asset's cost."),
      p("salvage", "number", "Its value at the end of its life."),
      p("life", "number", "The number of periods it's depreciated over."),
    ],
    unit: { kind: "same_as", arg: 1 },
    example: "SLN(30000, 7500, 10)",
    nullWhen: "life is 0 or less.",
  }),
  fin({
    name: "DB",
    description:
      "Fixed-declining-balance depreciation for one period, at the spreadsheet's rate rounded to 3 places. A first year of fewer than 12 months adds a final part period.",
    aliases: ["declining balance depreciation", "fixed declining balance"],
    params: [
      p("cost", "number", "The asset's cost."),
      p("salvage", "number", "Its value at the end of its life."),
      p("life", "integer", "The number of periods it's depreciated over."),
      p("period", "integer", "Which period, from 1."),
      p(
        "month",
        "integer",
        "Months in the first year, 1 to 12; 12 when left out.",
        { optional: true }
      ),
    ],
    unit: { kind: "same_as", arg: 1 },
    example: "DB(1000000, 100000, 6, 1, 7)",
    nullWhen:
      "cost isn't positive, salvage is negative, life or period isn't a whole number in range, or month isn't 1 to 12.",
  }),
  fin({
    name: "DDB",
    description:
      "Double-declining-balance depreciation for one period (or another factor), never below salvage.",
    aliases: ["double declining balance", "accelerated depreciation"],
    params: [
      p("cost", "number", "The asset's cost."),
      p("salvage", "number", "Its value at the end of its life."),
      p("life", "number", "The number of periods it's depreciated over."),
      p("period", "integer", "Which period, from 1 to life."),
      p("factor", "number", "The rate of decline; 2 when left out.", {
        optional: true,
      }),
    ],
    unit: { kind: "same_as", arg: 1 },
    example: "DDB(2400, 300, 10, 1)",
    nullWhen:
      "a value is negative, life or factor isn't positive, or period isn't a whole number from 1 to life.",
  }),
  fin({
    name: "NPV",
    kind: "aggregate",
    description:
      "Net present value of cash flows one period apart, the first discounted one period (as in a spreadsheet). Over rows, order the flows inside the call; blank values are skipped.",
    aliases: ["net present value", "discounted cash flow", "dcf"],
    params: [
      p("rate", "number", "The discount rate per period."),
      p(
        "cash_flow",
        "number",
        "The cash flow column, money out negative; or an array of flows."
      ),
    ],
    unit: { kind: "same_as", arg: 2 },
    example: "NPV(0.1, amount ORDER BY period)",
    scalarForm: "NPV(rate, ARRAY[-10000, 3000, 4200, 6800])",
    nullWhen: "There are no values, or rate is -100%.",
  }),
  fin({
    name: "XNPV",
    description:
      "Net present value of cash flows on given dates, discounted from the first flow's date over 365-day years. Over rows, collect both with array_agg in date order.",
    aliases: ["net present value dates", "irregular npv"],
    params: [
      p("rate", "number", "The annual discount rate."),
      p(
        "cash_flows",
        "number[]",
        "The flows, e.g. array_agg(amount ORDER BY paid_on)."
      ),
      p(
        "dates",
        "date[]",
        "Each flow's date, in the same order, e.g. array_agg(paid_on ORDER BY paid_on)."
      ),
    ],
    unit: { kind: "same_as", arg: 2 },
    example:
      "XNPV(0.09, array_agg(amount ORDER BY paid_on), array_agg(paid_on ORDER BY paid_on))",
    nullWhen:
      "There are no flows, the arrays differ in length, a value or date is blank, a date precedes the first, or rate is -100% or less.",
  }),
  fin({
    name: "IRR",
    kind: "aggregate",
    description:
      "Internal rate of return of cash flows one period apart: the rate at which their NPV is 0. Over rows, order the flows inside the call; blank values are skipped.",
    aliases: ["internal rate of return", "return on investment rate"],
    params: [
      p(
        "cash_flow",
        "number",
        "The cash flow column, money out negative; or an array of flows."
      ),
      p(
        "guess",
        "number",
        "Array form only: where the search starts; 0.1 when left out.",
        {
          optional: true,
        }
      ),
    ],
    unit: { kind: "unitless" },
    example: "IRR(amount ORDER BY period)",
    scalarForm: "IRR(ARRAY[-70000, 12000, 15000, 18000, 21000, 26000])",
    nullWhen:
      "The flows never change sign, or no rate is found in 100 iterations.",
  }),
  fin({
    name: "XIRR",
    description:
      "Internal rate of return of cash flows on given dates, as an annual rate. Over rows, collect both with array_agg in date order.",
    aliases: [
      "internal rate of return dates",
      "irregular irr",
      "annualized return",
    ],
    params: [
      p(
        "cash_flows",
        "number[]",
        "The flows, e.g. array_agg(amount ORDER BY paid_on)."
      ),
      p(
        "dates",
        "date[]",
        "Each flow's date, in the same order, e.g. array_agg(paid_on ORDER BY paid_on)."
      ),
      p("guess", "number", "Where the search starts; 0.1 when left out.", {
        optional: true,
      }),
    ],
    unit: { kind: "unitless" },
    example:
      "XIRR(array_agg(amount ORDER BY paid_on), array_agg(paid_on ORDER BY paid_on))",
    nullWhen:
      "The arrays differ in length, a value or date is blank, a date precedes the first, the flows never change sign, or no rate is found.",
  }),
  fin({
    name: "PRICE",
    description:
      "The price per 100 face value of a security paying periodic interest.",
    aliases: ["bond price", "clean price"],
    params: [
      settleP,
      maturityP,
      p("rate", "number", "The annual coupon rate."),
      p("yld", "number", "The annual yield."),
      p("redemption", "number", "The redemption value per 100 face value."),
      freqP,
      basisP,
    ],
    unit: { kind: "unitless" },
    example:
      "PRICE(DATE '2027-02-15', DATE '2036-11-15', 0.0575, 0.065, 100, 2)",
    nullWhen: `${BOND_NULL}, rate or yld is negative, or redemption isn't positive.`,
  }),
  fin({
    name: "YIELD",
    description:
      "The annual yield of a security paying periodic interest, from its price.",
    aliases: ["bond yield", "yield to maturity", "ytm"],
    params: [
      settleP,
      maturityP,
      p("rate", "number", "The annual coupon rate."),
      p("pr", "number", "The price per 100 face value."),
      p("redemption", "number", "The redemption value per 100 face value."),
      freqP,
      basisP,
    ],
    unit: { kind: "unitless" },
    example:
      "YIELD(DATE '2027-02-15', DATE '2035-11-15', 0.0575, 95.04287, 100, 2)",
    nullWhen: `${BOND_NULL}, rate is negative, pr or redemption isn't positive, or no yield from 0% to 1000% gives the price.`,
  }),
  fin({
    name: "DURATION",
    description:
      "The Macaulay duration, in years, of a security paying periodic interest.",
    aliases: ["macaulay duration", "bond duration"],
    params: [
      settleP,
      maturityP,
      p("coupon", "number", "The annual coupon rate."),
      p("yld", "number", "The annual yield."),
      freqP,
      basisP,
    ],
    unit: { kind: "unitless" },
    example: "DURATION(DATE '2027-07-01', DATE '2057-01-01', 0.08, 0.09, 2, 1)",
    nullWhen: `${BOND_NULL}, or coupon or yld is negative.`,
  }),
];

// ── Library: statistics, EMA and schedules (#1370, migration 0164) ─────

const stat = (
  name: string,
  description: string,
  aliases: readonly string[],
  extra: Partial<
    Pick<LibraryFunction, "params" | "unit" | "example" | "nullWhen" | "kind">
  > = {}
): LibraryFunction =>
  lib({
    name,
    family: "statistical",
    implementation: "platform",
    kind: "aggregate",
    description,
    aliases,
    params: [p("value", "number", "The column to summarize.")],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: `${name}(amount)`,
    nullWhen: "There are no non-blank values.",
    ...extra,
  });

const AGGREGATE_LIBRARY: readonly LibraryFunction[] = [
  stat(
    "MEDIAN",
    "The middle value across the rows (the mean of the two middle values when there's an even count). Blank values are skipped.",
    ["middle value", "50th percentile"]
  ),
  stat(
    "PERCENTILE",
    "The value below which a fraction of the values fall, interpolating between them (inclusive, as a spreadsheet's PERCENTILE). Over rows, collect them with array_agg. Blank values are skipped.",
    ["percentile", "quantile", "p90", "p95", "value at risk", "VaR"],
    {
      kind: "scalar",
      params: [
        p("values", "number[]", "The values, e.g. array_agg(amount)."),
        p(
          "fraction",
          "number",
          "From 0 to 1, e.g. 0.9 for the 90th percentile."
        ),
      ],
      example: "PERCENTILE(array_agg(amount), 0.9)",
      nullWhen: "There are no non-blank values, or fraction isn't from 0 to 1.",
    }
  ),
  stat(
    "STDEV",
    "The sample standard deviation across the rows. Blank values are skipped.",
    ["standard deviation", "volatility", "spread"],
    { nullWhen: "There are fewer than 2 non-blank values." }
  ),
  stat(
    "VAR",
    "The sample variance across the rows. Blank values are skipped.",
    ["variance"],
    {
      unit: { kind: "unitless" },
      nullWhen: "There are fewer than 2 non-blank values.",
    }
  ),
  lib({
    name: "EMA",
    family: "financial",
    implementation: "platform",
    kind: "aggregate",
    description:
      "Exponential moving average: each value weighted alpha, the average so far 1 - alpha, starting from the first value. Use it OVER (ORDER BY …) for a running average. Blank values are skipped.",
    aliases: [
      "exponential moving average",
      "smoothed average",
      "moving average",
    ],
    params: [
      p("value", "number", "The column to average."),
      p(
        "alpha",
        "number",
        "The weight of each new value, above 0 and at most 1."
      ),
    ],
    returns: "number",
    unit: { kind: "same_as", arg: 1 },
    example: "EMA(close_price, 0.2) OVER (ORDER BY trade_date)",
    nullWhen:
      "alpha isn't above 0 and at most 1, or there are no non-blank values.",
  }),
  lib({
    name: "AMORTIZATION_SCHEDULE",
    family: "schedule",
    implementation: "platform",
    kind: "table",
    description:
      "One row per payment of a fixed-rate loan, read in FROM. The last payment repays the remaining balance, so balance ends at exactly 0. Amounts are positive, to 12 decimal places.",
    aliases: [
      "loan schedule",
      "amortization table",
      "payment schedule",
      "mortgage schedule",
    ],
    params: [
      p("principal", "number", "The amount borrowed."),
      p("annual_rate", "number", "The yearly interest rate, e.g. 0.06."),
      p("periods", "integer", "The number of payments."),
      p("periods_per_year", "integer", "Payments a year; 12 when left out.", {
        optional: true,
      }),
    ],
    returns: {
      table: [
        { name: "period", type: "integer" },
        { name: "payment", type: "number" },
        { name: "interest", type: "number" },
        { name: "principal", type: "number" },
        { name: "balance", type: "number" },
      ],
    },
    unit: { kind: "same_as", arg: 1 },
    example: "SELECT * FROM AMORTIZATION_SCHEDULE(200000, 0.06, 360)",
    nullWhen:
      "Returns no rows when principal or periods isn't positive, periods isn't a whole number, or a rate is negative.",
  }),
  lib({
    name: "DEPRECIATION_SCHEDULE",
    family: "schedule",
    implementation: "platform",
    kind: "table",
    description:
      "One row per period of an asset's depreciation, read in FROM: 'sln' straight line (the default), 'db' fixed declining balance or 'ddb' double declining balance.",
    aliases: ["depreciation table", "asset schedule", "book value schedule"],
    params: [
      p("cost", "number", "The asset's cost."),
      p("salvage", "number", "Its value at the end of its life."),
      p("life", "integer", "The number of periods."),
      p("method", "string", "'sln' (the default), 'db' or 'ddb'.", {
        optional: true,
      }),
    ],
    returns: {
      table: [
        { name: "period", type: "integer" },
        { name: "depreciation", type: "number" },
        { name: "accumulated", type: "number" },
        { name: "book_value", type: "number" },
      ],
    },
    unit: { kind: "same_as", arg: 1 },
    example: "SELECT * FROM DEPRECIATION_SCHEDULE(50000, 5000, 5, 'ddb')",
    nullWhen:
      "Returns no rows for an unknown method, or when life isn't a positive whole number or the method has no answer for the inputs.",
  }),
];

// ── Compact: the rest of what SQL may call ───────────────────────────────
// Format per line: sqlName|kind|description. A leading `!` marks a volatile
// function.

const SQL_COMPACT = `
count|aggregate|Number of rows, or of non-null values.
sum|aggregate|Total of the values.
avg|aggregate|Mean of the values.
min|aggregate|Smallest value.
max|aggregate|Largest value.
stddev|aggregate|Sample standard deviation.
stddev_samp|aggregate|Sample standard deviation.
stddev_pop|aggregate|Population standard deviation.
variance|aggregate|Sample variance.
var_samp|aggregate|Sample variance.
var_pop|aggregate|Population variance.
mode|aggregate|Most frequent value (WITHIN GROUP (ORDER BY …)).
percentile_cont|aggregate|Interpolated percentile (WITHIN GROUP (ORDER BY …)).
percentile_disc|aggregate|Percentile that is an actual value (WITHIN GROUP (ORDER BY …)).
corr|aggregate|Correlation coefficient of two columns.
covar_samp|aggregate|Sample covariance.
covar_pop|aggregate|Population covariance.
regr_slope|aggregate|Least-squares slope of y on x.
regr_intercept|aggregate|Least-squares intercept of y on x.
regr_r2|aggregate|R-squared of the least-squares fit.
regr_count|aggregate|Number of rows where both values are non-null.
regr_avgx|aggregate|Mean of x over rows where both are non-null.
regr_avgy|aggregate|Mean of y over rows where both are non-null.
regr_sxx|aggregate|Sum of squares of x deviations.
regr_syy|aggregate|Sum of squares of y deviations.
regr_sxy|aggregate|Sum of products of x and y deviations.
array_agg|aggregate|Collects values into an array.
string_agg|aggregate|Joins text values with a separator.
json_agg|aggregate|Collects values into a JSON array.
jsonb_agg|aggregate|Collects values into a JSONB array.
json_object_agg|aggregate|Collects key/value pairs into a JSON object.
jsonb_object_agg|aggregate|Collects key/value pairs into a JSONB object.
bool_and|aggregate|True when every value is true.
bool_or|aggregate|True when any value is true.
every|aggregate|True when every value is true.
ceil|scalar|Smallest whole number at or above a number (same as CEILING).
trunc|scalar|Drops the decimal part, or truncates to a number of places.
sqrt|scalar|Square root.
cbrt|scalar|Cube root.
exp|scalar|e raised to a power.
ln|scalar|Natural logarithm.
log|scalar|Base-10 logarithm, or logarithm to a given base.
log10|scalar|Base-10 logarithm.
sign|scalar|-1, 0 or 1 by the sign of a number.
greatest|scalar|Largest of its arguments.
least|scalar|Smallest of its arguments.
width_bucket|scalar|Which of n equal-width buckets a value falls in.
!random|scalar|Random number between 0 and 1.
pi|scalar|The constant pi.
degrees|scalar|Radians to degrees.
radians|scalar|Degrees to radians.
sin|scalar|Sine.
cos|scalar|Cosine.
tan|scalar|Tangent.
asin|scalar|Arcsine.
acos|scalar|Arccosine.
atan|scalar|Arctangent.
atan2|scalar|Arctangent of y/x.
lower|scalar|Text in lower case.
initcap|scalar|Text with each word capitalized.
length|scalar|Number of characters.
char_length|scalar|Number of characters.
substring|scalar|Part of a text value.
substr|scalar|Part of a text value, by start and length.
btrim|scalar|Removes characters from both ends of a text value.
ltrim|scalar|Removes characters from the start of a text value.
rtrim|scalar|Removes characters from the end of a text value.
lpad|scalar|Pads text on the left to a length.
rpad|scalar|Pads text on the right to a length.
replace|scalar|Replaces every occurrence of one text with another.
translate|scalar|Replaces characters one-for-one.
concat_ws|scalar|Joins values with a separator, skipping NULLs.
split_part|scalar|The nth field of text split on a delimiter.
position|scalar|Where one text first appears in another.
strpos|scalar|Where one text first appears in another.
starts_with|scalar|True when text starts with a prefix.
regexp_replace|scalar|Replaces regular-expression matches.
regexp_match|scalar|The first regular-expression match.
regexp_matches|table|Every regular-expression match, one row each.
regexp_split_to_array|scalar|Splits text on a regular expression.
format|scalar|Formats values into a template.
to_char|scalar|Formats a number or date as text.
md5|scalar|MD5 hash of text.
reverse|scalar|Text reversed.
repeat|scalar|Text repeated n times.
overlay|scalar|Replaces part of a text value.
similar_to_escape|scalar|Converts a SIMILAR TO pattern (internal to SIMILAR TO).
normalize|scalar|Unicode-normalizes text.
is_normalized|scalar|True when text is Unicode-normalized.
date_trunc|scalar|Truncates a date or time to a unit (month, quarter, year).
date_part|scalar|A field of a date or time (year, month, day).
extract|scalar|A field of a date or time (EXTRACT(year FROM …)).
age|scalar|The interval between two timestamps.
to_timestamp|scalar|Parses text, or epoch seconds, into a timestamp.
to_date|scalar|Parses text into a date.
make_date|scalar|A date from year, month and day.
make_timestamp|scalar|A timestamp from its parts.
make_interval|scalar|An interval from its parts.
justify_interval|scalar|Normalizes an interval's days and months.
timezone|scalar|Converts a time to a time zone (AT TIME ZONE).
row_number|window|Row number within the window.
rank|window|Rank with gaps for ties.
dense_rank|window|Rank without gaps.
percent_rank|window|Relative rank from 0 to 1.
cume_dist|window|Cumulative distribution.
ntile|window|Bucket number when the window is split into n groups.
lag|window|Value from an earlier row.
lead|window|Value from a later row.
first_value|window|First value in the window frame.
last_value|window|Last value in the window frame.
nth_value|window|Nth value in the window frame.
json_build_object|scalar|Builds a JSON object from key/value pairs.
jsonb_build_object|scalar|Builds a JSONB object from key/value pairs.
json_build_array|scalar|Builds a JSON array.
jsonb_build_array|scalar|Builds a JSONB array.
to_json|scalar|A value as JSON.
to_jsonb|scalar|A value as JSONB.
row_to_json|scalar|A row as a JSON object.
json_extract_path_text|scalar|Text at a path in JSON.
jsonb_extract_path_text|scalar|Text at a path in JSONB.
jsonb_array_length|scalar|Length of a JSONB array.
json_array_length|scalar|Length of a JSON array.
jsonb_typeof|scalar|Type of a JSONB value.
json_typeof|scalar|Type of a JSON value.
jsonb_array_elements|table|A JSONB array's elements, one row each.
jsonb_array_elements_text|table|A JSONB array's elements as text, one row each.
json_array_elements|table|A JSON array's elements, one row each.
jsonb_each|table|A JSONB object's key/value pairs, one row each.
jsonb_object_keys|table|A JSONB object's keys, one row each.
array_length|scalar|Length of an array.
cardinality|scalar|Number of elements in an array.
unnest|table|An array's elements, one row each.
array_to_string|scalar|Joins array elements into text.
string_to_array|scalar|Splits text into an array.
generate_series|table|A series of numbers or timestamps, one row each.
num_nulls|scalar|How many arguments are NULL.
num_nonnulls|scalar|How many arguments aren't NULL.
!gen_random_uuid|scalar|A random UUID.
`;

const SPATIAL_COMPACT = `
st_point|scalar|A point from x and y.
st_makepoint|scalar|A point from coordinates.
st_makepointm|scalar|A point with a measure.
st_makeline|scalar|A line from points.
st_makepolygon|scalar|A polygon from a closed line.
st_polygon|scalar|A polygon from a line and an SRID.
st_makeenvelope|scalar|A rectangle from min/max coordinates.
st_tileenvelope|scalar|The bounds of a map tile.
st_collect|scalar|Collects geometries into one.
st_geomfromtext|scalar|A geometry from WKT.
st_geomfromewkt|scalar|A geometry from EWKT.
st_geomfromwkb|scalar|A geometry from WKB.
st_geomfromewkb|scalar|A geometry from EWKB.
st_geomfromgeojson|scalar|A geometry from GeoJSON.
st_geogfromtext|scalar|A geography from WKT.
st_geographyfromtext|scalar|A geography from WKT.
st_geogfromwkb|scalar|A geography from WKB.
st_pointfromgeohash|scalar|A point from a geohash.
st_linefromtext|scalar|A line from WKT.
st_polygonfromtext|scalar|A polygon from WKT.
st_asgeojson|scalar|A geometry as GeoJSON.
st_astext|scalar|A geometry as WKT.
st_asewkt|scalar|A geometry as EWKT.
st_asbinary|scalar|A geometry as WKB.
st_asewkb|scalar|A geometry as EWKB.
st_askml|scalar|A geometry as KML.
st_asgml|scalar|A geometry as GML.
st_assvg|scalar|A geometry as SVG path data.
st_asmvt|aggregate|Rows as a Mapbox vector tile.
st_asmvtgeom|scalar|A geometry in tile coordinates.
st_geohash|scalar|A geometry's geohash.
st_x|scalar|A point's X.
st_y|scalar|A point's Y.
st_z|scalar|A point's Z.
st_m|scalar|A point's M.
st_xmin|scalar|Minimum X of a bounding box.
st_xmax|scalar|Maximum X of a bounding box.
st_ymin|scalar|Minimum Y of a bounding box.
st_ymax|scalar|Maximum Y of a bounding box.
st_srid|scalar|A geometry's SRID.
st_geometrytype|scalar|A geometry's type.
st_dimension|scalar|A geometry's topological dimension.
st_ndims|scalar|A geometry's coordinate dimensions.
st_npoints|scalar|Number of points in a geometry.
st_numpoints|scalar|Number of points in a line.
st_numgeometries|scalar|Number of parts in a collection.
st_geometryn|scalar|The nth part of a collection.
st_pointn|scalar|The nth point of a line.
st_startpoint|scalar|A line's first point.
st_endpoint|scalar|A line's last point.
st_exteriorring|scalar|A polygon's outer ring.
st_interiorringn|scalar|A polygon's nth inner ring.
st_numinteriorrings|scalar|Number of inner rings.
st_envelope|scalar|A geometry's bounding box.
st_boundary|scalar|A geometry's boundary.
st_isempty|scalar|True for an empty geometry.
st_issimple|scalar|True when a geometry doesn't self-intersect.
st_isclosed|scalar|True when a line's ends meet.
st_isring|scalar|True for a closed, simple line.
st_isvalid|scalar|True for a valid geometry.
st_isvalidreason|scalar|Why a geometry is invalid.
st_intersects|scalar|True when geometries share any space.
st_contains|scalar|True when A contains B.
st_within|scalar|True when A is within B.
st_covers|scalar|True when no point of B is outside A.
st_coveredby|scalar|True when no point of A is outside B.
st_crosses|scalar|True when geometries cross.
st_disjoint|scalar|True when geometries share no space.
st_equals|scalar|True when geometries are spatially equal.
st_overlaps|scalar|True when geometries overlap.
st_touches|scalar|True when geometries touch only at boundaries.
st_dwithin|scalar|True when geometries are within a distance.
st_dfullywithin|scalar|True when geometries are fully within a distance.
st_relate|scalar|The DE-9IM relation, or a test against a pattern.
st_containsproperly|scalar|True when B is inside A's interior.
st_area|scalar|Area.
st_length|scalar|Length.
st_length2d|scalar|2D length.
st_perimeter|scalar|Perimeter.
st_distance|scalar|Distance between geometries.
st_distancesphere|scalar|Distance on a sphere, in metres.
st_distancespheroid|scalar|Distance on a spheroid, in metres.
st_maxdistance|scalar|Largest distance between geometries.
st_hausdorffdistance|scalar|Hausdorff distance.
st_azimuth|scalar|Bearing from one point to another.
st_closestpoint|scalar|The point on A closest to B.
st_shortestline|scalar|The shortest line between geometries.
st_setsrid|scalar|Sets a geometry's SRID.
st_transform|scalar|Reprojects a geometry.
st_buffer|scalar|A geometry grown by a distance.
st_expand|scalar|A bounding box grown by a distance.
st_centroid|scalar|A geometry's centre of mass.
st_pointonsurface|scalar|A point guaranteed inside a geometry.
st_convexhull|scalar|Convex hull.
st_concavehull|scalar|Concave hull.
st_intersection|scalar|The shared part of geometries.
st_union|scalar|Merges geometries (also an aggregate).
st_unaryunion|scalar|Merges a collection's parts.
st_difference|scalar|A minus B.
st_symdifference|scalar|The parts of A and B that don't overlap.
st_simplify|scalar|Simplified geometry (Douglas-Peucker).
st_simplifypreservetopology|scalar|Simplified geometry that stays valid.
st_simplifyvw|scalar|Simplified geometry (Visvalingam-Whyatt).
st_snaptogrid|scalar|Coordinates snapped to a grid.
st_snap|scalar|Snaps A's vertices to B.
st_makevalid|scalar|Repairs an invalid geometry.
st_multi|scalar|A geometry as a multi-geometry.
st_collectionextract|scalar|The parts of one type from a collection.
st_force2d|scalar|Drops Z and M.
st_flipcoordinates|scalar|Swaps X and Y.
st_reverse|scalar|Reverses vertex order.
st_segmentize|scalar|Adds vertices so no segment exceeds a length.
st_subdivide|table|Splits a geometry into parts, one row each.
st_split|scalar|Splits a geometry by a blade.
st_linemerge|scalar|Joins line parts.
st_linesubstring|scalar|Part of a line by fractions.
st_lineinterpolatepoint|scalar|The point at a fraction along a line.
st_linelocatepoint|scalar|Where along a line a point is, as a fraction.
st_dump|table|A collection's parts, one row each.
st_dumppoints|table|A geometry's points, one row each.
st_dumprings|table|A polygon's rings, one row each.
st_minimumboundingcircle|scalar|Smallest enclosing circle.
st_orientedenvelope|scalar|Smallest enclosing rotated rectangle.
st_voronoipolygons|scalar|Voronoi polygons of points.
st_delaunaytriangles|scalar|Delaunay triangulation.
st_hexagongrid|table|Hexagons covering bounds, one row each.
st_squaregrid|table|Squares covering bounds, one row each.
!st_generatepoints|scalar|Random points inside a polygon.
st_scale|scalar|Scales a geometry.
st_translate|scalar|Moves a geometry.
st_rotate|scalar|Rotates a geometry.
st_affine|scalar|Applies an affine transform.
st_extent|aggregate|Bounding box of the rows' geometries.
st_memunion|aggregate|Union of the rows' geometries, using less memory.
st_clusterdbscan|window|DBSCAN cluster number for each row.
st_clusterkmeans|window|K-means cluster number for each row.
st_clusterintersecting|aggregate|Groups intersecting geometries.
st_clusterwithin|aggregate|Groups geometries within a distance.
`;

const KINDS: ReadonlySet<string> = new Set([
  "scalar",
  "aggregate",
  "window",
  "table",
]);

function compact(
  table: string,
  family: "sql" | "spatial"
): readonly CompactFunction[] {
  return table
    .trim()
    .split("\n")
    .map((line) => {
      const [rawName, kind, description] = line.split("|");
      const volatile = rawName.startsWith("!");
      const sqlName = volatile ? rawName.slice(1) : rawName;
      if (!KINDS.has(kind) || !description) {
        throw new Error(`function-library: malformed compact entry "${line}"`);
      }
      return {
        name: sqlName.toUpperCase(),
        sqlName,
        family,
        implementation: "native",
        kind: kind as FunctionKind,
        description,
        aliases: [],
        volatile,
      };
    });
}

// ── Library: periods (#1370) ─────────────────────────────────────────────

const periodParams = [
  p("date", "date", "The date (a timestamp counts as its date)."),
  p(
    "set_key",
    "string",
    "The period set's key, quoted: a built-in ('fiscal_year', 'calendar_year', 'calendar_quarter', 'calendar_month') or one of the organization's own sets in Settings → Calendar.",
    { literal: "period_set_key" }
  ),
  p(
    "offset",
    "integer",
    "Periods later (or earlier, when negative) than the one holding the date; 0 when left out.",
    { optional: true }
  ),
] as const;

const PERIOD_LIBRARY: readonly LibraryFunction[] = [
  lib({
    name: "PERIOD_OF",
    family: "period",
    implementation: "platform",
    kind: "scalar",
    description:
      "The name of the period a date falls in, from the organization's calendar: '2027 Q1', 'FY27 P3', 'Spring launch'. Over millions of rows, total by day first and take the period of each day.",
    aliases: [
      "fiscal quarter of a date",
      "which period",
      "period name",
      "fiscal month",
    ],
    params: periodParams,
    returns: "string",
    unit: { kind: "unitless" },
    example: "PERIOD_OF(closed_on, 'calendar_quarter')",
    nullWhen:
      "the date falls in a gap between the set's periods, or outside the years it covers.",
  }),
  lib({
    name: "PERIOD_START",
    family: "period",
    implementation: "platform",
    kind: "scalar",
    description:
      "The first day of the period a date falls in, from the organization's calendar.",
    aliases: ["start of the fiscal quarter", "period start date"],
    params: periodParams,
    returns: "date",
    unit: { kind: "unitless" },
    example: "PERIOD_START(closed_on, 'fiscal_year')",
    nullWhen:
      "the date falls in a gap between the set's periods, or outside the years it covers.",
  }),
  lib({
    name: "PERIOD_END",
    family: "period",
    implementation: "platform",
    kind: "scalar",
    description:
      "The last day (inclusive) of the period a date falls in, from the organization's calendar.",
    aliases: ["end of the fiscal quarter", "period end date"],
    params: periodParams,
    returns: "date",
    unit: { kind: "unitless" },
    example: "PERIOD_END(closed_on, 'fiscal_year', -1)",
    nullWhen:
      "the date falls in a gap between the set's periods, or outside the years it covers.",
  }),
];

const LIBRARY = [
  ...NATIVE_LIBRARY,
  ...PLATFORM_LIBRARY,
  ...PERIOD_LIBRARY,
  ...FINANCIAL_LIBRARY,
  ...AGGREGATE_LIBRARY,
];
const LIBRARY_SQL_NAMES = new Set(LIBRARY.map((f) => f.sqlName));

export const FUNCTION_LIBRARY: readonly FunctionEntry[] = Object.freeze([
  ...LIBRARY,
  // A name the library documents in full isn't repeated as a compact entry.
  ...compact(SQL_COMPACT, "sql").filter(
    (f) => !LIBRARY_SQL_NAMES.has(f.sqlName)
  ),
  ...compact(SPATIAL_COMPACT, "spatial"),
]);

const BY_SQL_NAME = new Map(FUNCTION_LIBRARY.map((f) => [f.sqlName, f]));

/** The entry SQL calls by this name, case-insensitive. */
export function findFunction(sqlName: string): FunctionEntry | undefined {
  return BY_SQL_NAME.get(sqlName.toLowerCase());
}

export function isLibraryFunction(e: FunctionEntry): e is LibraryFunction {
  return e.family !== "sql" && e.family !== "spatial";
}

/** `PMT(rate, nper, pv, [fv], [type])`; a repeating last parameter reads
 *  `CONCAT(value, …)`, an optional one `[value, …]`. */
export function functionSignature(e: LibraryFunction): string {
  const parts = e.params.map((param) => {
    const name = param.variadic ? `${param.name}, …` : param.name;
    return param.optional ? `[${name}]` : name;
  });
  return `${e.name}(${parts.join(", ")})`;
}

/** Whether a custom formula or metric may not take this name (#1372): it is
 *  a built-in function's name, in any case. */
export function isReservedFunctionName(name: string): boolean {
  const lowered = name.toLowerCase();
  return (
    BY_SQL_NAME.has(lowered) ||
    FUNCTION_LIBRARY.some((f) => f.parsedAs === lowered)
  );
}

export const FunctionNameSchema = z
  .string()
  .refine((name) => findFunction(name) !== undefined, {
    message: "Expected a function in the function library",
  });
