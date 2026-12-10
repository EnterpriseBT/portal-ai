import { afterEach, jest, describe, it, expect } from "@jest/globals";

import { createDefaultJsonataSuggester } from "../../../adapters/rest-api/jsonata-suggest.ai.js";
import {
  AI_CALL_ERROR_MESSAGES,
  AiService,
} from "../../../services/ai.service.js";
import { mockModelFromGenerateObject } from "../../helpers/ai-mock-model.util.js";
import { JsonataSuggestError } from "../../../adapters/rest-api/jsonata-suggest.types.js";

/** Serves the api_transform_suggester role from a fake `generateObject`
 *  (#1172: the AI service's one test hook) and builds the suggester. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function suggesterWith(gen: jest.Mock<any>) {
  AiService.setModelForTesting(
    "api_transform_suggester",
    mockModelFromGenerateObject(gen as never)
  );
  return createDefaultJsonataSuggester();
}

afterEach(() => {
  AiService.clearModelsForTesting();
  jest.restoreAllMocks();
});

function makeOkResponse(expression: string) {
  return {
    object: { expression },
    usage: { inputTokens: 100, outputTokens: 50 },
  };
}

// ── Happy path ───────────────────────────────────────────────────────

describe("createDefaultJsonataSuggester — happy path", () => {
  it("returns the expression from the model response", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse("data.items"));
    const suggester = suggesterWith(gen);

    const result = await suggester.suggest({
      sampleResponse: { data: { items: [{ id: 1 }] } },
    });

    expect(gen).toHaveBeenCalledTimes(1);
    // #1179 case 37: the model that wrote it rides along.
    expect(result).toEqual({
      expression: "data.items",
      model: {
        modelId: "claude-haiku-4-5-20251001",
        displayName: "Claude Haiku 4.5",
        account: "platform",
      },
    });
  });

  it("threads the hint through the prompt argument to generateObject", async () => {
    const gen = jest
      .fn<(args: { prompt: string }) => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse("data.items"));
    const suggester = suggesterWith(gen);

    await suggester.suggest({
      sampleResponse: { data: { items: [] } },
      promptHint: "use just id and email",
    });

    const callArg = gen.mock.calls[0]![0];
    expect(callArg.prompt).toContain("use just id and email");
    expect(callArg.prompt).not.toContain("(no hint provided)");
  });

  it("threads the previousAttempt through the prompt argument", async () => {
    const gen = jest
      .fn<(args: { prompt: string }) => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse("data.items.{ id }"));
    const suggester = suggesterWith(gen);

    await suggester.suggest({
      sampleResponse: { data: { items: [] } },
      previousAttempt: {
        expression: "data.items.{}",
        error: "the expression returned 0 records",
      },
    });

    const callArg = gen.mock.calls[0]![0];
    expect(callArg.prompt).toContain("## Previous attempt");
    expect(callArg.prompt).toContain("data.items.{}");
    expect(callArg.prompt).toContain("the expression returned 0 records");
  });

  it("does NOT re-truncate the sample (route owns truncation)", async () => {
    const gen = jest
      .fn<(args: { prompt: string }) => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse("data"));
    const suggester = suggesterWith(gen);

    // Pass a 10-element array straight through; the suggester should
    // render it verbatim, not slice it. (The route is responsible for
    // running truncateForPrompt before invoking the suggester.)
    const tenElems = Array.from({ length: 10 }, (_, i) => i);
    await suggester.suggest({ sampleResponse: { data: tenElems } });

    const prompt = gen.mock.calls[0]![0].prompt;
    expect(prompt).toContain(JSON.stringify({ data: tenElems }, null, 2));
    expect(prompt).not.toContain("__truncated__");
  });

  it("runs on the api_transform_suggester role for the caller's org (#1172)", async () => {
    const spy = jest.spyOn(AiService, "generateObject");
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce(makeOkResponse("data"));
    await suggesterWith(gen).suggest({
      sampleResponse: {},
      organizationId: "org-3",
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "api_transform_suggester",
        organizationId: "org-3",
      })
    );
  });
});

// ── Error paths ──────────────────────────────────────────────────────

describe("createDefaultJsonataSuggester — error paths", () => {
  it("throws JsonataSuggestError('malformed-response') when the model response fails schema validation", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ object: { unexpected: "shape" } });
    const suggester = suggesterWith(gen);

    await expect(
      suggester.suggest({ sampleResponse: {} })
    ).rejects.toMatchObject({
      name: "JsonataSuggestError",
      reason: "malformed-response",
    });
  });

  it("throws JsonataSuggestError('malformed-response') when the expression is empty string", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockResolvedValueOnce({ object: { expression: "" } });
    const suggester = suggesterWith(gen);

    await expect(
      suggester.suggest({ sampleResponse: {} })
    ).rejects.toMatchObject({
      name: "JsonataSuggestError",
      reason: "malformed-response",
    });
  });

  it("wraps AbortError as JsonataSuggestError('timeout')", async () => {
    const abortErr = Object.assign(new Error("aborted"), {
      name: "AbortError",
    });
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(abortErr);
    const suggester = suggesterWith(gen);

    await expect(
      suggester.suggest({ sampleResponse: {} })
    ).rejects.toMatchObject({
      name: "JsonataSuggestError",
      reason: "timeout",
    });
  });

  it("wraps a generic throw as JsonataSuggestError('network-error')", async () => {
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const suggester = suggesterWith(gen);

    await expect(
      suggester.suggest({ sampleResponse: {} })
    ).rejects.toMatchObject({
      name: "JsonataSuggestError",
      reason: "network-error",
    });
  });

  it("replaces the provider's message with fixed copy, keeping the error as its cause", async () => {
    const underlying = new Error("upstream rejected sk-ant-api03-SECRET");
    const gen = jest
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(underlying);
    const err = await suggesterWith(gen)
      .suggest({ sampleResponse: {} })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JsonataSuggestError);
    expect(
      (err as JsonataSuggestError).message.endsWith(
        AI_CALL_ERROR_MESSAGES.provider_error
      )
    ).toBe(true);
    expect((err as JsonataSuggestError).message).not.toContain("SECRET");
    const causes: unknown[] = [];
    for (let c: unknown = err; c; c = (c as { cause?: unknown }).cause) {
      causes.push(c);
    }
    expect(causes).toContain(underlying);
  });
});
