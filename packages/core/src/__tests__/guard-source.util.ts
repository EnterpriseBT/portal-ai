import { readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * Source-scanning helpers for core's guard tests (#1407), mirroring web's
 * `apps/web/src/__tests__/guard-source.util.ts`. Not a test file itself: Jest
 * only collects `*.test.ts(x)`.
 */

/** Every `.ts`/`.tsx` under `dir`, skipping tests and stories. */
export const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      return name === "__tests__" || name === "stories"
        ? []
        : sourceFiles(full);
    }
    return /\.tsx?$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name)
      ? [full]
      : [];
  });

/**
 * The source with every string, template literal and comment body replaced
 * by spaces (same length), so a call named in one isn't counted.
 */
export function blankLiterals(source: string): string {
  const out = source.split("");
  let i = 0;
  const blank = (from: number, to: number) => {
    for (let j = from; j < to; j++) if (out[j] !== "\n") out[j] = " ";
  };
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      blank(i, stop);
      i = stop;
    } else if (c === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      blank(i, stop);
      i = stop;
    } else if (c === '"' || c === "'" || c === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) {
        if (source[j] === "\\") j++;
        j++;
      }
      blank(i + 1, j);
      i = j + 1;
    } else {
      i++;
    }
  }
  return out.join("");
}
