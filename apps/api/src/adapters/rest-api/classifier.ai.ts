/**
 * Default AI-backed `ColumnDefinitionClassifier` for the REST API
 * connector, on the `api_field_classifier` model role (#1172; Haiku 4.5
 * by default).
 *
 * Mirrors the spreadsheet pipeline's LLM factory
 * (`apps/api/src/services/spreadsheet-parsing-llm.service.ts`): the AI
 * service's `generateObject` + per-call telemetry. The prompt is
 * column-shaped (`buildApiClassifierPrompt`) and the response schema
 * mirrors `ApiColumnClassification`.
 *
 * Concurrency: `pLimit(8)` per-call so a 50-column endpoint runs as
 * ~7 batches instead of bursting against the model's rate limit.
 * Mirrors `DEFAULT_INTERPRET_CONCURRENCY`.
 *
 * Failure handling: every model exception is mapped to a
 * `ClassifierError` carrying a `reason` discriminator. The adapter
 * catches `ClassifierError` regardless of reason and degrades to
 * heuristic-only output — the reason is for telemetry, not branching.
 */
import { z } from "zod";

import { ColumnDataTypeEnum, type ColumnDataType } from "@portalai/core/models";
import {
  toModelAttribution,
  type AiModelAttribution,
} from "@portalai/core/registries";

import { AiService } from "../../services/ai.service.js";
import { createLogger } from "../../utils/logger.util.js";

import { buildApiClassifierPrompt } from "./classifier.prompt.js";
import { pLimit } from "./p-limit.util.js";
import {
  ClassifierError,
  type ApiClassifierCandidate,
  type ApiClassifierResult,
  type ApiColumnClassification,
  type ColumnDefinitionCatalogEntry,
  type ColumnDefinitionClassifier,
} from "./classifier.types.js";

export interface CreateClassifierOptions {
  /** Per-call concurrency cap. Defaults to 8. */
  concurrency?: number;
  /** Scoped pino logger. Defaults to module: "api-classifier". */
  logger?: ReturnType<typeof createLogger>;
}

const DEFAULT_CONCURRENCY = 8;
const BATCH_SIZE = 8;

export const ClassificationResponseSchema = z.object({
  classifications: z.array(
    z.object({
      sourceField: z.string(),
      columnDefinitionId: z.string().nullable(),
      suggestedNormalizedKey: z.string(),
      suggestedSemanticType: ColumnDataTypeEnum,
      confidence: z.number(),
      rationale: z.string(),
    })
  ),
});

export function createDefaultClassifier(
  opts: CreateClassifierOptions = {}
): ColumnDefinitionClassifier {
  const logger = opts.logger ?? createLogger({ module: "api-classifier" });
  const limit = pLimit(opts.concurrency ?? DEFAULT_CONCURRENCY);

  return {
    async classify(
      candidates: ApiClassifierCandidate[],
      catalog: ColumnDefinitionCatalogEntry[],
      context?: { organizationId?: string }
    ): Promise<ApiClassifierResult> {
      if (candidates.length === 0) return { classifications: [], models: [] };

      // Batch candidates so a 50-column endpoint doesn't try to send
      // a single 50-column prompt — keeps prompt sizes bounded and
      // lets the concurrency cap parallelize batches.
      const batches: ApiClassifierCandidate[][] = [];
      for (let i = 0; i < candidates.length; i += BATCH_SIZE) {
        batches.push(candidates.slice(i, i + BATCH_SIZE));
      }

      const batchResults = await Promise.all(
        batches.map((batch) =>
          limit(() =>
            runOneBatch(batch, catalog, context?.organizationId, logger)
          )
        )
      );

      const merged: ApiColumnClassification[] = [];
      const models = new Map<string, AiModelAttribution>();
      const candidateFields = new Set(candidates.map((c) => c.sourceField));
      for (const batch of batchResults) {
        models.set(
          `${batch.model.modelId}\u0000${batch.model.account}`,
          batch.model
        );
        for (const entry of batch.classifications) {
          // Silent drop on hallucinated sourceFields — the model
          // occasionally returns extras; the adapter has nowhere to
          // merge them so we discard.
          if (candidateFields.has(entry.sourceField)) {
            merged.push(entry);
          }
        }
      }
      return { classifications: merged, models: [...models.values()] };
    },
  };
}

async function runOneBatch(
  batch: ApiClassifierCandidate[],
  catalog: ColumnDefinitionCatalogEntry[],
  organizationId: string | undefined,
  logger: ReturnType<typeof createLogger>
): Promise<{
  classifications: ApiColumnClassification[];
  model: AiModelAttribution;
}> {
  const prompt = buildApiClassifierPrompt({ candidates: batch, catalog });
  const started = Date.now();
  let result: {
    object: unknown;
    usage?: { inputTokens?: number; outputTokens?: number };
  };
  let modelId: string;
  let model: AiModelAttribution;
  try {
    const call = await AiService.generateObject({
      role: "api_field_classifier",
      organizationId,
      prompt,
      schema: ClassificationResponseSchema,
    });
    result = call.result;
    modelId = call.attribution.modelId;
    model = toModelAttribution(call.attribution);
  } catch (err) {
    // The AI service logged the provider's error; only its fixed copy
    // travels on from here.
    const aiErr = AiService.toAiCallError("api_field_classifier", err);
    const reason =
      aiErr.kind === "timeout"
        ? "timeout"
        : aiErr.kind === "invalid_output"
          ? "malformed-response"
          : "network-error";
    logger.warn(
      {
        event: "interpret.llm.error",
        stage: "api-classify",
        reason,
        kind: aiErr.kind,
      },
      "api classifier call failed"
    );
    throw new ClassifierError(reason, aiErr.message, { cause: err });
  }

  const parsed = ClassificationResponseSchema.safeParse(result.object);
  if (!parsed.success) {
    logger.warn(
      {
        event: "interpret.llm.error",
        stage: "api-classify",
        reason: "malformed-response",
        modelId,
        issues: parsed.error.issues,
      },
      "api classifier response failed schema validation"
    );
    throw new ClassifierError(
      "malformed-response",
      `model response failed ApiClassificationResponseSchema: ${parsed.error.issues
        .map((i) => i.message)
        .join("; ")}`
    );
  }

  const latencyMs = Date.now() - started;
  logger.info(
    {
      event: "interpret.llm.call",
      stage: "api-classify",
      inputTokens: result.usage?.inputTokens,
      outputTokens: result.usage?.outputTokens,
      modelId,
      latencyMs,
      candidateCount: batch.length,
    },
    "api classifier batch completed"
  );

  const classifications = parsed.data.classifications.map((entry) => ({
    sourceField: entry.sourceField,
    columnDefinitionId: entry.columnDefinitionId,
    suggestedNormalizedKey: entry.suggestedNormalizedKey,
    suggestedSemanticType: entry.suggestedSemanticType as ColumnDataType,
    confidence: clampConfidence(entry.confidence),
    rationale: entry.rationale,
  }));
  return { classifications, model };
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (value < 0) return 0;
  if (value > 1) return 1;
  return value;
}
