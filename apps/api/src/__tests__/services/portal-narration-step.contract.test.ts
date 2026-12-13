/**
 * #1102: the `prepareStep` reminder reaches the model, pinned against the
 * real `streamText`. portal.service.test.ts mocks `ai`, so it can check what
 * `narrationStepPrep` returns but not that the SDK sends it: this file runs
 * the SDK and reads what each model call received. Since #1226 the reminders
 * travel as the step's last message, after the history, so the system
 * prompt stays the same every step.
 */
import { describe, it, expect } from "@jest/globals";
import { simulateReadableStream, stepCountIs, streamText, tool } from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { z } from "zod";

import {
  narrationStepPrep,
  NEXT_TOOL_REMINDER,
  renderedBlockReminder,
} from "../../services/portal.service.js";

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};

/** Step 1 calls `toolName`; step 2 answers in text. Records each call's
 *  last message (the reminders) and its system prompt. */
function scriptedModel(toolName: string, lasts: string[], systems: string[]) {
  let call = 0;
  return new MockLanguageModelV3({
    doStream: async (options: {
      prompt: Array<{ role: string; content: unknown }>;
    }) => {
      const system = options.prompt.filter((m) => m.role === "system");
      systems.push(system.map((m) => String(m.content)).join("\n"));
      const last = options.prompt[options.prompt.length - 1];
      lasts.push(`${last.role}: ${JSON.stringify(last.content)}`);
      call++;
      const chunks =
        call === 1
          ? [
              { type: "stream-start", warnings: [] },
              { type: "tool-call", toolCallId: "c1", toolName, input: "{}" },
              {
                type: "finish",
                finishReason: { unified: "tool-calls", raw: "tool_use" },
                usage,
              },
            ]
          : [
              { type: "stream-start", warnings: [] },
              { type: "text-start", id: "t" },
              { type: "text-delta", id: "t", delta: "Done." },
              { type: "text-end", id: "t" },
              {
                type: "finish",
                finishReason: { unified: "stop", raw: "end_turn" },
                usage,
              },
            ];
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  } as never);
}

async function stepsFor(toolName: string, output: unknown) {
  const lasts: string[] = [];
  const systems: string[] = [];
  const result = streamText({
    model: scriptedModel(toolName, lasts, systems),
    system: "base prompt",
    prompt: "go",
    tools: {
      [toolName]: tool({
        description: "test tool",
        inputSchema: z.object({}),
        execute: async () => output,
      }),
    },
    stopWhen: stepCountIs(5),
    prepareStep: narrationStepPrep(),
  });
  for await (const part of result.fullStream) void part;
  return { lasts, systems };
}

/** As JSON-escaped inside the recorded message content. */
const quoted = (text: string) => JSON.stringify(text).slice(1, -1);

describe("narrationStepPrep through streamText (#1102)", () => {
  it("adds the reminder to the call after a rendered block, not before", async () => {
    const { lasts } = await stepsFor("sql_query", { rows: [{ id: 1 }] });
    expect(lasts).toHaveLength(2);
    expect(lasts[0]).not.toContain("already on screen");
    expect(lasts[0]).toContain(quoted(NEXT_TOOL_REMINDER));
    expect(lasts[1]).toMatch(/^user: /);
    expect(lasts[1]).toContain(
      quoted(renderedBlockReminder(["sql_query"], false))
    );
    expect(lasts[1]).toContain(quoted(NEXT_TOOL_REMINDER));
  });

  it("gives the call after a scalar result only the next-tool reminder", async () => {
    const { lasts } = await stepsFor("cluster", { clusters: [] });
    expect(lasts).toHaveLength(2);
    expect(lasts[1]).not.toContain("already on screen");
    expect(lasts[1]).toContain(quoted(NEXT_TOOL_REMINDER));
  });

  // #1226: the system prompt is byte-identical on every step, and no
  // reminder sits in it, so its cache marker holds across the turn.
  it("sends the unchanged system prompt, and only it, on every step", async () => {
    const { systems } = await stepsFor("sql_query", { rows: [{ id: 1 }] });
    expect(systems).toEqual(["base prompt", "base prompt"]);
  });
});
