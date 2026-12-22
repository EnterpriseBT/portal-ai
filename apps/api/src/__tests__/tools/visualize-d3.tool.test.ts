import {
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
  jest,
} from "@jest/globals";

import {
  AI_CALL_ERROR_MESSAGES,
  AiService,
} from "../../services/ai.service.js";
import { AiModelSelectionService } from "../../services/ai-model-selection.service.js";
import { VisualizeD3Tool } from "../../tools/visualize-d3.tool.js";
import type { VisualizeD3Deps } from "../../tools/visualize-d3.tool.js";
import {
  mockModelFromGenerateText,
  mockTextModel,
} from "../helpers/ai-mock-model.util.js";

// The tool composes resolveSqlDelivery (#164) + codegen on the chart_codegen
// model role (#269, #1172).
// Both are injected via build()'s deps seam so the test drives the branches
// without a live SQL run or model call.

const PROGRAM = "api.d3.select(api.container).append('svg');";

const inlineDelivery = {
  kind: "inline" as const,
  result: {
    rows: [
      { month: "Jan", revenue: 10 },
      { month: "Feb", revenue: 20 },
    ],
  },
};

const handleEnvelope = {
  queryHandle: "qh-abc",
  rowCount: 5000,
  schema: [
    { name: "month", type: "text" },
    { name: "revenue", type: "numeric" },
  ],
  truncated: false,
  samplePeek: [{ month: "Jan", revenue: 10 }],
  sql: "SELECT month, revenue FROM sales",
};
const handleDelivery = { kind: "handle" as const, envelope: handleEnvelope };

type ExecArgs = {
  sql: string;
  instruction: string;
  title?: string;
  summary?: string;
};

type CodegenArgs = { system: string; prompt: string };

/** The tool's deps plus a fake codegen model: `generateCode` serves the
 *  chart_codegen role (#1172: the AI service's one test hook) and sees the
 *  call's system prompt and user prompt. */
type TestDeps = VisualizeD3Deps & {
  generateCode?: (a: CodegenArgs) => Promise<string>;
};

// #1179: the AI wrappers load the org's saved model; these cases use the
// default, so the load reads no database.
beforeEach(() => {
  jest.spyOn(AiModelSelectionService, "forCall").mockResolvedValue(undefined);
});
afterEach(() => {
  jest.restoreAllMocks();
  AiService.clearModelsForTesting();
});

function buildTool({
  generateCode,
  ...deps
}: TestDeps): (args: ExecArgs) => Promise<Record<string, unknown>> {
  if (generateCode) {
    AiService.setModelForTesting(
      "chart_codegen",
      mockModelFromGenerateText(generateCode)
    );
  }
  const built = new VisualizeD3Tool().build(
    "station-1",
    "org-1",
    "user-1",
    deps
  );
  return (args) =>
    (
      built as unknown as {
        execute: (a: ExecArgs) => Promise<Record<string, unknown>>;
      }
    ).execute(args);
}

describe("VisualizeD3Tool.execute (#269)", () => {
  it("passes the turn's abort signal to codegen, so an aborted turn stops it (#1172)", async () => {
    const model = mockTextModel(PROGRAM);
    AiService.setModelForTesting("chart_codegen", model);
    const built = new VisualizeD3Tool().build("station-1", "org-1", "user-1", {
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    }) as unknown as {
      execute: (
        a: unknown,
        o: { abortSignal: AbortSignal }
      ) => Promise<unknown>;
    };
    const turn = new AbortController();
    await built.execute(
      { sql: "SELECT ...", instruction: "bar chart" },
      { abortSignal: turn.signal }
    );
    const signal = model.doGenerateCalls[0].abortSignal!;
    expect(signal.aborted).toBe(false);
    turn.abort();
    expect(signal.aborted).toBe(true);
  });

  it("inline delivery + valid program → d3 block with inline rows; codegen sees schema+sample, not the full rows", async () => {
    const generateCode = jest.fn<(a: CodegenArgs) => Promise<string>>(
      async () => PROGRAM
    );
    const resolveSqlDelivery = jest.fn(async () => inlineDelivery);
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: resolveSqlDelivery as never,
    });

    const out = await exec({
      sql: "SELECT ...",
      instruction: "bar chart",
      title: "T",
    });

    expect(out).toMatchObject({ type: "d3", program: PROGRAM, title: "T" });
    expect(out.rows).toHaveLength(2);
    // #1355: the agent reads the count from a field, not from a caption.
    expect(out.rowCount).toBe(2);
    expect(out.queryHandle).toBeUndefined();
    // The codegen prompt carries column names + a sample, never the whole set.
    const prompt = generateCode.mock.calls[0][0].prompt;
    expect(prompt).toMatch(/month/);
    expect(prompt).toMatch(/revenue/);
  });

  it("handle delivery + valid program → d3 block with the envelope, no inline rows", async () => {
    const exec = buildTool({
      generateCode: (async () => PROGRAM) as never,
      resolveSqlDelivery: (async () => handleDelivery) as never,
    });
    const out = await exec({ sql: "SELECT ...", instruction: "bar chart" });
    expect(out).toMatchObject({
      type: "d3",
      program: PROGRAM,
      queryHandle: "qh-abc",
      rowCount: 5000,
    });
    expect(out.rows).toBeUndefined();
  });

  it("an inline result's number columns reach the codegen as numbers with their units, and the block (#1349)", async () => {
    const generateCode = jest.fn<(a: CodegenArgs) => Promise<string>>(
      async () => PROGRAM
    );
    const delivery = {
      kind: "inline" as const,
      result: {
        rows: [{ month: "Jan", revenue: "10.50" }],
        numberColumns: {
          revenue: { unit: "USD", scale: 2, currency: "USD" },
        },
      },
    };
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: (async () => delivery) as never,
    });
    const out = await exec({ sql: "SELECT ...", instruction: "bar chart" });
    const prompt = generateCode.mock.calls[0][0].prompt;
    expect(prompt).toContain("  - revenue (number, USD, 2 decimal places)");
    expect(prompt).toContain("  - month (string)");
    expect(out.numberColumns).toEqual(delivery.result.numberColumns);
  });

  it("a handle's numeric column reaches the codegen as a number, with its unit (#1349)", async () => {
    const generateCode = jest.fn<(a: CodegenArgs) => Promise<string>>(
      async () => PROGRAM
    );
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: (async () => ({
        kind: "handle" as const,
        envelope: {
          ...handleEnvelope,
          schema: [
            { name: "month", type: "text", unit: null, scale: null },
            { name: "area", type: "numeric", unit: "sq ft", scale: 0 },
          ],
        },
      })) as never,
    });
    await exec({ sql: "SELECT ...", instruction: "bar chart" });
    const prompt = generateCode.mock.calls[0][0].prompt;
    expect(prompt).toContain("  - area (number, sq ft, 0 decimal places)");
    expect(prompt).toContain("  - month (text)");
  });

  it("first program fails to parse → retries codegen with the error, second succeeds", async () => {
    const generateCode = jest
      .fn<(a: CodegenArgs) => Promise<string>>()
      .mockResolvedValueOnce("this is not javascript )(")
      .mockResolvedValueOnce(PROGRAM);
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });

    const out = await exec({ sql: "s", instruction: "i" });
    expect(out).toMatchObject({ type: "d3", program: PROGRAM });
    expect(generateCode).toHaveBeenCalledTimes(2);
    // The retry prompt includes the prior parse error.
    const retryPrompt = (generateCode.mock.calls[1][0] as { prompt: string })
      .prompt;
    expect(retryPrompt.length).toBeGreaterThan(0);
  });

  it("all attempts fail to parse → data-table fallback + relay message; 1+MAX_CODEGEN_RETRIES calls", async () => {
    const generateCode = jest.fn(async () => "still )( broken");
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });

    const out = await exec({ sql: "s", instruction: "i" });
    expect(out.type).toBe("data-table");
    expect(out.rows).toHaveLength(2);
    expect(typeof out.message).toBe("string");
    expect(generateCode).toHaveBeenCalledTimes(3); // 1 + 2 retries
  });

  it("a program that writes its own colour is regenerated with the colour error (#1022)", async () => {
    const generateCode = jest
      .fn<(a: CodegenArgs) => Promise<string>>()
      .mockResolvedValueOnce(
        `${PROGRAM}\napi.d3.select("svg").attr("fill", "#1f77b4");`
      )
      .mockResolvedValueOnce(PROGRAM);
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });

    const out = await exec({ sql: "s", instruction: "i" });
    expect(out).toMatchObject({ type: "d3", program: PROGRAM });
    expect(generateCode).toHaveBeenCalledTimes(2);
    expect(generateCode.mock.calls[1][0].prompt).toContain(
      'Colour "#1f77b4" on line 2'
    );
  });

  it("a program that keeps writing colours falls back to the data table (#1022)", async () => {
    const generateCode = jest.fn(
      async () =>
        `${PROGRAM}\nconst c = api.d3.scaleOrdinal(api.d3.schemeCategory10);`
    );
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });

    const out = await exec({ sql: "s", instruction: "i" });
    expect(out.type).toBe("data-table");
    expect(generateCode).toHaveBeenCalledTimes(3);
  });

  it("codegen provider error → typed tool result, never throws out of execute", async () => {
    const exec = buildTool({
      generateCode: (async () => {
        throw new Error("provider 529");
      }) as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });
    const out = await exec({ sql: "s", instruction: "i" });
    expect(out.error).toBeDefined();
    expect((out.error as { code: string }).code).toBe(
      "VISUALIZE_D3_CODEGEN_FAILED"
    );
    // #1172: the agent gets fixed copy, never the provider's text.
    expect((out.error as { message: string }).message).toBe(
      AI_CALL_ERROR_MESSAGES.provider_error
    );
  });

  it("runs codegen on the chart_codegen role, with the codegen system prompt and the org (#1172)", async () => {
    const spy = jest.spyOn(AiService, "generateText");
    const generateCode = jest.fn<(a: CodegenArgs) => Promise<string>>(
      async () => PROGRAM
    );
    const exec = buildTool({
      generateCode,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });
    await exec({ sql: "s", instruction: "bar chart" });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "chart_codegen",
        organizationId: "org-1",
      })
    );
    expect(generateCode.mock.calls[0][0].system.length).toBeGreaterThan(0);
    expect(generateCode.mock.calls[0][0].prompt).toMatch(/bar chart/);
    spy.mockRestore();
  });

  it("empty instruction is rejected by the schema before any SQL/codegen", async () => {
    const generateCode = jest.fn(async () => PROGRAM);
    const resolveSqlDelivery = jest.fn(async () => inlineDelivery);
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: resolveSqlDelivery as never,
    });
    await expect(exec({ sql: "s", instruction: "" })).rejects.toThrow();
    expect(resolveSqlDelivery).not.toHaveBeenCalled();
    expect(generateCode).not.toHaveBeenCalled();
  });
});

// #1179 case 39: the block names the model that wrote its program.
describe("VisualizeD3Tool.execute — model attribution (#1179)", () => {
  const OPUS = {
    modelId: "claude-opus-4-8",
    displayName: "Claude Opus 4.8",
    account: "platform",
  };

  it.each([
    ["inline", inlineDelivery],
    ["handle", handleDelivery],
  ])("a %s d3 block carries the codegen model", async (_label, delivery) => {
    const exec = buildTool({
      generateCode: (async () => PROGRAM) as never,
      resolveSqlDelivery: (async () => delivery) as never,
    });
    const out = await exec({
      sql: "SELECT month, revenue FROM sales",
      instruction: "bar chart",
    });
    expect(out.type).toBe("d3");
    expect(out.model).toEqual(OPUS);
  });

  it("loads the org's model choice once for every codegen attempt", async () => {
    const forCall = jest.spyOn(AiModelSelectionService, "forCall");
    forCall.mockClear();
    const generateCode = jest
      .fn<(a: CodegenArgs) => Promise<string>>()
      .mockResolvedValueOnce("this is not javascript )(")
      .mockResolvedValueOnce(PROGRAM);
    const exec = buildTool({
      generateCode: generateCode as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });
    await exec({ sql: "s", instruction: "i" });
    expect(generateCode).toHaveBeenCalledTimes(2);
    expect(forCall).toHaveBeenCalledTimes(1);
    expect(forCall).toHaveBeenCalledWith("org-1", "chart_codegen");
  });

  it("the data-table fallback carries no model", async () => {
    const exec = buildTool({
      generateCode: (async () => "not javascript )(") as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });
    const out = await exec({
      sql: "SELECT month, revenue FROM sales",
      instruction: "bar chart",
    });
    expect(out.type).not.toBe("d3");
    expect(out).not.toHaveProperty("model");
  });
});

// #270 — the mint embeds the durable pipeline on the d3 block.
describe("VisualizeD3Tool.execute — durable pipeline (#270)", () => {
  it("inline d3 block carries pipeline { sql, stationId, organizationId }", async () => {
    const exec = buildTool({
      generateCode: (async () => PROGRAM) as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });
    const out = await exec({
      sql: "SELECT month, revenue FROM sales",
      instruction: "bar chart",
    });
    expect(out.type).toBe("d3");
    expect(out.pipeline).toEqual({
      sql: "SELECT month, revenue FROM sales",
      stationId: "station-1",
      organizationId: "org-1",
    });
  });

  it("handle d3 block carries the same pipeline alongside the envelope", async () => {
    const exec = buildTool({
      generateCode: (async () => PROGRAM) as never,
      resolveSqlDelivery: (async () => handleDelivery) as never,
    });
    const out = await exec({
      sql: "SELECT month, revenue FROM sales",
      instruction: "bar chart",
    });
    expect(out.type).toBe("d3");
    expect(out.queryHandle).toBe("qh-abc");
    expect(out.pipeline).toEqual({
      sql: "SELECT month, revenue FROM sales",
      stationId: "station-1",
      organizationId: "org-1",
    });
  });

  it("strips a markdown-fenced codegen response and mints a clean d3 block (#281)", async () => {
    const fenced = "```javascript\n" + PROGRAM + "\n```";
    const exec = buildTool({
      generateCode: (async () => fenced) as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });
    const out = await exec({ sql: "s", instruction: "bar chart" });
    // Not the data-table fallback — the stripped program validates and mints.
    expect(out.type).toBe("d3");
    expect(out.program).toBe(PROGRAM);
    expect(String(out.program)).not.toContain("```");
  });

  // #349 inverts #270's premise here. "No widget to refresh" was only true
  // while tables were terminal snapshots; a degraded chart is still a
  // query-backed table, and it refreshes like any other.
  it("the inline data-table fallback carries the pipeline (#349)", async () => {
    const exec = buildTool({
      generateCode: (async () => "still )( broken") as never,
      resolveSqlDelivery: (async () => inlineDelivery) as never,
    });
    const out = await exec({ sql: "s", instruction: "i" });
    expect(out.type).toBe("data-table");
    expect(out.pipeline).toEqual({
      sql: "s",
      stationId: "station-1",
      organizationId: "org-1",
    });
    expect(typeof out.message).toBe("string");
  });

  it("the handle data-table fallback carries the pipeline alongside the envelope (#349)", async () => {
    const exec = buildTool({
      generateCode: (async () => "still )( broken") as never,
      resolveSqlDelivery: (async () => handleDelivery) as never,
    });
    const out = await exec({ sql: "s", instruction: "i" });
    expect(out.type).toBe("data-table");
    expect(out.queryHandle).toBeDefined();
    expect(out.pipeline).toEqual({
      sql: "s",
      stationId: "station-1",
      organizationId: "org-1",
    });
  });
});

// #499 — the re-unit: a d3 call charges its measured cost ratio, and says so.
describe("visualize_d3 unit cost (#499)", () => {
  it("exports the 80-unit charge and advertises it in the description", async () => {
    const mod = await import("../../tools/visualize-d3.tool.js");
    expect(mod.VISUALIZE_D3_UNITS_PER_CALL).toBe(80);
    expect(new mod.VisualizeD3Tool().description).toContain("80 usage units");
  });
});

// #801: a visualization's title lands in message and pin content.
describe("VisualizeD3Tool input limits", () => {
  const titleIssues = (title: string) =>
    (
      new VisualizeD3Tool().schema.safeParse({
        sql: "SELECT 1",
        instruction: "bar chart",
        title,
      }).error?.issues ?? []
    ).map((i) => i.message);

  it("accepts a 120-character title and rejects 121", () => {
    expect(titleIssues("t".repeat(120))).toEqual([]);
    expect(titleIssues("t".repeat(121))).toEqual([
      "Title must be 120 characters or fewer",
    ]);
  });
});

// #796: every chart carries an agent-written text alternative.
// #1355: the agent writes no caption. A summary was written before the query
// ran and could state guessed figures; the web describes the chart from its
// data instead.
describe("VisualizeD3Tool has no agent-written summary (#1355)", () => {
  const schema = () => new VisualizeD3Tool().schema;

  it("accepts an input without a summary", () => {
    expect(
      schema().safeParse({ sql: "SELECT 1", instruction: "bar chart" }).success
    ).toBe(true);
  });

  it("drops a stray summary instead of refusing the chart", async () => {
    const parsed = schema().safeParse({
      sql: "SELECT 1",
      instruction: "bar chart",
      summary: "1,320 cities.",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data).not.toHaveProperty("summary");
    for (const delivery of [inlineDelivery, handleDelivery]) {
      const exec = buildTool({
        generateCode: jest.fn(async () => PROGRAM) as never,
        resolveSqlDelivery: jest.fn(async () => delivery) as never,
      });
      const out = await exec({
        sql: "s",
        instruction: "bar chart",
        summary: "1,320 cities.",
      } as never);
      expect(out.type).toBe("d3");
      expect(out).not.toHaveProperty("summary");
    }
  });

  it("names no summary in its description or input schema", () => {
    const tool = new VisualizeD3Tool();
    expect(tool.description).not.toMatch(/summary/i);
    expect(Object.keys(tool.schema.shape)).not.toContain("summary");
  });
});
