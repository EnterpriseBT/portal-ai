import { z } from "zod";
import { tool } from "ai";

import { searchFunctions } from "@portalai/core/content";
import {
  LIBRARY_FAMILIES,
  functionSignature,
  isLibraryFunction,
  type FunctionEntry,
  type FunctionFamily,
} from "@portalai/core/registries";

import { Tool } from "../types/tools.js";

/** Every family a function can belong to, library and SQL alike. */
const FAMILIES = [
  ...LIBRARY_FAMILIES,
  "sql",
  "spatial",
] as const satisfies readonly FunctionFamily[];

export const FunctionLookupInputSchema = z
  .object({
    query: z
      .string()
      .min(1)
      .max(120)
      .describe(
        'A function name or what it does: "PMT", "loan payment", "debt service coverage".'
      ),
    family: z
      .enum(FAMILIES)
      .optional()
      .describe("Only functions in this family."),
  })
  .strict();

/** How many matches one lookup returns. */
export const FUNCTION_LOOKUP_LIMIT = 5;

const toMatch = (e: FunctionEntry) =>
  isLibraryFunction(e)
    ? {
        name: e.name,
        family: e.family,
        signature: functionSignature(e),
        description: e.description,
        example: e.example,
        ...(e.scalarForm ? { alsoCallableAs: e.scalarForm } : {}),
        returns: e.returns,
        nullWhen: e.nullWhen,
        volatile: e.volatile,
      }
    : {
        name: e.name,
        family: e.family,
        signature: null,
        description: e.description,
        example: null,
        returns: null,
        nullWhen: null,
        volatile: e.volatile,
      };

/**
 * #1370: searches the SQL function library. A companion of `sql_query`
 * (its capability's `companions`), built whenever `sql_query` is.
 */
export class FunctionLookupTool extends Tool<typeof FunctionLookupInputSchema> {
  slug = "function_lookup";
  name = "Function Lookup";
  description =
    "Search the SQL function library by name or purpose; returns signatures, an example and when each returns NULL. Use before calling a function you haven't used.";

  get schema() {
    return FunctionLookupInputSchema;
  }

  build() {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        const all = searchFunctions(input.query, { family: input.family });
        if (all.length === 0) {
          return { matches: [], total: 0, families: FAMILIES };
        }
        return {
          matches: all
            .slice(0, FUNCTION_LOOKUP_LIMIT)
            .map((m) => toMatch(m.entry)),
          total: all.length,
        };
      },
    });
  }
}
