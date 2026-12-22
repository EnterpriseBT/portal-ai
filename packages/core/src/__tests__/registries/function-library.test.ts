import { describe, it, expect } from "@jest/globals";

import {
  FUNCTION_LIBRARY,
  FunctionNameSchema,
  LIBRARY_FAMILIES,
  findFunction,
  functionSignature,
  isLibraryFunction,
  isReservedFunctionName,
  type LibraryFunction,
} from "../../registries/function-library.js";
import { BUILTIN_UNITS } from "../../registries/units.js";

const library = FUNCTION_LIBRARY.filter(isLibraryFunction);

describe("FUNCTION_LIBRARY invariants", () => {
  it("names each SQL function once, lower case and unqualified", () => {
    const names = FUNCTION_LIBRARY.map((f) => f.sqlName);
    expect(new Set(names).size).toBe(names.length);
    for (const f of FUNCTION_LIBRARY) {
      expect(f.sqlName).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(f.name).toBe(f.sqlName.toUpperCase());
    }
  });

  it("gives every entry a one-line description", () => {
    for (const f of FUNCTION_LIBRARY) {
      expect(f.description.length).toBeGreaterThan(0);
      expect(f.description).not.toContain("\n");
    }
  });

  it("keeps library and compact families apart", () => {
    for (const f of FUNCTION_LIBRARY) {
      const listed = (LIBRARY_FAMILIES as readonly string[]).includes(f.family);
      expect(isLibraryFunction(f)).toBe(listed);
      if (!listed) expect(f.implementation).toBe("native");
    }
  });

  it("derives arity from the parameters, optional ones trailing", () => {
    for (const f of library) {
      const firstOptional = f.params.findIndex((p) => p.optional);
      if (firstOptional >= 0) {
        for (const p of f.params.slice(firstOptional))
          expect(p.optional).toBe(true);
      }
      const variadic = f.params.findIndex((p) => p.variadic);
      if (variadic >= 0) expect(variadic).toBe(f.params.length - 1);
      expect(f.minArity).toBeLessThanOrEqual(f.maxArity ?? Infinity);
      expect(f.minArity).toBe(f.params.filter((p) => !p.optional).length);
    }
  });

  it("points every unit rule at a real parameter or built-in unit", () => {
    const units = new Set(BUILTIN_UNITS.map((u) => u.key));
    const inRange = (f: LibraryFunction, n: number) =>
      n >= 1 && n <= f.params.length;
    for (const f of library) {
      const u = f.unit;
      if (u.kind === "same_as") expect(inRange(f, u.arg)).toBe(true);
      if (u.kind === "per") {
        expect(inRange(f, u.numerator)).toBe(true);
        expect(inRange(f, u.denominator)).toBe(true);
      }
      if (u.kind === "builtin") expect(units.has(u.key)).toBe(true);
    }
  });

  it("types a literal parameter as a string", () => {
    for (const f of library) {
      for (const p of f.params) if (p.literal) expect(p.type).toBe("string");
    }
  });

  it("gives every library entry an example that calls it", () => {
    for (const f of library) {
      expect(f.example.toUpperCase()).toContain(`${f.name}(`);
    }
  });

  it("marks clock-dependent functions volatile", () => {
    expect(findFunction("now")?.volatile).toBe(true);
    expect(findFunction("random")?.volatile).toBe(true);
    expect(findFunction("round")?.volatile).toBe(false);
  });
});

describe("findFunction", () => {
  it("is case-insensitive and prefers the full library entry", () => {
    const round = findFunction("ROUND");
    expect(round?.family).toBe("math");
    expect(findFunction("round")).toBe(round);
    expect(findFunction("st_area")?.family).toBe("spatial");
    expect(findFunction("no_such_fn")).toBeUndefined();
  });

  it("records grammar rewrites and constructs", () => {
    expect(findFunction("trim")?.parsedAs).toBe("btrim");
    expect(findFunction("coalesce")?.construct).toBe(true);
  });
});

describe("functionSignature", () => {
  const sig = (name: string) =>
    functionSignature(findFunction(name) as LibraryFunction);

  it("brackets optional parameters", () => {
    expect(sig("round")).toBe("ROUND(number, [digits])");
    expect(sig("now")).toBe("NOW()");
  });

  it("marks a repeating last parameter", () => {
    expect(sig("concat")).toBe("CONCAT(value, …)");
  });
});

describe("reserved names", () => {
  it("reserves every function name, in any case, and the names calls parse as", () => {
    expect(isReservedFunctionName("ROUND")).toBe(true);
    expect(isReservedFunctionName("Sum")).toBe(true);
    expect(isReservedFunctionName("st_area")).toBe(true);
    expect(isReservedFunctionName("btrim")).toBe(true);
    expect(isReservedFunctionName("net_revenue")).toBe(false);
  });

  it("validates a function name", () => {
    expect(FunctionNameSchema.safeParse("upper").success).toBe(true);
    expect(FunctionNameSchema.safeParse("UPPER").success).toBe(true);
    expect(FunctionNameSchema.safeParse("nope").success).toBe(false);
  });
});
