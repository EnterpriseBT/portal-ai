/**
 * The single SQL parser for the agent SQL surface (#660): `libpg-query`, i.e.
 * Postgres 17's own grammar compiled to WASM. Using the server's parser means
 * what we inspect is exactly what Postgres will execute — the regex-only gate
 * it replaces missed quoted identifiers (`"pg_catalog"."pg_roles"`) because a
 * regex can only approximate the grammar.
 *
 * `parsePortalSql` reports every relation and function a statement references,
 * wherever it appears (FROM, JOIN, LATERAL, sub-selects, CTE bodies, set
 * operations), via a generic walk over the AST — a new syntax position cannot
 * hide a `RangeVar` / `FuncCall`. CTE names are resolved **by scope**, as
 * Postgres does: a non-recursive CTE body sees only the CTEs before it, so a
 * reference to a later sibling's name (or any name outside its WITH) is a real
 * relation and is reported.
 */
import { loadModule, parseSync } from "libpg-query";

import {
  FUNCTION_LIBRARY,
  functionSignature,
  isLibraryFunction,
  type LibraryFunction,
} from "@portalai/core/registries";

import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";

// One-time WASM initialisation (ESM top-level await): every importer — the
// API process and the job workers — gets a ready parser.
await loadModule();

/** Aggregates whose presence as a top-level projection (not a window call)
 *  means the result is bounded and needs no implicit LIMIT. */
const AGGREGATE_FUNCTIONS: ReadonlySet<string> = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "stddev",
  "stddev_samp",
  "stddev_pop",
  "variance",
  "var_samp",
  "var_pop",
  "array_agg",
  "string_agg",
  "json_agg",
  "jsonb_agg",
  "json_object_agg",
  "jsonb_object_agg",
  "bool_and",
  "bool_or",
  "every",
  "bit_and",
  "bit_or",
  "mode",
  "percentile_cont",
  "percentile_disc",
  "corr",
  "covar_samp",
  "covar_pop",
  // #1370: the platform's aggregates. One with a non-aggregate overload
  // (IRR over an array) isn't always an aggregate, so it doesn't count.
  ...FUNCTION_LIBRARY.filter(
    (f) =>
      isLibraryFunction(f) &&
      f.implementation === "platform" &&
      f.kind === "aggregate" &&
      !f.scalarForm
  ).map((f) => f.sqlName),
]);
/** #1370: MIN/MAX of two or more values are the platform's scalar overloads;
 *  only the one-argument form is Postgres's aggregate. */
const SCALAR_FROM_TWO_ARGS = new Set(["min", "max"]);

const isAggregate = (name: string, argCount: number) =>
  (AGGREGATE_FUNCTIONS.has(name) &&
    !(SCALAR_FROM_TWO_ARGS.has(name) && argCount >= 2)) ||
  name.startsWith("regr_");

/** #644: whether a call to a (lower-cased, unqualified) function name is an
 *  aggregate, given its argument count (#1370: `min(a, b)` isn't). */
export const isAggregateFunction = isAggregate;

type Node = Record<string, unknown>;

/** Functions Postgres 17's grammar emits as `pg_catalog.<fn>` for SQL-standard
 *  syntax (verified against libpg-query): EXTRACT, substring(… FROM … FOR …),
 *  substring(… SIMILAR … ESCAPE …), position(… IN …), trim(both/leading/
 *  trailing FROM …), AT TIME ZONE / AT LOCAL, overlay(… placing …), SIMILAR TO,
 *  normalize / IS NORMALIZED. */
const GRAMMAR_GENERATED_FUNCTIONS = new Set([
  "extract",
  "substring",
  "position",
  "btrim",
  "ltrim",
  "rtrim",
  "timezone",
  "overlay",
  "similar_to_escape",
  "normalize",
  "is_normalized",
]);

/** #1370: one function call, as the gate checks it. */
export interface ParsedFunctionCall {
  /** As in `functions`: lower-cased, `name` or `schema.name`. */
  name: string;
  /** The call's arguments (an aggregate's ORDER BY isn't one); `count(*)` is 0. */
  argCount: number;
  /** Literal string arguments by 0-based position. */
  stringLiterals: ReadonlyMap<number, string>;
  /** Positions whose argument isn't a constant. */
  nonLiteralArgs: ReadonlySet<number>;
  /** #1370: called with `OVER (…)`, as a window function. */
  windowed: boolean;
  /** #1417: the call's window, when it has one. */
  window?: ParsedWindow;
  /** #1370: written with aggregate-only syntax: `*`, `DISTINCT`, an ORDER BY
   *  inside the call, `FILTER` or `WITHIN GROUP`. */
  aggregateSyntax: boolean;
}

/** #1417: what the tiebreak needs to know about one call's window. */
export interface ParsedWindow {
  /** UTF-8 byte offset of the window's `(` in the parsed text. */
  location: number;
  /** `OVER w` or `OVER (w …)`: a named window, left as written. */
  named: boolean;
  /** The frame is a ROWS frame. */
  rowsFrame: boolean;
  /** A frame is written (ROWS, RANGE or GROUPS), not the default one. */
  explicitFrame: boolean;
  /** The frame treats tied rows as one unit on purpose: a RANGE or GROUPS
   *  frame with an offset (RANGE allows only one ORDER BY column there), or
   *  EXCLUDE GROUP / EXCLUDE TIES. */
  peerFrame: boolean;
  /** The window has an ORDER BY. */
  ordered: boolean;
  /** Its ORDER BY already ends on `entity_record_id`. */
  endsOnRecordId: boolean;
}

interface RawWindowDef {
  name?: string;
  refname?: string;
  orderClause?: Array<{
    SortBy?: {
      node?: { ColumnRef?: { fields?: Array<{ String?: { sval?: string } }> } };
    };
  }>;
  frameOptions?: number;
  location?: number;
}

// Postgres's FRAMEOPTION_* bits (nodes/parsenodes.h).
const FRAMEOPTION_NONDEFAULT = 0x1;
const FRAMEOPTION_RANGE = 0x2;
const FRAMEOPTION_ROWS = 0x4;
const FRAMEOPTION_GROUPS = 0x8;
const FRAMEOPTION_OFFSETS = 0x800 | 0x1000 | 0x2000 | 0x4000;
const FRAMEOPTION_EXCLUDE_PEERS = 0x10000 | 0x20000;

function describeWindow(w: RawWindowDef): ParsedWindow {
  const order = w.orderClause ?? [];
  const last = order[order.length - 1]?.SortBy?.node?.ColumnRef?.fields;
  const frame = w.frameOptions ?? 0;
  return {
    location: w.location ?? -1,
    named: Boolean(w.refname || w.name),
    rowsFrame: (frame & FRAMEOPTION_ROWS) !== 0,
    explicitFrame: (frame & FRAMEOPTION_NONDEFAULT) !== 0,
    peerFrame:
      ((frame & (FRAMEOPTION_RANGE | FRAMEOPTION_GROUPS)) !== 0 &&
        (frame & FRAMEOPTION_OFFSETS) !== 0) ||
      (frame & FRAMEOPTION_EXCLUDE_PEERS) !== 0,
    ordered: order.length > 0,
    endsOnRecordId:
      last?.length === 1 && last[0]?.String?.sval === "entity_record_id",
  };
}

export interface ParsedPortalSql {
  /** The single top-level statement node (e.g. `{ SelectStmt: … }`). */
  statement: Node;
  /** Name of the top-level statement's node type (`SelectStmt`, …). */
  statementType: string;
  /** Every relation referenced (unqualified relname), excluding in-scope CTE names. */
  relations: ReadonlySet<string>;
  /** `schema.relname` for every schema- (or catalog-) qualified relation. */
  qualifiedRelations: ReadonlyArray<string>;
  /** Every function called, lower-cased, as `name` or `schema.name`. */
  functions: ReadonlySet<string>;
  /** #1370: every call, in the order the statement reads them. */
  calls: ReadonlyArray<ParsedFunctionCall>;
  /** Top-level SELECT with no LIMIT and no top-level (non-window) aggregate. */
  needsImplicitLimit: boolean;
  /** Any SELECT (at any depth) carries `INTO` or a locking clause (FOR UPDATE/SHARE…). */
  intoOrLocking: boolean;
  /** A sub-select appears anywhere (`SubLink` in an expression, or a derived table). */
  hasSubquery: boolean;
}

const str = (n: unknown): string =>
  ((n as { String?: { sval?: string } })?.String?.sval ?? "").toString();

function cteNames(withClause: unknown): string[] {
  const ctes = (withClause as { ctes?: unknown[] } | undefined)?.ctes ?? [];
  return ctes.map(
    (c) =>
      (c as { CommonTableExpr?: { ctename?: string } }).CommonTableExpr
        ?.ctename ?? ""
  );
}

interface Collector {
  relations: Set<string>;
  qualified: string[];
  functions: Set<string>;
  calls: ParsedFunctionCall[];
  intoOrLocking: boolean;
  hasSubquery: boolean;
}

/** Walk `node`, reporting relations/functions; `scope` = CTE names visible here. */
function walk(node: unknown, scope: ReadonlySet<string>, out: Collector): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, scope, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Node;

  for (const [key, value] of Object.entries(obj)) {
    if (key === "RangeVar") {
      const rv = value as {
        schemaname?: string;
        catalogname?: string;
        relname?: string;
      };
      const relname = rv.relname ?? "";
      if (rv.schemaname || rv.catalogname) {
        out.qualified.push(
          [rv.catalogname, rv.schemaname, relname].filter(Boolean).join(".")
        );
        out.relations.add(relname);
      } else if (!scope.has(relname)) {
        out.relations.add(relname);
      }
      walk(value, scope, out); // alias etc. — no nested relations, harmless
      continue;
    }
    if (key === "FuncCall") {
      const fc = value as {
        funcname?: unknown[];
        args?: unknown[];
        over?: RawWindowDef;
        agg_star?: boolean;
        agg_distinct?: boolean;
        agg_order?: unknown[];
        agg_filter?: unknown;
        agg_within_group?: boolean;
      };
      const parts = (fc.funcname ?? []).map(str).map((p) => p.toLowerCase());
      // #660: the grammar rewrites SQL-standard syntax (EXTRACT, substring
      // FROM/FOR, trim(both FROM …), AT TIME ZONE, SIMILAR TO, …) into
      // `pg_catalog.<fn>` calls. Those are ordinary SQL, not a user qualifying
      // a function, so report them by bare name for the allowlist. Only this
      // closed set is unwrapped; any other qualified call stays qualified (and
      // is rejected).
      const name =
        parts.length === 2 &&
        parts[0] === "pg_catalog" &&
        GRAMMAR_GENERATED_FUNCTIONS.has(parts[1])
          ? parts[1]
          : parts.join(".");
      if (name) {
        out.functions.add(name);
        const args = fc.args ?? [];
        const stringLiterals = new Map<number, string>();
        const nonLiteralArgs = new Set<number>();
        args.forEach((arg, i) => {
          const constant = (arg as { A_Const?: { sval?: { sval?: string } } })
            .A_Const;
          if (!constant) nonLiteralArgs.add(i);
          else if (constant.sval?.sval !== undefined) {
            stringLiterals.set(i, constant.sval.sval);
          }
        });
        out.calls.push({
          name,
          argCount: args.length,
          stringLiterals,
          nonLiteralArgs,
          windowed: fc.over != null,
          ...(fc.over != null ? { window: describeWindow(fc.over) } : {}),
          aggregateSyntax:
            fc.agg_star === true ||
            fc.agg_distinct === true ||
            (fc.agg_order?.length ?? 0) > 0 ||
            fc.agg_filter != null ||
            fc.agg_within_group === true,
        });
      }
      walk(value, scope, out); // args, filter, over
      continue;
    }
    if (key === "SubLink" || key === "RangeSubselect") out.hasSubquery = true;
    if (key === "SelectStmt") {
      walkSelect(value as Node, scope, out);
      continue;
    }
    walk(value, scope, out);
  }
}

/** A SELECT opens a CTE scope: the main body sees every CTE; a non-recursive
 *  CTE body sees only the CTEs defined before it (a recursive WITH: all). */
function walkSelect(
  select: Node,
  outer: ReadonlySet<string>,
  out: Collector
): void {
  const withClause = select.withClause as
    | { ctes?: unknown[]; recursive?: boolean }
    | undefined;
  const names = cteNames(withClause);
  const all = new Set([...outer, ...names]);
  if (select.intoClause || select.lockingClause) out.intoOrLocking = true;

  (withClause?.ctes ?? []).forEach((cte, i) => {
    const visible = withClause?.recursive
      ? all
      : new Set([...outer, ...names.slice(0, i)]);
    walk(
      (cte as { CommonTableExpr?: { ctequery?: unknown } }).CommonTableExpr
        ?.ctequery,
      visible,
      out
    );
  });

  for (const [key, value] of Object.entries(select)) {
    if (key === "withClause") continue;
    // #660: a set operation's branches arrive as bare select objects (no
    // `SelectStmt` wrapper), so walk them as SELECTs — each opens its own CTE
    // scope and has INTO / locking clauses checked.
    if (
      (key === "larg" || key === "rarg") &&
      value &&
      typeof value === "object"
    ) {
      walkSelect(value as Node, all, out);
      continue;
    }
    walk(value, all, out);
  }
}

function computeNeedsImplicitLimit(stmt: Node): boolean {
  const select = stmt.SelectStmt as Node | undefined;
  if (!select) return true;
  if (select.limitCount) return false;
  const targets = (select.targetList as unknown[] | undefined) ?? [];
  const hasTopAggregate = targets.some((t) => {
    const val = (t as { ResTarget?: { val?: Node } }).ResTarget?.val;
    const fc = val?.FuncCall as
      | { funcname?: unknown[]; over?: unknown; args?: unknown[] }
      | undefined;
    if (!fc || fc.over) return false;
    const name = (fc.funcname ?? []).map(str).pop()?.toLowerCase() ?? "";
    return isAggregate(name, fc.args?.length ?? 0);
  });
  return !hasTopAggregate;
}

/** #1419: column name → Postgres type, as a session view exposes it. */
export type ViewColumnTypes = ReadonlyMap<string, string>;

export interface RowSafeStatement {
  /** Every session view it reads, each once. */
  views: ReadonlyArray<string>;
  /** Its output columns and their types. */
  columns: ViewColumnTypes;
  /** True when it joins two views or has a spatial condition (#1470). */
  spatial: boolean;
}

/** Types whose comparison with a constant can't fail on a value. */
const ROW_SAFE_COMPARED_TYPES: ReadonlySet<string> = new Set([
  "text",
  "numeric",
  "boolean",
  "date",
  "timestamptz",
]);

const ROW_SAFE_OPERATORS: ReadonlySet<string> = new Set([
  "=",
  "<>",
  "<",
  "<=",
  ">",
  ">=",
]);

/** LIKE and ILIKE, negated or not, as the grammar names them for both the
 *  keyword and the operator spelling (`~~`). */
const ROW_SAFE_LIKE_OPERATORS: ReadonlySet<string> = new Set([
  "~~",
  "!~~",
  "~~*",
  "!~~*",
]);

/**
 * #1469: a LIKE or ILIKE pattern that can't fail on any text. The one way a
 * pattern fails on a value is ending in LIKE's default escape (`\`) with
 * nothing to escape, so its trailing run of backslashes must have even
 * length. An integration test checks this against Postgres over every short
 * pattern.
 */
export function isWellFormedLikePattern(pattern: string): boolean {
  const trailing = pattern.length - pattern.replace(/\\+$/, "").length;
  return trailing % 2 === 0;
}

/** The only parts a row-safe SELECT may have. */
const ROW_SAFE_SELECT_KEYS: ReadonlySet<string> = new Set([
  "targetList",
  "fromClause",
  "whereClause",
  "groupClause",
  "sortClause",
  "limitOption",
  "op",
]);

/** One view (or sub-select over one) a SELECT reads, under the name its
 *  columns may be qualified with. */
interface RowSafeSource {
  name: string | null;
  view: string;
  columns: ViewColumnTypes;
}

/** The sources a SELECT reads: one, or the two sides of a join (#1470). */
interface RowSafeScope {
  sources: ReadonlyArray<RowSafeSource>;
  /** Set when a spatial condition is seen. */
  spatial: boolean;
}

/**
 * #1419, #1470: is `statement` a SELECT that cannot fail on any row, so that
 * the views it reads may run without their `security_barrier`? Returns the
 * views it reads and its output columns, or null.
 *
 * It lists what is allowed, and anything it doesn't recognize is refused, so
 * new syntax is unsafe until someone adds it here. Allowed: bare columns (or
 * `*`), renamed or not, from one view or one sub-select of this same shape,
 * and a WHERE of comparisons between a scalar column and constants. A
 * constant is converted once, before any row is read. A column compared with
 * another isn't allowed: Postgres may convert one of them on every row.
 *
 * #1470 adds the join form: two views joined (inner or left) on one spatial
 * condition between them, with `count(*)`, a GROUP BY of columns and an
 * ORDER BY of output columns; and spatial conditions between 4326 shapes in
 * a WHERE. A spatial condition is safe only on a database whose spatial
 * library passed the shape check, which the caller decides with `spatial`.
 */
export function rowSafeStatement(
  statement: Node,
  views: ReadonlyMap<string, ViewColumnTypes>
): RowSafeStatement | null {
  return rowSafeSelectOf(statement, views, false);
}

function rowSafeSelectOf(
  statement: Node,
  views: ReadonlyMap<string, ViewColumnTypes>,
  nested: boolean
): RowSafeStatement | null {
  const select = statement.SelectStmt as Node | undefined;
  if (!select) return null;
  if (Object.keys(select).some((k) => !ROW_SAFE_SELECT_KEYS.has(k))) {
    return null;
  }
  if (select.op !== "SETOP_NONE") return null;
  if (select.limitOption !== "LIMIT_OPTION_DEFAULT") return null;
  if (nested && (select.groupClause || select.sortClause)) return null;
  const from = (select.fromClause as Node[] | undefined) ?? [];
  if (from.length !== 1) return null;
  const scope = rowSafeFrom(from[0]!, views, nested);
  if (!scope) return null;
  if (
    select.whereClause &&
    !isRowSafeCondition(select.whereClause as Node, scope)
  ) {
    return null;
  }
  const group = (select.groupClause as Node[] | undefined) ?? [];
  if (group.length > 0) {
    // A GROUP BY belongs to the join form only.
    if (scope.sources.length !== 2) return null;
    if (!group.every((g) => rowSafeColumn(g, scope) !== null)) return null;
  }

  const columns = new Map<string, string>();
  for (const target of (select.targetList as Node[] | undefined) ?? []) {
    const { name, val, indirection } = (target.ResTarget ?? {}) as {
      name?: string;
      val?: Node;
      indirection?: unknown;
    };
    if (!val || indirection) return null;
    const added: ReadonlyArray<readonly [string, string]> | null =
      !nested && isCountStar(val)
        ? [[name ?? "count", "bigint"]]
        : (starColumns(val, scope) ?? outputColumn(val, name, scope));
    if (!added) return null;
    for (const [column, type] of added) {
      if (columns.has(column)) return null;
      columns.set(column, type);
    }
  }

  for (const sort of (select.sortClause as Node[] | undefined) ?? []) {
    const by = sort.SortBy as
      | { node?: Node; useOp?: unknown; [k: string]: unknown }
      | undefined;
    if (!by?.node || by.useOp) return null;
    const fields = (by.node.ColumnRef as { fields?: Node[] } | undefined)
      ?.fields;
    const byOutput = fields?.length === 1 && columns.has(str(fields[0]));
    if (!byOutput && !isCountStar(by.node)) return null;
  }

  return {
    views: [...new Set(scope.sources.map((s) => s.view))],
    columns,
    spatial: scope.spatial || scope.sources.length === 2,
  };
}

function rowSafeSource(
  from: Node,
  views: ReadonlyMap<string, ViewColumnTypes>,
  allowSubselect: boolean,
  scope: { spatial: boolean }
): RowSafeSource | null {
  const aliasOf = (alias: unknown) =>
    alias as { aliasname?: string; colnames?: unknown } | undefined;
  if (from.RangeVar) {
    const range = from.RangeVar as {
      relname?: string;
      schemaname?: string;
      catalogname?: string;
      alias?: unknown;
    };
    if (range.schemaname || range.catalogname || !range.relname) return null;
    const alias = aliasOf(range.alias);
    if (alias?.colnames) return null;
    const columns = views.get(range.relname);
    if (!columns) return null;
    return {
      name: alias?.aliasname ?? range.relname,
      view: range.relname,
      columns,
    };
  }
  if (from.RangeSubselect && allowSubselect) {
    const range = from.RangeSubselect as {
      lateral?: boolean;
      subquery?: Node;
      alias?: unknown;
    };
    const alias = aliasOf(range.alias);
    if (range.lateral || !range.subquery || alias?.colnames) return null;
    const inner = rowSafeSelectOf(range.subquery, views, true);
    if (!inner || inner.views.length !== 1) return null;
    if (inner.spatial) scope.spatial = true;
    return {
      name: alias?.aliasname ?? null,
      view: inner.views[0]!,
      columns: inner.columns,
    };
  }
  return null;
}

const JOIN_KEYS: ReadonlySet<string> = new Set([
  "jointype",
  "larg",
  "rarg",
  "quals",
]);

function rowSafeFrom(
  from: Node,
  views: ReadonlyMap<string, ViewColumnTypes>,
  nested: boolean
): RowSafeScope | null {
  const scope: { sources: RowSafeSource[]; spatial: boolean } = {
    sources: [],
    spatial: false,
  };
  if (!from.JoinExpr) {
    const source = rowSafeSource(from, views, true, scope);
    if (!source) return null;
    scope.sources.push(source);
    return scope;
  }
  // #1470: the join form. Two views, inner or left, on one spatial
  // condition between them; no USING, NATURAL, name or nesting.
  if (nested) return null;
  const join = from.JoinExpr as Node;
  if (Object.keys(join).some((k) => !JOIN_KEYS.has(k))) return null;
  if (join.jointype !== "JOIN_INNER" && join.jointype !== "JOIN_LEFT") {
    return null;
  }
  const left = rowSafeSource(join.larg as Node, views, false, scope);
  const right = rowSafeSource(join.rarg as Node, views, false, scope);
  if (!left || !right || left.name === right.name) return null;
  scope.sources.push(left, right);
  const args = join.quals ? spatialArgs(join.quals as Node) : null;
  if (!args) return null;
  const sides = args.map((a) => geometryColumnSource(a, scope));
  if (!sides[0] || !sides[1] || sides[0] === sides[1]) return null;
  scope.spatial = true;
  return scope;
}

/** The source a column reference resolves to and the column's name and type:
 *  `c` when exactly one source has it, `name.c` for a source by its name. A
 *  name no source (or more than one) has is refused, which rules out a
 *  whole-row reference and `row.function` notation. */
function resolveColumn(
  node: Node,
  scope: RowSafeScope
): { source: RowSafeSource; name: string; type: string } | null {
  const fields = (node.ColumnRef as { fields?: Node[] } | undefined)?.fields;
  if (!fields) return null;
  let candidates: ReadonlyArray<RowSafeSource>;
  let field: Node;
  if (fields.length === 1) {
    candidates = scope.sources;
    field = fields[0]!;
  } else if (fields.length === 2) {
    const qualifier = str(fields[0]);
    candidates = scope.sources.filter((s) => s.name === qualifier);
    field = fields[1]!;
  } else {
    return null;
  }
  const name = str(field);
  const matches = candidates.filter((s) => s.columns.has(name));
  if (matches.length !== 1) return null;
  return { source: matches[0]!, name, type: matches[0]!.columns.get(name)! };
}

/** `*` (every source's columns) or `name.*` (one source's). */
function starColumns(
  node: Node,
  scope: RowSafeScope
): ReadonlyArray<readonly [string, string]> | null {
  const fields = (node.ColumnRef as { fields?: Node[] } | undefined)?.fields;
  if (!fields || fields[fields.length - 1]?.A_Star === undefined) return null;
  if (fields.length === 1) {
    return scope.sources.flatMap((s) => [...s.columns]);
  }
  if (fields.length !== 2) return null;
  const qualifier = str(fields[0]);
  const source = scope.sources.filter((s) => s.name === qualifier);
  return source.length === 1 ? [...source[0]!.columns] : null;
}

/** A bare reference to one of the scope's columns: its name and type. */
function rowSafeColumn(
  node: Node,
  scope: RowSafeScope
): readonly [string, string] | null {
  const column = resolveColumn(node, scope);
  return column && [column.name, column.type];
}

function outputColumn(
  val: Node,
  name: string | undefined,
  scope: RowSafeScope
): ReadonlyArray<readonly [string, string]> | null {
  const column = rowSafeColumn(val, scope);
  return column && [[name ?? column[0], column[1]]];
}

/** A plain call by an unqualified name: no star, DISTINCT, FILTER, OVER,
 *  ORDER BY or VARIADIC. */
function plainCall(node: Node): { name: string; args: Node[] } | null {
  const call = node.FuncCall as Record<string, unknown> | undefined;
  if (!call) return null;
  if (
    Object.keys(call).some(
      (k) => !["funcname", "args", "funcformat", "location"].includes(k)
    )
  ) {
    return null;
  }
  const funcname = call.funcname as Node[] | undefined;
  if (funcname?.length !== 1) return null;
  return {
    name: str(funcname[0]).toLowerCase(),
    args: (call.args as Node[] | undefined) ?? [],
  };
}

/** `count(*)`, nothing else. */
function isCountStar(node: Node): boolean {
  const call = node.FuncCall as Record<string, unknown> | undefined;
  if (!call || call.agg_star !== true) return false;
  if (
    Object.keys(call).some(
      (k) => !["funcname", "agg_star", "funcformat", "location"].includes(k)
    )
  ) {
    return false;
  }
  const funcname = call.funcname as Node[] | undefined;
  return funcname?.length === 1 && str(funcname[0]).toLowerCase() === "count";
}

/** An integer or decimal literal's value; null for anything else. */
function numberLiteral(node: Node): number | null {
  const c = node.A_Const as
    | {
        ival?: { ival?: number };
        fval?: { fval?: string };
        [k: string]: unknown;
      }
    | undefined;
  if (!c) return null;
  if (Object.keys(c).some((k) => !["ival", "fval", "location"].includes(k))) {
    return null;
  }
  if (c.ival) return c.ival.ival ?? 0;
  if (c.fval?.fval !== undefined) {
    const n = Number(c.fval.fval);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const isSrid4326 = (node: Node | undefined) =>
  !!node && numberLiteral(node) === 4326;

/** A constant shape in SRID 4326, in one of the four spellings allowed. */
function isGeometryConstant(node: Node): boolean {
  const cast = node.TypeCast as
    | { arg?: Node; typeName?: { names?: Node[]; typmods?: unknown } }
    | undefined;
  if (cast) {
    const text = (cast.arg?.A_Const as { sval?: { sval?: string } } | undefined)
      ?.sval?.sval;
    const names = cast.typeName?.names ?? [];
    return (
      text !== undefined &&
      /^srid=4326;/i.test(text) &&
      !cast.typeName?.typmods &&
      names.length === 1 &&
      str(names[0]).toLowerCase() === "geometry"
    );
  }
  const call = plainCall(node);
  if (!call) return false;
  const { name, args } = call;
  const numbers = (ns: Node[]) => ns.every((n) => numberLiteral(n) !== null);
  switch (name) {
    case "st_geomfromtext":
      return (
        args.length === 2 &&
        (args[0]!.A_Const as { sval?: unknown } | undefined)?.sval !==
          undefined &&
        isSrid4326(args[1])
      );
    case "st_setsrid": {
      const point = args.length === 2 && plainCall(args[0]!);
      return (
        !!point &&
        point.name === "st_makepoint" &&
        point.args.length === 2 &&
        numbers(point.args) &&
        isSrid4326(args[1])
      );
    }
    case "st_makeenvelope":
      return (
        args.length === 5 && numbers(args.slice(0, 4)) && isSrid4326(args[4])
      );
    default:
      return false;
  }
}

const GEOMETRY_4326 = /^geometry\([A-Za-z]+, ?4326\)$/;

/** The source of a 4326 shape column; null for anything else. */
function geometryColumnSource(
  node: Node,
  scope: RowSafeScope
): RowSafeSource | null {
  const column = resolveColumn(node, scope);
  return column && GEOMETRY_4326.test(column.type) ? column.source : null;
}

/** The predicates the join form and a WHERE may use, by argument count. */
const SPATIAL_PREDICATES: ReadonlyMap<string, number> = new Map([
  ["st_intersects", 2],
  ["st_contains", 2],
  ["st_within", 2],
  ["st_dwithin", 3],
]);

/** The two shape arguments of a spatial predicate, its distance (if any)
 *  checked; null for anything else. */
function spatialArgs(node: Node): [Node, Node] | null {
  const expr = node.A_Expr as
    | { kind?: string; name?: Node[]; lexpr?: Node; rexpr?: Node }
    | undefined;
  if (expr) {
    return expr.kind === "AEXPR_OP" &&
      expr.name?.length === 1 &&
      str(expr.name[0]) === "&&" &&
      expr.lexpr &&
      expr.rexpr
      ? [expr.lexpr, expr.rexpr]
      : null;
  }
  const call = plainCall(node);
  if (!call || SPATIAL_PREDICATES.get(call.name) !== call.args.length) {
    return null;
  }
  if (call.name === "st_dwithin") {
    const distance = numberLiteral(call.args[2]!);
    if (distance === null || distance < 0) return null;
  }
  return [call.args[0]!, call.args[1]!];
}

/** #1470: a spatial predicate between two 4326 shapes, each a column of the
 *  scope or a constant. */
function isSpatialCondition(node: Node, scope: RowSafeScope): boolean {
  const args = spatialArgs(node);
  if (!args) return false;
  return args.every(
    (a) => geometryColumnSource(a, scope) !== null || isGeometryConstant(a)
  );
}

function isRowSafeCondition(node: Node, scope: RowSafeScope): boolean {
  if (node.BoolExpr) {
    const { args } = node.BoolExpr as { args?: Node[] };
    return (args ?? []).every((arg) => isRowSafeCondition(arg, scope));
  }
  if (node.NullTest) {
    const { arg } = node.NullTest as { arg?: Node };
    return !!arg && rowSafeColumn(arg, scope) !== null;
  }
  if (spatialArgs(node)) {
    if (!isSpatialCondition(node, scope)) return false;
    (scope as { spatial: boolean }).spatial = true;
    return true;
  }
  if (!node.A_Expr) return false;

  const expr = node.A_Expr as {
    kind?: string;
    name?: Node[];
    lexpr?: Node;
    rexpr?: Node;
  };
  const { lexpr, rexpr } = expr;
  if (!lexpr || !rexpr) return false;
  const isConstant = (n: Node) => n.A_Const !== undefined;
  const isComparable = (n: Node) => {
    const column = rowSafeColumn(n, scope);
    return column !== null && ROW_SAFE_COMPARED_TYPES.has(column[1]);
  };
  // #1469: a text column LIKE a string constant that can't fail on a value.
  // An `ESCAPE` clause parses as a `like_escape` call and is refused here.
  if (
    expr.name?.length === 1 &&
    ROW_SAFE_LIKE_OPERATORS.has(str(expr.name[0]))
  ) {
    const pattern = (rexpr.A_Const as { sval?: { sval?: string } } | undefined)
      ?.sval?.sval;
    return (
      ["AEXPR_LIKE", "AEXPR_ILIKE", "AEXPR_OP"].includes(expr.kind ?? "") &&
      rowSafeColumn(lexpr, scope)?.[1] === "text" &&
      pattern !== undefined &&
      isWellFormedLikePattern(pattern)
    );
  }
  switch (expr.kind) {
    case "AEXPR_OP":
      return (
        expr.name?.length === 1 &&
        ROW_SAFE_OPERATORS.has(str(expr.name[0])) &&
        ((isComparable(lexpr) && isConstant(rexpr)) ||
          (isConstant(lexpr) && isComparable(rexpr)))
      );
    case "AEXPR_IN":
    case "AEXPR_BETWEEN":
    case "AEXPR_NOT_BETWEEN": {
      const items = (rexpr.List as { items?: Node[] } | undefined)?.items;
      return isComparable(lexpr) && !!items && items.every(isConstant);
    }
    default:
      return false;
  }
}

/** Parse one agent SQL statement with Postgres's own grammar. Throws
 *  `PORTAL_SQL_FORBIDDEN` on a syntax error or more than one statement. */
export function parsePortalSql(sql: string): ParsedPortalSql {
  let tree: { stmts?: Array<{ stmt?: Node }> };
  try {
    tree = parseSync(sql) as typeof tree;
  } catch (err) {
    throw new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `syntax error: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const stmts = tree.stmts ?? [];
  if (stmts.length !== 1 || !stmts[0]?.stmt) {
    throw new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      "exactly one statement is allowed"
    );
  }
  const statement = stmts[0].stmt;
  const out: Collector = {
    relations: new Set(),
    qualified: [],
    functions: new Set(),
    calls: [],
    intoOrLocking: false,
    hasSubquery: false,
  };
  walk(statement, new Set(), out);
  return {
    statement,
    statementType: Object.keys(statement)[0] ?? "",
    relations: out.relations,
    qualifiedRelations: out.qualified,
    functions: out.functions,
    calls: out.calls,
    needsImplicitLimit: computeNeedsImplicitLimit(statement),
    intoOrLocking: out.intoOrLocking,
    hasSubquery: out.hasSubquery,
  };
}

/**
 * #660, #1370: the functions agent SQL may call, derived from core's
 * `FUNCTION_LIBRARY`: everything else is rejected by name, and adding a
 * function is a reviewed registry entry. A construct (COALESCE) is SQL syntax
 * the parser never reports as a call, so it isn't listed. PostGIS functions
 * are the library's `spatial` family: an explicit list of **pure geometry**
 * functions (value in, value out). An `st_*` family rule once admitted
 * functions that take a *table name as text* and read that table with the
 * API role's privileges (`st_findextent` / `st_estimatedextent`), plus the
 * postgis_topology `st_*` functions that read and write topology tables by
 * name. `st_geometrytype`, `st_simplify` and `st_srid` also have
 * postgis_topology overloads; they are kept for their geometry use, and the
 * DB reader role (#660 PR 2) removes that residue. Schema-qualified calls are
 * rejected outright.
 */
/** #1370: the tool that gives a SQL function's signature. Text that sends
 *  the agent to it names it through this constant, and the tool that emits
 *  the text declares it as a companion (`tool-companions.guard.test.ts`). */
export const FUNCTION_LOOKUP_TOOL = "function_lookup";

const callableNames = (spatial: boolean): ReadonlySet<string> =>
  new Set(
    FUNCTION_LIBRARY.filter(
      (f) => !f.construct && (f.family === "spatial") === spatial
    ).map((f) => f.sqlName)
  );

export const PORTAL_SQL_ALLOWED_FUNCTIONS: ReadonlySet<string> =
  callableNames(false);

/** #660: the PostGIS functions agent SQL may call (the library's `spatial`
 *  family). */
export const POSTGIS_ALLOWED_FUNCTIONS: ReadonlySet<string> =
  callableNames(true);

const isAllowedFunction = (name: string) =>
  PORTAL_SQL_ALLOWED_FUNCTIONS.has(name) || POSTGIS_ALLOWED_FUNCTIONS.has(name);

/** #1370: library entries by the name a call to them parses as. */
const LIBRARY_BY_PARSED_NAME: ReadonlyMap<string, LibraryFunction> = new Map(
  FUNCTION_LIBRARY.filter(isLibraryFunction).map((f) => [
    f.parsedAs ?? f.sqlName,
    f,
  ])
);

/** "takes 2 arguments", "takes 3 to 5 arguments", "takes at least 2 arguments". */
function arityPhrase(f: LibraryFunction): string {
  const plural = (n: number) => `${n} argument${n === 1 ? "" : "s"}`;
  if (f.maxArity === null) return `takes at least ${plural(f.minArity)}`;
  if (f.minArity === f.maxArity) return `takes ${plural(f.minArity)}`;
  return `takes ${f.minArity} to ${plural(f.maxArity)}`;
}

/**
 * #660, #1370: every call must be unqualified and allowlisted, and a call to
 * a library function must pass an argument count its signature allows. A
 * refusal is `PORTAL_SQL_FORBIDDEN` with `details.reason`
 * (`schema_qualified_function`, `unknown_function`, `wrong_arity`), the
 * function and, for a library function, its signature. Messages name no
 * tool: they reach people (a view filter) and tools without
 * `function_lookup`; `sql_query`, which declares it, adds the pointer.
 */
export function assertFunctionCallsAllowed(parsed: ParsedPortalSql): void {
  for (const call of parsed.calls) {
    const fn = call.name;
    if (fn.includes(".")) {
      throw new ApiError(
        400,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `schema-qualified function not allowed: ${fn}`,
        { reason: "schema_qualified_function", function: fn }
      );
    }
    if (!isAllowedFunction(fn)) {
      throw new ApiError(
        400,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `function not allowed: ${fn}`,
        { reason: "unknown_function", function: fn }
      );
    }
    const entry = LIBRARY_BY_PARSED_NAME.get(fn);
    if (
      entry &&
      (call.argCount < entry.minArity ||
        (entry.maxArity !== null && call.argCount > entry.maxArity))
    ) {
      const signature = functionSignature(entry);
      throw new ApiError(
        400,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `${entry.name} ${arityPhrase(entry)}, got ${call.argCount}: ${signature}.`,
        { reason: "wrong_arity", function: entry.name, signature }
      );
    }
    entry?.params.forEach((param, i) => {
      if (!param.literal || i >= call.argCount) return;
      if (call.stringLiterals.has(i)) return;
      throw new ApiError(
        400,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `${entry.name}'s ${LITERAL_WORDING[param.literal]}, not a column or expression.`,
        {
          reason: "non_literal_argument",
          function: entry.name,
          signature: functionSignature(entry),
        }
      );
    });
  }
}

/** #1370: what a `literal` parameter must be, as a refusal says it. */
const LITERAL_WORDING: Record<
  NonNullable<LibraryFunction["params"][number]["literal"]>,
  string
> = {
  period_set_key: "set key must be a quoted set key such as 'calendar_quarter'",
};

/**
 * #1370: the distinct period-set keys a statement passes to the period
 * functions, so a pin or view saved with it registers the sets it uses.
 * Only literal keys exist: the gate refuses any other argument there.
 */
export function collectPeriodSetKeys(parsed: ParsedPortalSql): string[] {
  const keys = new Set<string>();
  for (const call of parsed.calls) {
    const entry = LIBRARY_BY_PARSED_NAME.get(call.name);
    entry?.params.forEach((param, i) => {
      const key = call.stringLiterals.get(i);
      if (param.literal === "period_set_key" && key !== undefined) {
        keys.add(key);
      }
    });
  }
  return [...keys];
}

/** #1370: the period-set keys a curated view's SQL filter names. The filter
 *  is a WHERE predicate, checked as one before it's stored. */
export function periodSetKeysOfFilter(filterSql: string | null): string[] {
  return filterSql
    ? collectPeriodSetKeys(parsePortalSqlExpression(filterSql, "where"))
    : [];
}

/** #1370: `details.reason` for a period-set key the org doesn't have. */
export const UNKNOWN_PERIOD_SET = "unknown_period_set";

/** #1370: the refusal for set keys the org doesn't have, on save, worded
 *  like the period functions' own (`periodSetError`). */
export function unknownPeriodSetError(
  keys: readonly string[],
  known: readonly string[]
): ApiError {
  return new ApiError(
    400,
    ApiCode.PORTAL_SQL_FORBIDDEN,
    `unknown period set: ${keys.map((k) => `'${k}'`).join(", ")}. Known: ${[...new Set(known)].sort().join(", ")}`,
    { reason: UNKNOWN_PERIOD_SET }
  );
}

/**
 * #1370: the period functions' refusal of a key the org doesn't have
 * (22023, `unknown period set: 'x'. Known: …`), raised as the query runs,
 * so it holds wherever SQL runs. Anything else returns null.
 */
export function periodSetError(
  code: string | undefined,
  message: string
): ApiError | null {
  if (code !== "22023" || !message.startsWith("unknown period set: ")) {
    return null;
  }
  return new ApiError(400, ApiCode.PORTAL_SQL_FORBIDDEN, message, {
    reason: UNKNOWN_PERIOD_SET,
  });
}

/** #1370: `details.reason` for a call whose arguments Postgres can't match. */
export const WRONG_ARGUMENT_TYPES = "wrong_argument_types";

/**
 * #1370: Postgres's own refusal of a call's argument types, as the gate's
 * refusals read. 42883 names the call (`function margin(text, integer) does
 * not exist`), so a library function's message gives its signature; 42804
 * from a polymorphic function (IF, SWITCH, MIN, MAX) names none. Anything
 * else (an operator's 42883, another 42804) returns null and is left alone.
 * Like the gate's, the message names no tool.
 */
export function functionTypeError(
  code: string | undefined,
  message: string
): ApiError | null {
  const cast = "Cast an argument to the type it needs, e.g. amount::numeric.";
  if (code === "42883") {
    const match = /^function ([a-z_][a-z0-9_.]*)\((.*)\) does not exist/i.exec(
      message
    );
    if (!match) return null;
    const called = `${match[1]!.toLowerCase()}(${match[2]})`;
    const bare = match[1]!.toLowerCase().split(".").pop()!;
    const entry = LIBRARY_BY_PARSED_NAME.get(bare);
    if (!entry) {
      return new ApiError(
        400,
        ApiCode.PORTAL_SQL_FORBIDDEN,
        `wrong argument types: ${called}. ${cast}`,
        { reason: WRONG_ARGUMENT_TYPES, function: bare }
      );
    }
    const signature = functionSignature(entry);
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `wrong argument types for ${entry.name}: ${called}; it takes ${signature}. ${cast}`,
      { reason: WRONG_ARGUMENT_TYPES, function: entry.name, signature }
    );
  }
  if (
    code === "42804" &&
    /arguments declared "any(element|compatible\w*)" are not all alike/i.test(
      message
    )
  ) {
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `wrong argument types: a function's values (IF's results, SWITCH's cases, MIN's or MAX's values) must share one type. ${cast}`,
      { reason: WRONG_ARGUMENT_TYPES }
    );
  }
  return null;
}

/** #1370: `details.reason` for a value Postgres rejected while running. */
export const DATA_ERROR = "data_error";
/** #1370: `details.reason` for OVER on a function that takes none. */
export const NOT_A_WINDOW_FUNCTION = "not_a_window_function";

/**
 * #1370: what each SQLSTATE class-22 code says. Postgres's own message can
 * quote the offending value (`invalid input syntax for type numeric:
 * "…"`), and a session view isn't a security barrier, so the planner may
 * evaluate a caller's cheap condition on a row the view's filter excludes:
 * the message could show a value the caller can't read. A fixed phrase
 * per code says what went wrong and never a value.
 */
const DATA_ERROR_PHRASES: Readonly<Record<string, string>> = {
  "22012": "division by zero",
  "22003": "a number out of range",
  "22008": "a date or time out of range",
  "22007": "text that can't be read as a date or time",
  "22P02": "text that can't be read as the type it's cast to",
  "22018": "text that can't be read as the type it's cast to",
  "22001": "text too long for its type",
  "22023": "an argument outside the values its function accepts",
};

/**
 * #1370: Postgres's run-time refusals of the query's own values and calls,
 * which otherwise reached the agent as a bare "Failed query". SQLSTATE
 * class 22 (division by zero, a date or number out of range, text a cast
 * can't read) gets a fixed phrase for its code, never Postgres's message
 * (see DATA_ERROR_PHRASES). 42809 "OVER specified, but irr is not a window
 * function" says which function and, for a library function, its
 * signature. Anything else returns null. Like the gate's, the messages
 * name no tool.
 */
export function executionValueError(
  code: string | undefined,
  message: string
): ApiError | null {
  if (code?.startsWith("22")) {
    const phrase =
      DATA_ERROR_PHRASES[code] ?? "a value its calculation can't take";
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `the query failed on a value: ${phrase}. Guard the value (NULLIF(divisor, 0), a range check) or cast it.`,
      { reason: DATA_ERROR, sqlstate: code }
    );
  }
  const over =
    code === "42809"
      ? /^OVER specified, but ([a-z_][a-z0-9_]*) is not a window function/i.exec(
          message
        )
      : null;
  if (over) {
    const bare = over[1]!.toLowerCase();
    const entry = LIBRARY_BY_PARSED_NAME.get(bare);
    const name = entry?.name ?? bare;
    const signature = entry ? ` It takes ${functionSignature(entry)}.` : "";
    return new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `${name} isn't a window or aggregate function, so it can't take OVER.${signature} Compute it per group with GROUP BY instead.`,
      {
        reason: NOT_A_WINDOW_FUNCTION,
        function: name,
        ...(entry ? { signature: functionSignature(entry) } : {}),
      }
    );
  }
  return null;
}

/** The synthetic relation a transform fragment is parsed against. */
/**
 * #667: splice validated SQL into a server-built wrapper on its own lines.
 *
 * The invariant every caller keeps: **execute exactly `cleaned`**, the text
 * the regex pre-filter and the AST gate saw, never the raw input. And splice
 * it through this fence, so nothing in it (e.g. a line comment the stripper
 * left for Postgres to honour) can share a line with, and swallow, the
 * wrapper's own text. With both, the stripper's fidelity to Postgres's lexer
 * only affects error messages, never what runs unchecked.
 */
export function fenceSql(cleaned: string): string {
  return `\n${cleaned}\n`;
}

const FRAGMENT_SOURCE = "__source";

/**
 * #644: the text `parsePortalSqlExpression(…, "where")` puts before the
 * fenced fragment. AST `location`s are UTF-8 byte offsets into the wrapped
 * statement, so a caller mapping them back onto the fragment subtracts this
 * prefix's byte length plus the fence's leading newline.
 */
export const WHERE_FRAGMENT_PREFIX = `SELECT 1 FROM ${FRAGMENT_SOURCE} WHERE TRUE AND (`;

/**
 * #660: parse an agent-supplied SQL *fragment* — a `transform_entity_records`
 * projection (`target`: `c_a * 2 AS x, upper(c_b) AS y`) or its source filter
 * (`where`) — as a scalar expression over the source row. It may reference no
 * relation (beyond the synthetic source it is wrapped against) and contain no
 * sub-select, so it can't read another table, let alone another org's; its
 * functions must pass the same allowlist as session SQL. Throws
 * `PORTAL_SQL_FORBIDDEN`.
 */
export function parsePortalSqlExpression(
  fragment: string,
  kind: "target" | "where"
): ParsedPortalSql {
  const parsed = parseFragment(fragment, kind);
  assertOneRowAtATime(parsed);
  if (kind === "where") assertAndOfTwo(parsed, isTrueConst);
  return parsed;
}

/** The checks every fragment gets: one scalar expression over the synthetic
 *  source, with allowlisted functions only. */
function parseFragment(
  fragment: string,
  kind: "target" | "where"
): ParsedPortalSql {
  const wrapped =
    kind === "target"
      ? `SELECT ${fenceSql(fragment)} FROM ${FRAGMENT_SOURCE}`
      : // #669: a TRUE sentinel conjunct, so the fragment's shape is checkable.
        `${WHERE_FRAGMENT_PREFIX}${fenceSql(fragment)})`;
  const parsed = parsePortalSql(wrapped);
  assertScalarOver(parsed, FRAGMENT_SOURCE);
  assertFunctionCallsAllowed(parsed);
  return parsed;
}

/** #1417: `details.reason` for an aggregate with no OVER in a transform
 *  projection. */
export const AGGREGATE_WITHOUT_OVER = "aggregate_without_over";

export interface ParsedTransformProjection {
  parsed: ParsedPortalSql;
  /** True when any call is windowed: the projection is computed once over
   *  the whole filtered source rather than a page at a time. */
  wholeSource: boolean;
}

/**
 * #1417: a `transform_entity_records` projection. The same scalar and
 * allowlist checks as `parsePortalSqlExpression(…, "target")`, but a window
 * function is allowed: it marks the projection whole-source, so the job
 * computes it over every filtered source row before writing. An aggregate
 * with no OVER is still refused: a projection has no GROUP BY, so it has no
 * group to aggregate over.
 */
export function parseTransformProjection(
  fragment: string
): ParsedTransformProjection {
  const parsed = parseFragment(fragment, "target");
  const call = parsed.calls.find(
    (c) =>
      !c.windowed &&
      (c.aggregateSyntax || isAggregate(c.name.split(".").pop()!, c.argCount))
  );
  if (call) {
    const name = call.name.split(".").pop()!;
    throw new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      `${name}() computes over many rows. Add OVER (PARTITION BY …) to compute it per group of records, or OVER () over every source record.`,
      { reason: AGGREGATE_WITHOUT_OVER, function: name }
    );
  }
  return { parsed, wholeSource: parsed.calls.some((c) => c.windowed) };
}

/**
 * #1417: window functions that ignore the frame and number or offset rows,
 * so tied rows get values in scan order whatever the frame says.
 */
const ROW_ORDER_WINDOW_FUNCTIONS = new Set([
  "row_number",
  "ntile",
  "lag",
  "lead",
]);

/** #1417: window functions that give tied rows one shared value by design. */
const PEER_WINDOW_FUNCTIONS = new Set([
  "rank",
  "dense_rank",
  "percent_rank",
  "cume_dist",
]);

/**
 * #1417: aggregates whose result doesn't depend on the order rows arrive in,
 * so a RANGE or GROUPS frame (the default included) gives tied rows the same,
 * well-defined value. Any other aggregate or value function (EMA, NPV, IRR,
 * first_value, last_value, nth_value, array_agg, string_agg) reads the tied
 * rows in scan order.
 */
const ORDER_FREE_AGGREGATES = new Set([
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "median",
  "stddev",
  "stddev_samp",
  "stddev_pop",
  "variance",
  "var_samp",
  "var_pop",
  "bool_and",
  "bool_or",
  "every",
  "bit_and",
  "bit_or",
  "corr",
  "covar_samp",
  "covar_pop",
]);

const FRAME_KEYWORDS = new Set(["rows", "range", "groups"]);

const SELECT_FENCE_PREFIX_BYTES = Buffer.byteLength("SELECT \n", "utf8");

const isWordByte = (b: number): boolean =>
  (b >= 0x30 && b <= 0x39) ||
  (b >= 0x41 && b <= 0x5a) ||
  (b >= 0x61 && b <= 0x7a) ||
  b === 0x5f ||
  b === 0x24 ||
  b >= 0x80;

/**
 * #1417: from a window's `(` at byte `open`, its matching `)` and the last
 * bare `ROWS`, `RANGE` or `GROUPS` word at its top level: the frame keyword
 * when a frame is written (a frame's offsets can't reference a column, and
 * EXCLUDE says GROUP, not GROUPS). Strings, quoted identifiers, dollar quotes and
 * comments are skipped, so nothing inside them counts.
 */
function scanWindow(
  buf: Buffer,
  open: number
): { close: number; frameAt: number } {
  let depth = 0;
  let frameAt = -1;
  let i = open;
  while (i < buf.length) {
    const b = buf[i]!;
    const next = buf[i + 1];
    if (b === 0x27) {
      // '…', with '' escapes; E'…' also takes backslash escapes.
      const p = buf[i - 1];
      const escapes =
        (p === 0x45 || p === 0x65) && !isWordByte(buf[i - 2] ?? 0x20);
      i++;
      while (i < buf.length) {
        if (escapes && buf[i] === 0x5c) i += 2;
        else if (buf[i] === 0x27 && buf[i + 1] === 0x27) i += 2;
        else if (buf[i] === 0x27) break;
        else i++;
      }
      i++;
    } else if (b === 0x22) {
      i++;
      while (i < buf.length) {
        if (buf[i] === 0x22 && buf[i + 1] === 0x22) i += 2;
        else if (buf[i] === 0x22) break;
        else i++;
      }
      i++;
    } else if (b === 0x2d && next === 0x2d) {
      while (i < buf.length && buf[i] !== 0x0a) i++;
    } else if (b === 0x2f && next === 0x2a) {
      let nest = 0;
      while (i < buf.length) {
        if (buf[i] === 0x2f && buf[i + 1] === 0x2a) {
          nest++;
          i += 2;
        } else if (buf[i] === 0x2a && buf[i + 1] === 0x2f) {
          i += 2;
          if (--nest === 0) break;
        } else i++;
      }
    } else if (b === 0x24 && !isWordByte(buf[i - 1] ?? 0x20)) {
      const tag = /^\$(?:[A-Za-z_\x80-\uffff][\w\x80-\uffff]*)?\$/.exec(
        buf.subarray(i, i + 64).toString("latin1")
      );
      if (!tag) {
        i++;
        continue;
      }
      const end = buf.indexOf(tag[0], i + tag[0].length, "latin1");
      i = end < 0 ? buf.length : end + tag[0].length;
    } else if (isWordByte(b) && !(b >= 0x30 && b <= 0x39)) {
      const start = i;
      while (i < buf.length && isWordByte(buf[i]!)) i++;
      if (
        depth === 1 &&
        FRAME_KEYWORDS.has(
          buf.subarray(start, i).toString("latin1").toLowerCase()
        )
      ) {
        frameAt = start;
      }
    } else if (b === 0x28) {
      depth++;
      i++;
    } else if (b === 0x29) {
      if (--depth === 0) return { close: i, frameAt };
      i++;
    } else i++;
  }
  throw new Error("tiebreakTransformWindows: unbalanced window");
}

const needsTiebreak = (c: ParsedFunctionCall): boolean => {
  const w = c.window;
  if (!w || w.named || w.endsOnRecordId || w.location < 0) return false;
  const name = c.name.split(".").pop()!;
  if (PEER_WINDOW_FUNCTIONS.has(name) || w.peerFrame) return false;
  if (ROW_ORDER_WINDOW_FUNCTIONS.has(name) || w.rowsFrame) return true;
  // RANGE or GROUPS, the default frame included: tied rows are peers. An
  // order-free aggregate gives peers one value; anything else reads them in
  // scan order. An unordered window is the whole partition, and ordering it
  // would turn it into a running one, so it's left as written.
  return w.ordered && !ORDER_FREE_AGGREGATES.has(name);
};

/**
 * #1417: a whole-source projection, with `entity_record_id` appended to the
 * ORDER BY of every window whose value would otherwise depend on the order
 * Postgres reads rows that tie on it:
 *
 * - `row_number`, `ntile`, `lag` and `lead`, whatever the frame;
 * - any function over a ROWS frame (a running sum ordered by region gave
 *   each tied record a value in scan order);
 * - an ordered window over a RANGE or GROUPS frame (the default included)
 *   whose function isn't an order-free aggregate: EMA, NPV, IRR,
 *   first_value, last_value, nth_value, array_agg, string_agg. Each tied
 *   record then gets its own running value, in record-id order.
 *
 * Left as written: the rank family (ties share a rank by design), an
 * order-free aggregate over RANGE or GROUPS (ties share one well-defined
 * value), a frame that treats ties as a unit on purpose (RANGE or GROUPS
 * with an offset, EXCLUDE GROUP or TIES), an unordered window (the whole partition)
 * and a named one. The id goes before a written frame, or before the `)`.
 * The record id is unique per source row, so the values no longer depend
 * on the plan. The result is checked by parsing it again.
 */
export function tiebreakTransformWindows(fragment: string): string {
  const { parsed } = parseTransformProjection(fragment);
  const targets = parsed.calls.filter(needsTiebreak);
  if (targets.length === 0) return fragment;
  const wrapped = Buffer.from(`SELECT ${fenceSql(fragment)}`, "utf8");
  const inserts = targets.map((c) => {
    const w = c.window!;
    const { close, frameAt } = scanWindow(wrapped, w.location);
    if (w.explicitFrame && frameAt < 0) {
      throw new Error("tiebreakTransformWindows: frame not found");
    }
    const at = w.explicitFrame ? frameAt : close;
    const text = w.ordered
      ? ` , "entity_record_id" `
      : ` ORDER BY "entity_record_id" `;
    return { at: at - SELECT_FENCE_PREFIX_BYTES, text };
  });
  let out = Buffer.from(fragment, "utf8");
  for (const { at, text } of inserts.sort((a, b) => b.at - a.at)) {
    out = Buffer.concat([
      out.subarray(0, at),
      Buffer.from(text, "utf8"),
      out.subarray(at),
    ]);
  }
  const rewritten = out.toString("utf8");
  if (parseTransformProjection(rewritten).parsed.calls.some(needsTiebreak)) {
    throw new Error("tiebreakTransformWindows: a window kept its ties");
  }
  return rewritten;
}

/** #1370: `details.reason` for an aggregate or window function in a
 *  fragment that is evaluated one row at a time. */
export const ROW_SET_FUNCTION = "row_set_function";

/**
 * #1370: a fragment is evaluated on one row at a time (a transform reads its
 * source a page at a time), so a function over many rows is refused. An
 * aggregate would be rejected by Postgres anyway; a window function would
 * run, but over one page, so a running value (EMA, a rolling average)
 * restarts at every page boundary and is quietly wrong past the first. A
 * dual-form function (IRR over an array) passes: over a row's array it's
 * scalar, and over a column Postgres refuses it as an aggregate.
 */
function assertOneRowAtATime(parsed: ParsedPortalSql): void {
  const call = parsed.calls.find(
    (c) =>
      c.windowed ||
      c.aggregateSyntax ||
      isAggregate(c.name.split(".").pop()!, c.argCount)
  );
  if (!call) return;
  const name = call.name.split(".").pop()!;
  throw new ApiError(
    400,
    ApiCode.PORTAL_SQL_FORBIDDEN,
    `${name}() ${call.windowed ? "with OVER" : ""}`.trim() +
      " computes over many rows, but this expression is evaluated on one row at a time. Compute it in a query instead.",
    { reason: ROW_SET_FUNCTION, function: name }
  );
}

type AstNode = Record<string, unknown>;

const isTrueConst = (n: AstNode): boolean =>
  (n.A_Const as { boolval?: { boolval?: boolean } } | undefined)?.boolval
    ?.boolval === true;

/**
 * #671: the predicate `"<column>" <op> …`, used to identify a server-built
 * conjunct in a WHERE (the org filter, or a keyset cursor).
 */
export const isColumnComparison =
  (column: string, op: string) =>
  (n: AstNode): boolean => {
    const e = n.A_Expr as
      | {
          kind?: string;
          name?: Array<{ String?: { sval?: string } }>;
          lexpr?: {
            ColumnRef?: { fields?: Array<{ String?: { sval?: string } }> };
          };
        }
      | undefined;
    const fields = e?.lexpr?.ColumnRef?.fields;
    return (
      e?.kind === "AEXPR_OP" &&
      e.name?.[0]?.String?.sval === op &&
      fields?.length === 1 &&
      fields[0]?.String?.sval === column
    );
  };

/**
 * #669: the predicate `"<column>" = …`, used to identify the server's own
 * conjunct (e.g. the org filter) at the head of a WHERE.
 */
export const isColumnEquality = (column: string) =>
  isColumnComparison(column, "=");

/**
 * #669: a filter fragment spliced as `<server conjunct> AND (<fragment>)` may
 * only narrow the rows. Its contents are checked elsewhere; this checks its
 * SHAPE in Postgres's own parse tree. The WHERE root must be an AND of exactly
 * two args, the first the server's conjunct. A fragment that stays inside its
 * parentheses is always one arg, even with its own OR or AND inside. One that
 * closes them and opens an OR branch turns the root into an OR. One that
 * AND-s more conditions outside them adds a third arg. Both are refused.
 */
export function assertAndOfTwo(
  parsed: ParsedPortalSql,
  isFirst: (n: AstNode) => boolean
): void {
  assertConjunction(parsed, [isFirst, () => true]);
}

/**
 * #671: the general form of {@link assertAndOfTwo}. The WHERE root must be an
 * AND of exactly `conjuncts.length` args, each matching its predicate in order.
 * The keyset-paged source read is `org AND (<fragment>) AND <cursor>`: a
 * fragment that stays in its parentheses is one arg (Postgres flattens only the
 * left-nested AND chain, never a parenthesised one), so escaping it adds args
 * or turns the root into an OR. It can't stand in for the cursor either,
 * because the server's cursor is always the last arg. One expected conjunct
 * (#1470: the org filter alone) is the WHERE itself.
 */
export function assertConjunction(
  parsed: ParsedPortalSql,
  conjuncts: Array<(n: AstNode) => boolean>
): void {
  const where = (parsed.statement as { SelectStmt?: { whereClause?: AstNode } })
    .SelectStmt?.whereClause;
  const and = where?.BoolExpr as
    | { boolop?: string; args?: AstNode[] }
    | undefined;
  const matches =
    conjuncts.length === 1
      ? !!where && conjuncts[0]!(where)
      : !!and &&
        and.boolop === "AND_EXPR" &&
        and.args?.length === conjuncts.length &&
        conjuncts.every((match, i) => match(and.args![i]!));
  if (!matches) {
    throw new ApiError(
      400,
      ApiCode.PORTAL_SQL_FORBIDDEN,
      "the source filter must be a single condition: it can narrow the rows but can't escape its parentheses"
    );
  }
}

/**
 * #671: the framing columns `BulkTransformService.runBatch` adds around the
 * agent's projection. The processor reads them back by name: `__src_key` (the
 * upsert key), `__source_row` (source values for `source_column` writes) and
 * `__cursor` (the keyset position). A projection alias with one of these names
 * would shadow the server's column in the returned row and could steer the
 * cursor, so they are reserved.
 */
export const TRANSFORM_FRAMING_ALIASES = [
  "__src_key",
  "__source_row",
  "__cursor",
] as const;

/** The top-level SELECT's output names (Postgres-folded). */
function targetAliases(parsed: ParsedPortalSql): string[] {
  const targets =
    (
      parsed.statement as {
        SelectStmt?: { targetList?: Array<{ ResTarget?: { name?: string } }> };
      }
    ).SelectStmt?.targetList ?? [];
  return targets
    .map((t) => t.ResTarget?.name)
    .filter((n): n is string => typeof n === "string");
}

function framingAliasError(alias: string): ApiError {
  return new ApiError(
    400,
    ApiCode.PORTAL_SQL_FORBIDDEN,
    `the projection can't use the reserved alias "${alias}"`
  );
}

/** #671 pre-flight: a parsed projection names none of the framing aliases. */
export function assertNoFramingAliases(projection: ParsedPortalSql): void {
  const reserved = new Set<string>(TRANSFORM_FRAMING_ALIASES);
  const clash = targetAliases(projection).find((a) => reserved.has(a));
  if (clash) throw framingAliasError(clash);
}

/** #671 runtime: runBatch's exact statement names each framing alias once. */
export function assertFramingAliasesOnce(statement: ParsedPortalSql): void {
  const aliases = targetAliases(statement);
  for (const reserved of TRANSFORM_FRAMING_ALIASES) {
    if (aliases.filter((a) => a === reserved).length !== 1) {
      throw framingAliasError(reserved);
    }
  }
}

/**
 * #660: a statement built around agent SQL may read only `sourceRelation` —
 * a single SELECT, no sub-select, no schema-qualified name, no other relation.
 * Shared by the fragment parser and `BulkTransformService`, which re-checks
 * the exact SQL it is about to run.
 */
export function assertScalarOver(
  parsed: ParsedPortalSql,
  sourceRelation: string
): void {
  const forbidden = (m: string) =>
    new ApiError(400, ApiCode.PORTAL_SQL_FORBIDDEN, m);
  if (parsed.statementType !== "SelectStmt") {
    throw forbidden(`statement not allowed: ${parsed.statementType}`);
  }
  if (parsed.hasSubquery) {
    throw forbidden("subqueries are not allowed in a transform expression");
  }
  const [qualified] = parsed.qualifiedRelations;
  if (qualified) {
    throw forbidden(`schema-qualified relation not allowed: ${qualified}`);
  }
  for (const rel of parsed.relations) {
    if (rel !== sourceRelation) throw forbidden(`unknown entity: ${rel}`);
  }
}
