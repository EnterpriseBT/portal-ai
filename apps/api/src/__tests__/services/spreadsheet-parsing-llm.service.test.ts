import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";

import type {
  ClassifierCandidate,
  ColumnDefinitionCatalogEntry,
} from "@portalai/core/contracts";

import { createInterpretDeps } from "../../services/spreadsheet-parsing-llm.service.js";
import { AiService } from "../../services/ai.service.js";
import { AiModelSelectionService } from "../../services/ai-model-selection.service.js";
import { mockModelFromGenerateObject } from "../helpers/ai-mock-model.util.js";

type GenerateObjectResult = {
  object: unknown;
  usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number };
};

type GenerateObjectFn = (args: unknown) => Promise<GenerateObjectResult>;

/** Serves the spreadsheet_interpret role from a fake `generateObject` (#1172:
 *  the AI service's one test hook) and builds the deps. */
function depsWith(
  generateObject: GenerateObjectFn,
  opts: Parameters<typeof createInterpretDeps>[0] = {}
) {
  AiService.setModelForTesting(
    "spreadsheet_interpret",
    mockModelFromGenerateObject(generateObject as never)
  );
  return createInterpretDeps(opts);
}

afterEach(() => AiService.clearModelsForTesting());

interface CapturedLog {
  level: string;
  event: string;
  stage?: string;
  inputTokens?: number;
  outputTokens?: number;
  modelId?: string;
  latencyMs?: number;
  [k: string]: unknown;
}

function makeCapturingLogger() {
  const records: CapturedLog[] = [];
  const emit = (level: string) =>
    jest.fn((payload: unknown) => {
      if (payload && typeof payload === "object") {
        records.push({
          level,
          ...(payload as Record<string, unknown>),
        } as CapturedLog);
      }
    });
  return {
    records,
    logger: {
      info: emit("info"),
      warn: emit("warn"),
      error: emit("error"),
      debug: emit("debug"),
      trace: emit("trace"),
      fatal: emit("fatal"),
      child: () => makeCapturingLogger().logger,
    } as unknown as Parameters<typeof createInterpretDeps>[0] extends undefined
      ? never
      : NonNullable<Parameters<typeof createInterpretDeps>[0]>["logger"],
  };
}

const candidates: ClassifierCandidate[] = [
  { sourceHeader: "email", sourceCol: 1, samples: ["a@x.com"] },
  { sourceHeader: "name", sourceCol: 2, samples: ["alice"] },
];
const catalog: ColumnDefinitionCatalogEntry[] = [
  { id: "col-email", label: "Email", normalizedKey: "email" },
];

describe("createInterpretDeps — classifier", () => {
  let generateObject: jest.MockedFunction<GenerateObjectFn>;

  beforeEach(() => {
    generateObject = jest.fn();
  });

  it("calls generateObject exactly once per invocation and returns ColumnClassification[]", async () => {
    generateObject.mockResolvedValue({
      object: {
        classifications: [
          {
            sourceHeader: "email",
            columnDefinitionId: "col-email",
            confidence: 0.9,
            rationale: "ai match",
          },
          {
            sourceHeader: "name",
            columnDefinitionId: null,
            confidence: 0,
            rationale: null,
          },
        ],
      },
      usage: { inputTokens: 111, outputTokens: 22 },
    });
    const deps = depsWith(generateObject);
    const out = await deps.classifier!(candidates, catalog);

    expect(generateObject).toHaveBeenCalledTimes(1);
    // Phase 9: classifier returns the rich `ClassifierResult` shape so the
    // parser's `interpret()` can roll usage into its cost-summary log event.
    expect(out).toMatchObject({
      classifications: [
        {
          sourceHeader: "email",
          sourceCol: 1,
          columnDefinitionId: "col-email",
          confidence: 0.9,
          rationale: "ai match",
        },
        {
          sourceHeader: "name",
          sourceCol: 2,
          columnDefinitionId: null,
          confidence: 0,
        },
      ],
      usage: {
        inputTokens: 111,
        outputTokens: 22,
      },
    });
    // #1176: the portable schema sends an absent rationale as null.
    expect(
      (out as { classifications: object[] }).classifications[1]
    ).not.toHaveProperty("rationale");
  });

  it("emits a pino.info with event + stage + token counts + modelId + latencyMs", async () => {
    generateObject.mockResolvedValue({
      object: { classifications: [] },
      usage: { inputTokens: 100, outputTokens: 10 },
    });
    const cap = makeCapturingLogger();
    const deps = depsWith(generateObject, {
      logger: cap.logger,
    });
    await deps.classifier!(candidates, catalog);

    const logged = cap.records.find(
      (r) => r.event === "interpret.llm.call" && r.stage === "classify"
    );
    expect(logged).toBeDefined();
    expect(logged?.inputTokens).toBe(100);
    expect(logged?.outputTokens).toBe(10);
    expect(typeof logged?.modelId).toBe("string");
    expect(typeof logged?.latencyMs).toBe("number");
  });

  it("throws LlmResponseError (naming the stage) when the model's output fails the Zod schema", async () => {
    generateObject.mockResolvedValue({
      object: {
        classifications: [
          {
            sourceHeader: "email",
            columnDefinitionId: 42, // wrong type
            confidence: 0.9,
            rationale: null,
          },
        ],
      },
      usage: {},
    });
    const deps = depsWith(generateObject);
    await expect(deps.classifier!(candidates, catalog)).rejects.toMatchObject({
      name: "LlmResponseError",
      stage: "classify",
    });
  });

  it("clamps out-of-range confidence into [0, 1] on receipt", async () => {
    generateObject.mockResolvedValue({
      object: {
        classifications: [
          {
            sourceHeader: "email",
            columnDefinitionId: "col-email",
            confidence: 1.4,
            rationale: null,
          },
          {
            sourceHeader: "name",
            columnDefinitionId: null,
            confidence: -0.2,
            rationale: null,
          },
        ],
      },
      usage: {},
    });
    const deps = depsWith(generateObject);
    const out = (await deps.classifier!(candidates, catalog)) as {
      classifications: { confidence: number }[];
    };
    expect(out.classifications[0]?.confidence).toBe(1);
    expect(out.classifications[1]?.confidence).toBe(0);
  });
});

describe("createInterpretDeps — axisNameRecommender", () => {
  let generateObject: jest.MockedFunction<GenerateObjectFn>;

  beforeEach(() => {
    generateObject = jest.fn();
  });

  it("returns null without calling the model when axisLabels is empty", async () => {
    const deps = depsWith(generateObject);
    const out = await deps.axisNameRecommender!([]);
    expect(out).toBeNull();
    expect(generateObject).not.toHaveBeenCalled();
  });

  it("returns the validated { name, confidence } and logs with stage 'recommend-axis-name'", async () => {
    generateObject.mockResolvedValue({
      object: { name: "Month", confidence: 0.8 },
      usage: { inputTokens: 50, outputTokens: 5 },
    });
    const cap = makeCapturingLogger();
    const deps = depsWith(generateObject, {
      logger: cap.logger,
    });
    const out = await deps.axisNameRecommender!(["Jan", "Feb", "Mar"]);
    // Phase 9: recommender returns the rich `AxisNameRecommenderResult` shape.
    expect(out).toMatchObject({
      suggestion: { name: "Month", confidence: 0.8 },
      usage: { inputTokens: 50, outputTokens: 5 },
    });
    expect(generateObject).toHaveBeenCalledTimes(1);
    const logged = cap.records.find(
      (r) =>
        r.event === "interpret.llm.call" && r.stage === "recommend-axis-name"
    );
    expect(logged).toBeDefined();
    expect(logged?.inputTokens).toBe(50);
    expect(logged?.outputTokens).toBe(5);
  });

  it("throws LlmResponseError (stage: 'recommend-axis-name') on malformed model output", async () => {
    generateObject.mockResolvedValue({
      object: { name: "", confidence: 0.5 },
      usage: {},
    });
    const deps = depsWith(generateObject);
    await expect(deps.axisNameRecommender!(["a"])).rejects.toMatchObject({
      name: "LlmResponseError",
      stage: "recommend-axis-name",
    });
  });

  it("clamps out-of-range confidence into [0, 1] on receipt", async () => {
    generateObject.mockResolvedValue({
      object: { name: "Month", confidence: 1.5 },
      usage: {},
    });
    const deps = depsWith(generateObject);
    const out = (await deps.axisNameRecommender!(["Jan"])) as {
      suggestion: { confidence: number };
    };
    expect(out.suggestion.confidence).toBe(1);
  });
});

describe("createInterpretDeps — selection (#1179)", () => {
  it("uses the run's selection for every call and never reloads it", async () => {
    const forCall = jest
      .spyOn(AiModelSelectionService, "forCall")
      .mockResolvedValue(undefined);
    const generateObject = jest.fn<GenerateObjectFn>().mockResolvedValue({
      object: { name: "Month", confidence: 0.8 },
      usage: {},
    });
    const deps = depsWith(generateObject, { selection: null });
    await deps.axisNameRecommender!(["Jan", "Feb"]);
    await deps.axisNameRecommender!(["Q1", "Q2"]);
    expect(generateObject).toHaveBeenCalledTimes(2);
    expect(forCall).not.toHaveBeenCalled();
    forCall.mockRestore();
  });
});

describe("createInterpretDeps — onModel (#1179 case 38)", () => {
  it("reports the model behind each call that returned, and none for a failed one", async () => {
    const generateObject = jest.fn<GenerateObjectFn>();
    generateObject
      .mockResolvedValueOnce({
        object: {
          classifications: [
            {
              sourceHeader: "email",
              columnDefinitionId: "col-email",
              confidence: 0.9,
              rationale: null,
            },
          ],
        },
        usage: {},
      })
      .mockResolvedValueOnce({
        object: { name: "Month", confidence: 0.8 },
        usage: {},
      })
      .mockRejectedValueOnce(new Error("provider down"));
    const seen: Array<{ role: string; modelId: string; account: string }> = [];
    const deps = depsWith(generateObject, { onModel: (a) => seen.push(a) });

    await deps.classifier!(candidates, catalog);
    await deps.axisNameRecommender!(["Jan", "Feb"]);
    await expect(deps.axisNameRecommender!(["Q1", "Q2"])).rejects.toThrow();

    expect(seen).toEqual([
      expect.objectContaining({
        role: "spreadsheet_interpret",
        modelId: "claude-haiku-4-5-20251001",
        account: "platform",
      }),
      expect.objectContaining({ modelId: "claude-haiku-4-5-20251001" }),
    ]);
  });
});

describe("createInterpretDeps — configuration", () => {
  it("defaults both stages to Haiku 4.5", async () => {
    const generateObject = jest.fn<GenerateObjectFn>().mockResolvedValue({
      object: { classifications: [] },
      usage: {},
    });
    const deps = depsWith(generateObject);
    const classifierOut = (await deps.classifier!(candidates, catalog)) as {
      usage?: { modelId?: string };
    };
    generateObject.mockResolvedValueOnce({
      object: { name: "Month", confidence: 0.8 },
      usage: {},
    });
    const axisOut = (await deps.axisNameRecommender!(["Jan"])) as {
      usage?: { modelId?: string };
    };
    expect(classifierOut.usage?.modelId).toBe("claude-haiku-4-5-20251001");
    expect(axisOut.usage?.modelId).toBe("claude-haiku-4-5-20251001");
  });

  it("runs both stages on the spreadsheet_interpret role", async () => {
    const generateObject = jest.fn<GenerateObjectFn>().mockResolvedValue({
      object: { classifications: [] },
      usage: {},
    });
    const deps = depsWith(generateObject, { organizationId: "org-1" });
    await deps.classifier!(candidates, catalog);
    generateObject.mockResolvedValueOnce({
      object: { name: "Month", confidence: 0.8 },
      usage: {},
    });
    await deps.axisNameRecommender!(["Jan"]);
    // Only the spreadsheet_interpret role's model is set, so both calls
    // reaching it proves both stages name that role.
    expect(generateObject).toHaveBeenCalledTimes(2);
  });

  it("forwards opts.columnDefinitionCatalog to the InterpretDeps it returns", () => {
    const deps = createInterpretDeps({
      columnDefinitionCatalog: catalog,
    });
    expect(deps.columnDefinitionCatalog).toEqual(catalog);
  });
});
