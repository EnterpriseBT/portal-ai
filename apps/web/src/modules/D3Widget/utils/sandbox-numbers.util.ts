import { resultNumberDisplays } from "@portalai/core/utils";

import type { ResultColumnUnit } from "@portalai/core/utils";
import type { SandboxNumbers } from "./bridge.util";

/** Result column types that hold numbers (#1349). */
const NUMBER_TYPES = new Set([
  "numeric",
  "integer",
  "bigint",
  "smallint",
  "real",
  "double precision",
]);

/**
 * #1349: what a chart's frame needs to know about a result's numbers: the
 * numeric columns, from a handle's schema or an inline result's
 * `numberColumns`, and the display of each one read from an entity's number
 * column, for `api.format`.
 */
export function sandboxNumbers(source: {
  schema?: ReadonlyArray<{ name: string; type: string } & ResultColumnUnit>;
  numberColumns?: Readonly<Record<string, ResultColumnUnit>>;
}): SandboxNumbers {
  const columns = source.schema
    ? source.schema.filter((c) => NUMBER_TYPES.has(c.type)).map((c) => c.name)
    : Object.keys(source.numberColumns ?? {});
  return { columns, displays: resultNumberDisplays(source) };
}
