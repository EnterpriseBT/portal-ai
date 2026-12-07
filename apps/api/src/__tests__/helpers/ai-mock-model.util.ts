/**
 * Mock models for the AI service's one test hook (#1172).
 *
 * Tests serve a role from one of these with
 * `AiService.setModelForTesting(role, model)`, so the real SDK and the real
 * wrapper run (timeouts, usage logs, error cleaning, attribution) and only
 * the provider is faked. Clear with `AiService.clearModelsForTesting()`.
 */
import { simulateReadableStream } from "ai";
import { MockLanguageModelV3 } from "ai/test";

export interface MockUsage {
  input?: number;
  output?: number;
  reasoning?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

/** The provider-level usage shape (LanguageModelV3Usage). */
export function v3Usage(u: MockUsage = {}) {
  const input = u.input ?? 10;
  const output = u.output ?? 5;
  return {
    inputTokens: {
      total: input,
      noCache: input - (u.cacheRead ?? 0),
      cacheRead: u.cacheRead,
      cacheWrite: u.cacheWrite,
    },
    outputTokens: {
      total: output,
      text: output - (u.reasoning ?? 0),
      reasoning: u.reasoning,
    },
  };
}

type CallOptions = { prompt: Array<{ role: string; content: unknown }> };

/** The text of every message in a call's prompt, system included, joined. */
function promptText(options: CallOptions): string {
  return options.prompt
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : (m.content as Array<{ type: string; text?: string }>)
            .map((p) => p.text ?? "")
            .join("")
    )
    .join("\n");
}

function textResult(text: string, usage?: MockUsage) {
  return {
    content: [{ type: "text", text }],
    finishReason: { unified: "stop", raw: "end_turn" },
    usage: v3Usage(usage),
    warnings: [],
  };
}

/** Answers every call with `object` serialized as JSON (or a function of the
 *  prompt text, for per-call answers). */
export function mockObjectModel(
  object: unknown | ((prompt: string) => unknown),
  usage?: MockUsage
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async (options: CallOptions) => {
      const value =
        typeof object === "function"
          ? (object as (p: string) => unknown)(promptText(options))
          : object;
      return textResult(JSON.stringify(value), usage);
    },
  } as never);
}

/** Answers every call with `text` (or a function of the prompt text). */
export function mockTextModel(
  text: string | ((prompt: string) => string),
  usage?: MockUsage
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async (options: CallOptions) =>
      textResult(
        typeof text === "function" ? text(promptText(options)) : text,
        usage
      ),
  } as never);
}

/** Streams `steps[n]` on the n-th call (the last repeats). Each step is a list
 *  of stream parts after `stream-start`; add a `finish` part yourself or use
 *  `textStep` / `toolCallStep`. */
export function mockStreamModel(
  steps: unknown[][] | ((call: number, prompt: string) => unknown[])
): MockLanguageModelV3 {
  let call = 0;
  return new MockLanguageModelV3({
    doStream: async (options: CallOptions) => {
      const n = call++;
      const parts =
        typeof steps === "function"
          ? steps(n, promptText(options))
          : steps[Math.min(n, steps.length - 1)];
      return {
        stream: simulateReadableStream({
          chunks: [{ type: "stream-start", warnings: [] }, ...parts] as never[],
          initialDelayInMs: null,
          chunkDelayInMs: null,
        }),
      };
    },
  } as never);
}

/** A step that answers in text and stops. */
export function textStep(text: string, usage?: MockUsage): unknown[] {
  return [
    { type: "text-start", id: "t" },
    { type: "text-delta", id: "t", delta: text },
    { type: "text-end", id: "t" },
    {
      type: "finish",
      finishReason: { unified: "stop", raw: "end_turn" },
      usage: v3Usage(usage),
    },
  ];
}

/** A step that calls one tool and ends the step for its result. */
export function toolCallStep(
  toolName: string,
  input: unknown,
  toolCallId = `call-${toolName}`,
  usage?: MockUsage
): unknown[] {
  return [
    { type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) },
    {
      type: "finish",
      finishReason: { unified: "tool-calls", raw: "tool_use" },
      usage: v3Usage(usage),
    },
  ];
}

/** Every call rejects with `error` (generate and stream alike). */
export function mockErrorModel(error: unknown): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async () => {
      throw error;
    },
    doStream: async () => {
      throw error;
    },
  } as never);
}

/** Never settles until its abort signal fires, then rejects with the reason. */
export function mockHangingModel(): MockLanguageModelV3 {
  const hang = (options: { abortSignal?: AbortSignal }) =>
    new Promise<never>((_, reject) => {
      const signal = options.abortSignal;
      if (signal?.aborted) return reject(signal.reason);
      signal?.addEventListener("abort", () => reject(signal.reason));
    });
  return new MockLanguageModelV3({
    doGenerate: hang,
    doStream: hang,
  } as never);
}

/** The prompt text each call received, generate and stream calls in order. */
export function promptsOf(model: MockLanguageModelV3): string[] {
  return [...model.doGenerateCalls, ...model.doStreamCalls].map((c) =>
    promptText(c as unknown as CallOptions)
  );
}

/** The shape the old per-file `generateObject` fakes returned. */
export interface LegacyObjectResult {
  object: unknown;
  usage?: { inputTokens?: number; outputTokens?: number };
}

/**
 * Bridges a `jest.fn()` that used to stand in for the SDK's `generateObject`
 * into a mock model, so a migrated suite keeps its fakes and assertions
 * (`mockResolvedValue`, `toHaveBeenCalledTimes`, the prompt it received) while
 * the real SDK and AI service run around it. The fn receives `{ prompt }`, the
 * call's prompt text; a rejection becomes the provider error.
 */
export function mockModelFromGenerateObject(
  fn: (args: { prompt: string }) => Promise<LegacyObjectResult>
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async (options: CallOptions) => {
      const r = await fn({ prompt: promptText(options) });
      return textResult(JSON.stringify(r.object), {
        input: r.usage?.inputTokens,
        output: r.usage?.outputTokens,
      });
    },
  } as never);
}

/** The system prompt and the user prompt of one call, separately. */
function splitPrompt(options: CallOptions): { system: string; prompt: string } {
  const pick = (role: string) =>
    promptText({ prompt: options.prompt.filter((m) => m.role === role) });
  return { system: pick("system"), prompt: pick("user") };
}

/**
 * Bridges a `jest.fn()` that used to stand in for a text call (e.g. the old
 * `generateCode` seam) into a mock model. The fn receives `{ system, prompt }`
 * and resolves to the model's text; a rejection becomes the provider error.
 */
export function mockModelFromGenerateText(
  fn: (args: { system: string; prompt: string }) => Promise<string>
): MockLanguageModelV3 {
  return new MockLanguageModelV3({
    doGenerate: async (options: CallOptions) =>
      textResult(await fn(splitPrompt(options))),
  } as never);
}

type CacheOptions = { anthropic?: { cacheControl?: { ttl?: string } } };
type MarkedItem = { providerOptions?: CacheOptions };

/** One `cacheControl` on a recorded request: where it sits and its TTL. */
export interface CacheMark {
  /** `tool:<name>`, `system:<i>`, `message:<i>` (system messages not
   *  counted) or `request` (top-level automatic caching). */
  at: string;
  ttl: string;
}

const ttlOf = (item: MarkedItem | undefined): string | undefined => {
  const control = item?.providerOptions?.anthropic?.cacheControl;
  return control ? (control.ttl ?? "default") : undefined;
};

/**
 * Every cache marker on one recorded model call (`doStreamCalls[i]` or
 * `doGenerateCalls[i]`), in prompt order: tools, system messages, messages
 * (a mark on the message or on any of its parts), then the request (#1226).
 */
export function cacheMarks(call: unknown): CacheMark[] {
  const c = call as MarkedItem & {
    prompt: Array<MarkedItem & { role: string; content: unknown }>;
    tools?: Array<MarkedItem & { name: string }>;
  };
  const marks: CacheMark[] = [];
  for (const t of c.tools ?? []) {
    const ttl = ttlOf(t);
    if (ttl) marks.push({ at: `tool:${t.name}`, ttl });
  }
  let system = 0;
  let message = 0;
  for (const m of c.prompt) {
    if (m.role === "system") {
      const ttl = ttlOf(m);
      if (ttl) marks.push({ at: `system:${system}`, ttl });
      system++;
      continue;
    }
    const parts = Array.isArray(m.content) ? (m.content as MarkedItem[]) : [];
    const ttl = ttlOf(m) ?? parts.map(ttlOf).find(Boolean);
    if (ttl) marks.push({ at: `message:${message}`, ttl });
    message++;
  }
  const request = ttlOf(c);
  if (request) marks.push({ at: "request", ttl: request });
  return marks;
}

/** A finish part's provider metadata carrying Anthropic's cache writes by
 *  TTL, as `@ai-sdk/anthropic` passes them through. */
export function cacheWriteMetadata(writes: { m5?: number; h1?: number }) {
  return {
    anthropic: {
      usage: {
        cache_creation: {
          ...(writes.m5 !== undefined
            ? { ephemeral_5m_input_tokens: writes.m5 }
            : {}),
          ...(writes.h1 !== undefined
            ? { ephemeral_1h_input_tokens: writes.h1 }
            : {}),
        },
      },
    },
  };
}
