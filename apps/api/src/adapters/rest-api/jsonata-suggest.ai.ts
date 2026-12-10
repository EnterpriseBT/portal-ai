/**
 * Default AI-backed `JsonataSuggester` for the REST API connector's
 * transform-suggest route, on the `api_transform_suggester` model role
 * (#1172; Haiku 4.5 by default).
 *
 * Mirrors `classifier.ai.ts` (the column classifier) but is a
 * single-shot dep: no batch loop, no `pLimit`, no per-batch fanout.
 * One call in, one call out. Truncation of the sample is the route's
 * job — the suggester accepts whatever sample its caller passes and
 * runs it through the prompt builder unchanged.
 *
 * Failure handling: every model exception becomes a
 * `JsonataSuggestError` carrying a `reason` discriminator
 * (`malformed-response` / `timeout` / `network-error`). The route
 * catches `JsonataSuggestError` regardless of reason and maps to
 * `ApiError(502, REST_API_TRANSFORM_SUGGEST_FAILED)`; the reason is
 * for telemetry, not branching.
 */
import { z } from "zod";

import { toModelAttribution } from "@portalai/core/registries";

import { AiService } from "../../services/ai.service.js";
import { createLogger } from "../../utils/logger.util.js";

import { buildJsonataSuggestPrompt } from "./jsonata-suggest.prompt.js";
import {
  JsonataSuggestError,
  type JsonataSuggester,
  type JsonataSuggesterInput,
  type JsonataSuggesterOutput,
} from "./jsonata-suggest.types.js";

export interface CreateJsonataSuggesterOptions {
  /** Scoped pino logger. Defaults to module: "jsonata-suggester". */
  logger?: ReturnType<typeof createLogger>;
}

/** Portable (#1176): non-empty by refine, which JSON schema doesn't carry. */
export const SuggesterResponseSchema = z.object({
  expression: z
    .string()
    .refine((s) => s.length > 0, "Expected a non-empty expression"),
});

/**
 * Process singleton consumed by the suggest-transform route. Built
 * lazily on first read so module load doesn't touch the Anthropic
 * provider in tests that never invoke the route.
 *
 * Tests serve its model role from a mock with
 * `AiService.setModelForTesting("api_transform_suggester", …)` (#1172).
 */
let _suggester: JsonataSuggester | null = null;

export function getJsonataSuggester(): JsonataSuggester {
  if (!_suggester) _suggester = createDefaultJsonataSuggester();
  return _suggester;
}

export function createDefaultJsonataSuggester(
  opts: CreateJsonataSuggesterOptions = {}
): JsonataSuggester {
  const logger = opts.logger ?? createLogger({ module: "jsonata-suggester" });

  return {
    async suggest(
      input: JsonataSuggesterInput
    ): Promise<JsonataSuggesterOutput> {
      const prompt = buildJsonataSuggestPrompt(input);
      const started = Date.now();

      let result: {
        object: unknown;
        usage?: { inputTokens?: number; outputTokens?: number };
      };
      let modelId: string;
      let model: JsonataSuggesterOutput["model"];
      try {
        const call = await AiService.generateObject({
          role: "api_transform_suggester",
          organizationId: input.organizationId,
          prompt: prompt,
          schema: SuggesterResponseSchema,
        });
        result = call.result;
        modelId = call.attribution.modelId;
        model = toModelAttribution(call.attribution);
      } catch (err) {
        // The AI service logged the provider's error; only its fixed copy
        // travels on from here (#1172).
        const aiErr = AiService.toAiCallError("api_transform_suggester", err);
        const reason =
          aiErr.kind === "timeout"
            ? "timeout"
            : aiErr.kind === "invalid_output"
              ? "malformed-response"
              : "network-error";
        logger.warn(
          {
            event: "rest-api.transform-suggest.error",
            reason,
            kind: aiErr.kind,
          },
          "jsonata suggester call failed"
        );
        throw new JsonataSuggestError(reason, aiErr.message, { cause: err });
      }

      const parsed = SuggesterResponseSchema.safeParse(result.object);
      if (!parsed.success) {
        logger.warn(
          {
            event: "rest-api.transform-suggest.error",
            reason: "malformed-response",
            modelId,
            issues: parsed.error.issues,
          },
          "jsonata suggester response failed schema validation"
        );
        throw new JsonataSuggestError(
          "malformed-response",
          `model response failed SuggesterResponseSchema: ${parsed.error.issues
            .map((i) => i.message)
            .join("; ")}`
        );
      }

      const latencyMs = Date.now() - started;
      logger.info(
        {
          event: "rest-api.transform-suggest.call",
          modelId,
          inputTokens: result.usage?.inputTokens,
          outputTokens: result.usage?.outputTokens,
          latencyMs,
          hadHint: !!input.promptHint,
          hadPreviousAttempt: !!input.previousAttempt,
        },
        "jsonata suggester call completed"
      );

      return { expression: parsed.data.expression, model };
    },
  };
}
