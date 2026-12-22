/**
 * #1370: units for result columns computed by a library function.
 *
 * `describeResultColumns` gives a column projected straight from an entity
 * view its source's unit, from the row description. A computed column has
 * none, unless it is a call to a library function whose `unit` rule says
 * where its unit comes from: `PMT(rate, nper, amount)` is in `amount`'s
 * unit (`same_as`), `PER_UNIT(rent, area)` in "rent's / area's" (`per`).
 *
 * This module reads that from the parsed statement, without the database:
 * `unitTargets` turns the target list into one `UnitExpr` per result
 * column, and `resolveUnits` evaluates them against the units of the view
 * columns they name. It gives up (every column stays as described) on
 * anything it can't line up with the result: a `*`, a set operation, or a
 * target count other than the field count. Any column it can't resolve
 * keeps no unit, as today: a unit is a label, never a guess.
 */
import {
  BUILTIN_UNITS,
  FUNCTION_LIBRARY,
  isLibraryFunction,
  type FunctionUnitRule,
} from "@portalai/core/registries";

import { parsePortalSql } from "./portal-sql-parse.util.js";

/** What a result column's unit is computed from. */
export type UnitExpr =
  | { kind: "column"; qualifier: string | null; column: string }
  | {
      kind: "call";
      rule: FunctionUnitRule;
      args: ReadonlyArray<UnitExpr | null>;
    };

/** A relation the statement's FROM names, by the name the SQL refers to it. */
export interface UnitRelation {
  relname: string;
  /** The alias, or the relname when there is none. */
  refName: string;
}

export interface UnitTargets {
  /** One per result column; null where no unit can be computed. */
  targets: ReadonlyArray<UnitExpr | null>;
  relations: ReadonlyArray<UnitRelation>;
  /** The FROM has a source that isn't a plain relation (a subquery, a
   *  function), so an unqualified column might come from it. */
  opaqueSources: boolean;
}

/** A column's unit, as `_meta_columns` gives it. */
export interface ColumnUnit {
  unit: string | null;
  currency: string | null;
}

type Node = Record<string, unknown>;

const RULES: ReadonlyMap<string, FunctionUnitRule> = new Map([
  ...FUNCTION_LIBRARY.filter(isLibraryFunction)
    .filter((f) => f.unit.kind !== "unitless")
    .map((f) => [f.parsedAs ?? f.sqlName, f.unit] as const),
  // #1370: an array of a column's values keeps its unit, so the array
  // forms over rows (`PERCENTILE(array_agg(rent), 0.9)`, XNPV) do too.
  ["array_agg", { kind: "same_as", arg: 1 } as const],
]);

const str = (n: unknown): string =>
  ((n as { String?: { sval?: string } })?.String?.sval ?? "").toString();

function unitExpr(node: unknown): UnitExpr | null {
  const n = (node ?? {}) as Node;
  if (n.ColumnRef) {
    const fields = ((n.ColumnRef as { fields?: unknown[] }).fields ?? []).map(
      str
    );
    if (fields.some((f) => f === "")) return null; // `*`
    if (fields.length === 1) {
      return { kind: "column", qualifier: null, column: fields[0]! };
    }
    if (fields.length === 2) {
      return { kind: "column", qualifier: fields[0]!, column: fields[1]! };
    }
    return null;
  }
  if (n.TypeCast) return unitExpr((n.TypeCast as { arg?: unknown }).arg);
  if (n.FuncCall) {
    const fc = n.FuncCall as { funcname?: unknown[]; args?: unknown[] };
    const parts = (fc.funcname ?? []).map(str).map((p) => p.toLowerCase());
    if (parts.length !== 1) return null;
    const rule = RULES.get(parts[0]!);
    if (!rule) return null;
    return { kind: "call", rule, args: (fc.args ?? []).map(unitExpr) };
  }
  return null;
}

function collectFrom(
  node: unknown,
  out: { relations: UnitRelation[]; opaque: boolean }
): void {
  const n = (node ?? {}) as Node;
  if (n.RangeVar) {
    const rv = n.RangeVar as {
      relname?: string;
      schemaname?: string;
      alias?: { aliasname?: string };
    };
    if (!rv.relname || rv.schemaname) {
      out.opaque = true;
      return;
    }
    out.relations.push({
      relname: rv.relname,
      refName: rv.alias?.aliasname ?? rv.relname,
    });
    return;
  }
  if (n.JoinExpr) {
    const j = n.JoinExpr as { larg?: unknown; rarg?: unknown };
    collectFrom(j.larg, out);
    collectFrom(j.rarg, out);
    return;
  }
  out.opaque = true;
}

/**
 * The unit expression of each result column of `statementSql`, or null when
 * the statement's targets can't be lined up with its `fieldCount` result
 * columns.
 */
export function unitTargets(
  statementSql: string,
  fieldCount: number
): UnitTargets | null {
  let statement: Node;
  try {
    statement = parsePortalSql(statementSql).statement as Node;
  } catch {
    return null;
  }
  const select = statement.SelectStmt as
    | { targetList?: unknown[]; fromClause?: unknown[]; op?: string }
    | undefined;
  if (!select || (select.op && select.op !== "SETOP_NONE")) return null;
  const targetList = select.targetList ?? [];
  if (targetList.length !== fieldCount) return null;
  const values = targetList.map(
    (t) => (t as { ResTarget?: { val?: unknown } }).ResTarget?.val
  );
  const isStar = (v: unknown) =>
    (
      ((v as Node)?.ColumnRef as { fields?: unknown[] } | undefined)?.fields ??
      []
    ).some((f) => (f as Node).A_Star !== undefined);
  if (values.some(isStar)) return null;

  const from = { relations: [] as UnitRelation[], opaque: false };
  for (const item of select.fromClause ?? []) collectFrom(item, from);
  return {
    targets: values.map((v) => {
      const expr = unitExpr(v);
      return expr?.kind === "call" ? expr : null;
    }),
    relations: from.relations,
    opaqueSources: from.opaque,
  };
}

/** Every (relation, column) a set of targets names, for one lookup. */
export function referencedColumns(
  targets: UnitTargets
): Array<{ relname: string; column: string }> {
  const out = new Map<string, { relname: string; column: string }>();
  const visit = (e: UnitExpr | null) => {
    if (!e) return;
    if (e.kind === "call") {
      e.args.forEach(visit);
      return;
    }
    for (const rel of candidates(targets, e)) {
      out.set(`${rel.relname}\u0000${e.column}`, {
        relname: rel.relname,
        column: e.column,
      });
    }
  };
  targets.targets.forEach(visit);
  return [...out.values()];
}

function candidates(
  targets: UnitTargets,
  ref: { qualifier: string | null }
): UnitRelation[] {
  return ref.qualifier === null
    ? [...targets.relations]
    : targets.relations.filter((r) => r.refName === ref.qualifier);
}

const BUILTIN_SUFFIX: ReadonlyMap<string, string> = new Map(
  BUILTIN_UNITS.map((u) => [u.key, u.suffix])
);

/**
 * Each result column's computed unit, or null. `lookup` gives a view
 * column's unit (`_meta_columns`), or undefined when the relation has no
 * such column.
 */
export function resolveUnits(
  targets: UnitTargets,
  lookup: (relname: string, column: string) => ColumnUnit | undefined
): Array<ColumnUnit | null> {
  const column = (
    e: Extract<UnitExpr, { kind: "column" }>
  ): ColumnUnit | null => {
    if (e.qualifier === null && targets.opaqueSources) return null;
    const found = candidates(targets, e)
      .map((r) => lookup(r.relname, e.column))
      .filter((u): u is ColumnUnit => u !== undefined);
    // Exactly one relation has it; anything else Postgres would have read
    // from somewhere this can't see, or refused as ambiguous.
    return found.length === 1 && found[0]!.unit ? found[0]! : null;
  };
  const evaluate = (e: UnitExpr | null): ColumnUnit | null => {
    if (!e) return null;
    if (e.kind === "column") return column(e);
    const arg = (n: number) => evaluate(e.args[n - 1] ?? null);
    switch (e.rule.kind) {
      case "same_as":
        return arg(e.rule.arg);
      case "builtin": {
        const suffix = BUILTIN_SUFFIX.get(e.rule.key);
        return suffix ? { unit: suffix, currency: null } : null;
      }
      case "per": {
        const num = arg(e.rule.numerator);
        const den = arg(e.rule.denominator);
        // A rate over a named unit: "USD / sq ft". A rate of a rate, or a
        // currency over a currency, isn't a unit the app writes.
        if (!num?.unit || !den?.unit) return null;
        if (num.unit.includes(" / ") || den.unit.includes(" / ")) return null;
        if (den.currency) return null;
        return { unit: `${num.unit} / ${den.unit}`, currency: num.currency };
      }
      default:
        return null;
    }
  };
  return targets.targets.map(evaluate);
}
