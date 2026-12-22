import { z } from "zod";
import { tool } from "ai";

import {
  toModelAttribution,
  type AiModelAttribution,
} from "@portalai/core/registries";

import {
  NAME_MAX_LENGTH,
  tooLongMessage,
  type ResultNumberColumns,
} from "@portalai/core/contracts";

import { Tool } from "../types/tools.js";
import { CAPPED_RESULT_RULE } from "./capped-result-rule.util.js";
import { resolveSqlDelivery as defaultResolveSqlDelivery } from "./result-sink.js";
import {
  AI_CALL_ERROR_MESSAGES,
  AiCallError,
  AiService,
  type AiSelection,
} from "../services/ai.service.js";
import { AiModelSelectionService } from "../services/ai-model-selection.service.js";
import { validateProgram, stripProgramFence } from "./visualize-d3.validate.js";
import { createLogger } from "../utils/logger.util.js";
import {
  VISUALIZE_D3_CODEGEN_SYSTEM,
  buildCodegenPrompt,
  type CodegenSchemaColumn,
} from "../prompts/visualize-d3.prompt.js";

// -- Tool input --------------------------------------------------------------
//
// The agent supplies INTENT, not a program: the dedicated codegen sub-call
// (#269) synthesizes the D3 program from the data shape + instruction.

const InputSchema = z.object({
  sql: z.string().describe("SQL query to fetch the visualization data"),
  instruction: z
    .string()
    .min(1)
    .describe(
      "What to visualize: chart type, which result columns map to which encodings, and any emphasis."
    ),
  title: z
    .string()
    .max(NAME_MAX_LENGTH, tooLongMessage("Title", NAME_MAX_LENGTH))
    .optional(),
});

const logger = createLogger({ module: "visualize-d3.tool" });

/** Total codegen attempts = 1 + MAX_CODEGEN_RETRIES. */
const MAX_CODEGEN_RETRIES = 2;

/** Injectable dependencies (test seam; mirrors the DI style used elsewhere). */
export interface VisualizeD3Deps {
  resolveSqlDelivery?: typeof defaultResolveSqlDelivery;
}

interface DerivedShape {
  schema: CodegenSchemaColumn[];
  samplePeek: Array<Record<string, unknown>>;
  /** Inline rows to bind into the block (inline delivery only). */
  rows: Array<Record<string, unknown>> | null;
  /** #1349: the inline result's number columns (inline delivery only). */
  numberColumns: ResultNumberColumns | null;
}

/** Result column types the sandbox hands to a program as numbers (#1349). */
const NUMBER_TYPES = new Set([
  "numeric",
  "integer",
  "bigint",
  "smallint",
  "real",
  "double precision",
]);

const inferType = (v: unknown): string =>
  v === null || v === undefined
    ? "unknown"
    : typeof v === "number"
      ? "number"
      : typeof v === "boolean"
        ? "boolean"
        : "string";

function deriveShape(
  delivery: Awaited<ReturnType<typeof defaultResolveSqlDelivery>>
): DerivedShape {
  if (delivery.kind === "handle") {
    const env = delivery.envelope;
    return {
      schema: env.schema.map((c) => ({
        name: c.name,
        // #1349: the sandbox hands numeric columns to the program as numbers.
        type: NUMBER_TYPES.has(c.type) ? "number" : c.type,
        unit: c.unit ?? null,
        scale: c.scale ?? null,
      })),
      samplePeek: env.samplePeek ?? [],
      rows: null,
      numberColumns: null,
    };
  }
  const result = delivery.result as {
    rows?: Array<Record<string, unknown>>;
    sample?: Array<Record<string, unknown>>;
    numberColumns?: ResultNumberColumns;
  };
  const rows = result.rows ?? result.sample ?? [];
  const first = rows[0] ?? {};
  const numberColumns = result.numberColumns ?? null;
  const schema: CodegenSchemaColumn[] = Object.keys(first).map((name) => {
    const number = numberColumns?.[name];
    return number
      ? { name, type: "number", unit: number.unit, scale: number.scale }
      : {
          name,
          type: inferType((first as Record<string, unknown>)[name]),
          unit: null,
          scale: null,
        };
  });
  return { schema, samplePeek: rows.slice(0, 10), rows, numberColumns };
}

/**
 * Units charged per successful call (#499). The class-baseline expensive unit
 * is a bulk-geocode row (≈$0.00075 vendor); one d3 codegen is an Opus 4.8
 * call (≈$0.06 modeled — see docs/TIER_PRICING_MODEL.md §1), an ~80× ratio.
 * Charging the ratio keeps per-unit vendor cost uniform across the class,
 * which is what makes the tier ceilings meaningful. Registered as a cost
 * resolver at tool build (tools.service.ts). Retries within one call are NOT
 * charged extra (charge is per successful call; total failures charge 0 —
 * bill-on-success); each codegen call logs its token usage as `ai.usage` (#1172), so the next
 * pricing-model re-run can replace this modeled ratio with measurement.
 */
export const VISUALIZE_D3_UNITS_PER_CALL = 80;

export class VisualizeD3Tool extends Tool<typeof InputSchema> {
  slug = "visualize_d3";
  name = "Visualize (D3)";
  description =
    "Render an interactive D3 visualization from a SQL query. Describe the chart (type, encodings, emphasis) in `instruction`; the program is generated for you. " +
    "Charts use the theme's accessible palette and label their series: you don't choose colours. Do not add a LIMIT: result size is handled automatically. " +
    CAPPED_RESULT_RULE +
    " " +
    "Each call charges 80 usage units from the expensive allocation, the heaviest single charge, so prefer one well-specified call over iterating.";

  get schema() {
    return InputSchema;
  }

  build(
    stationId: string,
    organizationId: string,
    userId: string,
    deps: VisualizeD3Deps = {}
  ) {
    const resolveSqlDelivery =
      deps.resolveSqlDelivery ?? defaultResolveSqlDelivery;
    // Codegen runs on the chart_codegen model role (#1172): Opus 4.8 at
    // high reasoning effort by default, which VISUALIZE_D3_UNITS_PER_CALL
    // was sized from.
    // The turn's abort signal rides along, so an aborted turn stops a
    // codegen call instead of leaving it running (and billed).
    // #1179: the block names the model that wrote its program.
    const generateCode = async (args: {
      system: string;
      prompt: string;
      abortSignal?: AbortSignal;
      selection: AiSelection | null;
    }) => {
      const { result, attribution } = await AiService.generateText({
        role: "chart_codegen",
        organizationId,
        ...args,
      });
      return { text: result.text, model: toModelAttribution(attribution) };
    };

    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input, options) => {
        const { sql, instruction, title } = this.validate(input);

        const delivery = await resolveSqlDelivery(
          { sql },
          { stationId, organizationId, userId }
        );
        const { schema, samplePeek, rows, numberColumns } =
          deriveShape(delivery);
        const numberColumnsField = numberColumns ? { numberColumns } : {};
        const titleField = title ? { title } : {};
        // #270: the durable, re-executable pipeline, so the widget can re-run
        // its SQL for live data after the Redis handle expires. Hoisted above
        // the codegen loop in #349 — the data-table fallback below needs it
        // too; a degraded chart is still a query-backed table.
        const pipeline = { sql, stationId, organizationId };

        // #1179: the org's model choice, read once for every attempt, so a
        // retry runs on the same model.
        const selection =
          (await AiModelSelectionService.forCall(
            organizationId,
            "chart_codegen"
          )) ?? null;
        let lastError: string | undefined;
        for (let attempt = 0; attempt <= MAX_CODEGEN_RETRIES; attempt++) {
          let program: string;
          let model: AiModelAttribution;
          try {
            const generated = await generateCode({
              abortSignal: options?.abortSignal,
              selection,
              system: VISUALIZE_D3_CODEGEN_SYSTEM,
              prompt: buildCodegenPrompt({
                instruction,
                schema,
                samplePeek,
                lastError,
              }),
            });
            // #281: the model sometimes fences its output in ```…```; strip it
            // before validation/minting or the sandbox throws at runtime.
            program = stripProgramFence(generated.text);
            model = generated.model;
          } catch (err) {
            // Provider/infra error — retrying won't help; relay a typed
            // result the agent surfaces (never throw out of execute). The
            // message is the AI service's fixed copy, never the provider's
            // text (#1172).
            return {
              error: {
                code: "VISUALIZE_D3_CODEGEN_FAILED",
                message:
                  err instanceof AiCallError
                    ? err.message
                    : AI_CALL_ERROR_MESSAGES.provider_error,
              },
            };
          }

          const validation = validateProgram(program);
          if (validation.ok) {
            if (delivery.kind === "handle") {
              return {
                type: "d3",
                program,
                ...titleField,
                pipeline,
                model,
                ...delivery.envelope,
              };
            }
            return {
              type: "d3",
              program,
              ...titleField,
              pipeline,
              model,
              rows: rows ?? [],
              ...numberColumnsField,
              // #1355: the agent reads the count from a field.
              rowCount: (rows ?? []).length,
            };
          }
          if (validation.colour) {
            // #1022: how often the codegen model writes its own colours, so
            // the prompt rule's effect is measurable.
            logger.info(
              {
                tool: "visualize_d3",
                attempt,
                literal: validation.colour.literal,
              },
              "visualize_d3 colour literal rejected"
            );
          }
          lastError = validation.error;
        }

        // Codegen couldn't produce a valid program — fall back to the data
        // as a table so the query result is still delivered.
        const message =
          "Couldn't generate the visualization; showing the query result as a table.";
        if (delivery.kind === "handle") {
          return {
            type: "data-table",
            ...delivery.envelope,
            pipeline,
            message,
          };
        }
        return {
          type: "data-table",
          rows: rows ?? [],
          ...numberColumnsField,
          pipeline,
          message,
        };
      },
    });
  }
}
