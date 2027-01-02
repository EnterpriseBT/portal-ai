/**
 * #1489: a started bulk job closes the turn, pinned against the real
 * `streamText`. portal.service.test.ts mocks the model loop, so it can check
 * what the turn's hooks return but not that the SDK honours them: that no
 * model call follows a started job, and that a write asked for in the closing
 * step never runs.
 */
import { describe, it, expect, jest } from "@jest/globals";
import { simulateReadableStream, stepCountIs, streamText, tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { z } from "zod";

import {
  endsOnStartedJob,
  gateTools,
  narrationStepPrep,
  STARTED_JOB_REMINDER,
} from "../../services/portal.service.js";

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

const STARTED = {
  jobId: "job-1",
  blockKind: "bulk-job-progress",
  blockContent: { jobId: "job-1", expectedRecords: 1 },
};
const REFUSED = { error: "Locked by a running job", code: "ENTITY_LOCKED" };

/** Runs a turn whose nth model call makes the nth entry's tool calls. */
async function runTurn(script: string[][]) {
  const prompts: string[] = [];
  const update = jest.fn(async () => ({ success: true }));
  const model = new MockLanguageModelV3({
    doStream: async (options: { prompt: unknown }) => {
      const calls = script[prompts.length] ?? [];
      prompts.push(JSON.stringify(options.prompt));
      const chunks = [
        { type: "stream-start", warnings: [] },
        ...calls.map((toolName, i) => ({
          type: "tool-call",
          toolCallId: `c${prompts.length}-${i}`,
          toolName,
          input: "{}",
        })),
        {
          type: "finish",
          finishReason: { unified: "tool-calls", raw: "tool_use" },
          usage,
        },
      ];
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  } as never);
  const returning = (execute: () => Promise<unknown>) =>
    tool({ description: "test tool", inputSchema: z.object({}), execute });

  const gate = { closed: false };
  const result = streamText({
    model,
    prompt: "go",
    tools: gateTools(
      {
        transform_entity_records: returning(async () => STARTED),
        bulk_geocode_records: returning(async () => REFUSED),
        entity_record_update: returning(update),
      },
      gate
    ),
    stopWhen: [stepCountIs(5), endsOnStartedJob],
    prepareStep: narrationStepPrep(gate),
  });
  for await (const part of result.fullStream) void part;
  return { prompts, update };
}

describe("a started bulk job closes the turn, through streamText (#1489)", () => {
  it("makes no model call after a started job", async () => {
    const { prompts, update } = await runTurn([
      ["transform_entity_records"],
      ["entity_record_update"],
    ]);
    expect(prompts).toHaveLength(1);
    expect(update).not.toHaveBeenCalled();
  });

  it("gives the closing step the refusal it has to explain", async () => {
    const { prompts } = await runTurn([
      ["transform_entity_records", "bulk_geocode_records"],
      [],
    ]);
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain(REFUSED.error);
    expect(prompts[1]).toContain(STARTED_JOB_REMINDER);
  });

  it("never runs a write the closing step asks for, and ends there", async () => {
    const { prompts, update } = await runTurn([
      ["transform_entity_records", "bulk_geocode_records"],
      ["entity_record_update"],
      ["entity_record_update"],
    ]);
    expect(prompts).toHaveLength(2);
    expect(update).not.toHaveBeenCalled();
  });
});
