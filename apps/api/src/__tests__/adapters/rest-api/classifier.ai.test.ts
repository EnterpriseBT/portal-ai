import { afterEach, jest, describe, it, expect } from "@jest/globals";

import { createDefaultClassifier } from "../../../adapters/rest-api/classifier.ai.js";
import {
  AI_CALL_ERROR_MESSAGES,
  AiService,
} from "../../../services/ai.service.js";
import { mockModelFromGenerateObject } from "../../helpers/ai-mock-model.util.js";
import {
  ClassifierError,
  type ApiClassifierCandidate,
} from "../../../adapters/rest-api/classifier.types.js";

/** Serves the api_field_classifier role from a fake `generateObject`
 *  (#1172: the AI service's one test hook) and builds the classifier. */
function classifierWith(
  gen: jest.Mock,
  opts: Parameters<typeof createDefaultClassifier>[0] = {}
) {
  AiService.setModelForTesting(
    "api_field_classifier",
    mockModelFromGenerateObject(gen as never)
  );
  return createDefaultClassifier(opts);
}

afterEach(() => {
  AiService.clearModelsForTesting();
  jest.restoreAllMocks();
});

function makeCandidates(n: number): ApiClassifierCandidate[] {
  return Array.from({ length: n }, (_, i) => ({
    sourceField: `field_${i}`,
    inferredType: "string" as const,
    samples: [`v${i}`],
  }));
}

function makeOkResponse(
  fields: string[],
  overrides: Partial<{
    confidence: number;
    columnDefinitionId: string | null;
  }> = {}
) {
  return {
    object: {
      classifications: fields.map((f) => ({
        sourceField: f,
        columnDefinitionId: overrides.columnDefinitionId ?? null,
        suggestedNormalizedKey: f,
        suggestedSemanticType: "string",
        confidence: overrides.confidence ?? 0.8,
        rationale: `${f} rationale`,
      })),
    },
    usage: { inputTokens: 100, outputTokens: 50 },
  };
}

describe("createDefaultClassifier — happy path", () => {
  it("names the models it ran on, once each across batches (#1180)", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockImplementation(async () => makeOkResponse([]));
    const classifier = classifierWith(gen, { concurrency: 1 });

    const { models } = await classifier.classify(makeCandidates(20), []);

    expect(gen.mock.calls.length).toBeGreaterThan(1);
    expect(models).toEqual([
      expect.objectContaining({
        displayName: expect.any(String),
        account: "platform",
      }),
    ]);
  });

  it("returns one classification per candidate (single batch under BATCH_SIZE)", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse(["field_0", "field_1"]));
    const classifier = classifierWith(gen);

    const { classifications: result } = await classifier.classify(
      makeCandidates(2),
      []
    );

    expect(gen).toHaveBeenCalledTimes(1);
    expect(result).toHaveLength(2);
    expect(result[0].sourceField).toBe("field_0");
    expect(result[0].suggestedNormalizedKey).toBe("field_0");
    expect(result[0].confidence).toBe(0.8);
  });

  it("clamps confidence values into [0, 1]", async () => {
    const gen = jest.fn<() => Promise<unknown>>().mockResolvedValueOnce({
      object: {
        classifications: [
          {
            sourceField: "field_0",
            columnDefinitionId: null,
            suggestedNormalizedKey: "field_0",
            suggestedSemanticType: "string",
            confidence: 1.5,
            rationale: "above 1",
          },
          {
            sourceField: "field_1",
            columnDefinitionId: null,
            suggestedNormalizedKey: "field_1",
            suggestedSemanticType: "string",
            confidence: -0.2,
            rationale: "below 0",
          },
        ],
      },
    });
    const classifier = classifierWith(gen);

    const { classifications: result } = await classifier.classify(
      makeCandidates(2),
      []
    );
    expect(result[0].confidence).toBe(1);
    expect(result[1].confidence).toBe(0);
  });

  it("drops hallucinated sourceFields not present in the candidate set", async () => {
    const gen = jest.fn<() => Promise<unknown>>().mockResolvedValueOnce({
      object: {
        classifications: [
          {
            sourceField: "field_0",
            columnDefinitionId: null,
            suggestedNormalizedKey: "field_0",
            suggestedSemanticType: "string",
            confidence: 0.5,
            rationale: "ok",
          },
          {
            sourceField: "hallucinated",
            columnDefinitionId: null,
            suggestedNormalizedKey: "hallucinated",
            suggestedSemanticType: "string",
            confidence: 0.9,
            rationale: "not in input",
          },
        ],
      },
    });
    const classifier = classifierWith(gen);

    const { classifications: result } = await classifier.classify(
      makeCandidates(1),
      []
    );
    expect(result).toHaveLength(1);
    expect(result[0].sourceField).toBe("field_0");
  });

  it("returns an empty array (without calling the model) for zero candidates", async () => {
    const gen = jest.fn<() => Promise<unknown>>();
    const classifier = classifierWith(gen);

    const { classifications: result } = await classifier.classify([], []);
    expect(result).toEqual([]);
    expect(gen).not.toHaveBeenCalled();
  });

  it("returns fewer classifications than candidates when the model drops some — caller merges by sourceField", async () => {
    // Model returns only 1 out of 2 candidates.
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse(["field_0"]));
    const classifier = classifierWith(gen);

    const { classifications: result } = await classifier.classify(
      makeCandidates(2),
      []
    );
    expect(result).toHaveLength(1);
    expect(result[0].sourceField).toBe("field_0");
  });
});

describe("createDefaultClassifier — batching + concurrency", () => {
  it("splits >8 candidates into multiple batches", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(
        makeOkResponse(Array.from({ length: 8 }, (_, i) => `field_${i}`))
      )
      .mockResolvedValueOnce(makeOkResponse(["field_8", "field_9"]));
    const classifier = classifierWith(gen);

    const { classifications: result } = await classifier.classify(
      makeCandidates(10),
      []
    );
    expect(gen).toHaveBeenCalledTimes(2);
    expect(result).toHaveLength(10);
  });
});

describe("createDefaultClassifier — error paths", () => {
  it("wraps a malformed response in ClassifierError('malformed-response')", async () => {
    const gen = jest.fn<() => Promise<unknown>>().mockResolvedValueOnce({
      object: { classifications: [{ totally: "wrong shape" }] },
    });
    const classifier = classifierWith(gen);

    await expect(
      classifier.classify(makeCandidates(1), [])
    ).rejects.toMatchObject({
      name: "ClassifierError",
      reason: "malformed-response",
    });
  });

  it("wraps an AbortError as ClassifierError('timeout')", async () => {
    const abortErr = Object.assign(new Error("aborted"), {
      name: "AbortError",
    });
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(abortErr);
    const classifier = classifierWith(gen);

    await expect(
      classifier.classify(makeCandidates(1), [])
    ).rejects.toMatchObject({
      name: "ClassifierError",
      reason: "timeout",
    });
  });

  it("wraps a generic throw as ClassifierError('network-error')", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const classifier = classifierWith(gen);

    await expect(
      classifier.classify(makeCandidates(1), [])
    ).rejects.toMatchObject({
      name: "ClassifierError",
      reason: "network-error",
    });
  });

  it("replaces the provider's message with fixed copy, keeping the error as its cause", async () => {
    const underlying = new Error("upstream rejected sk-ant-api03-SECRET");
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(underlying);
    const classifier = classifierWith(gen);

    const err = await classifier
      .classify(makeCandidates(1), [])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClassifierError);
    expect(
      (err as ClassifierError).message.endsWith(
        AI_CALL_ERROR_MESSAGES.provider_error
      )
    ).toBe(true);
    expect((err as ClassifierError).message).not.toContain("SECRET");
    const causes: unknown[] = [];
    for (let c: unknown = err; c; c = (c as { cause?: unknown }).cause) {
      causes.push(c);
    }
    expect(causes).toContain(underlying);
  });

  it("runs on the api_field_classifier role for the caller's org (#1172)", async () => {
    const spy = jest.spyOn(AiService, "generateObject");
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse(["field_0"]));
    await classifierWith(gen).classify(makeCandidates(1), [], {
      organizationId: "org-7",
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "api_field_classifier",
        organizationId: "org-7",
      })
    );
  });
});
