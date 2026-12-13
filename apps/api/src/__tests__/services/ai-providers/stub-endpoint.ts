/**
 * A recording HTTP stub for the provider wire tests (#1176). Injected as a
 * provider's `fetch` (ProviderRegistry.setFetchForTesting), it records every
 * request and answers with a responder in that provider's response shape.
 */
import { EventStreamCodec } from "@smithy/eventstream-codec";
import { fromUtf8, toUtf8 } from "@smithy/util-utf8";

export interface RecordedRequest {
  url: string;
  host: string;
  headers: Record<string, string>;
  /** The parsed JSON body, or the raw text when it isn't JSON. */
  body: Record<string, unknown>;
}

export type Responder = (request: RecordedRequest) => Response;

export interface StubEndpoint {
  fetch: typeof globalThis.fetch;
  requests: RecordedRequest[];
}

export function stubEndpoint(responder: Responder): StubEndpoint {
  const requests: RecordedRequest[] = [];
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const raw = typeof init?.body === "string" ? init.body : "";
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      body = { raw };
    }
    const request: RecordedRequest = {
      url,
      host: new URL(url).host,
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body,
    };
    requests.push(request);
    return responder(request);
  }) as typeof globalThis.fetch;
  return { fetch, requests };
}

export const json = (value: unknown): Response =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
  });

/** A server-sent event stream; each event is `[name, data]`, name optional. */
export const sse = (events: Array<[string | null, unknown]>): Response =>
  new Response(
    events
      .map(
        ([name, data]) =>
          `${name ? `event: ${name}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`
      )
      .join(""),
    { headers: { "content-type": "text/event-stream" } }
  );

// ─── Anthropic Messages API ─────────────────────────────────────────────────

const ANTHROPIC_USAGE = { input_tokens: 10, output_tokens: 2 };

export const anthropicText = (text: string): Response =>
  json({
    id: "msg_stub",
    type: "message",
    role: "assistant",
    model: "stub",
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: ANTHROPIC_USAGE,
  });

export const anthropicToolStream = (
  name: string,
  input: Record<string, unknown>
): Response =>
  sse([
    [
      "message_start",
      {
        type: "message_start",
        message: {
          id: "msg_stub",
          type: "message",
          role: "assistant",
          model: "stub",
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 10, output_tokens: 1 },
        },
      },
    ],
    [
      "content_block_start",
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "tool_use", id: "toolu_stub", name, input: {} },
      },
    ],
    [
      "content_block_delta",
      {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: JSON.stringify(input),
        },
      },
    ],
    ["content_block_stop", { type: "content_block_stop", index: 0 }],
    [
      "message_delta",
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use", stop_sequence: null },
        usage: { output_tokens: 5 },
      },
    ],
    ["message_stop", { type: "message_stop" }],
  ]);

// ─── OpenAI Responses API (openai, azure) ───────────────────────────────────

const RESPONSES_USAGE = {
  input_tokens: 10,
  input_tokens_details: { cached_tokens: 0 },
  output_tokens: 2,
  output_tokens_details: { reasoning_tokens: 0 },
  total_tokens: 12,
};

const response = (output: unknown[]) => ({
  id: "resp_stub",
  object: "response",
  created_at: 1_700_000_000,
  status: "completed",
  model: "stub",
  output,
  usage: RESPONSES_USAGE,
  incomplete_details: null,
});

const outputMessage = (text: string) => ({
  type: "message",
  id: "msg_stub",
  status: "completed",
  role: "assistant",
  content: [{ type: "output_text", text, annotations: [] }],
});

export const responsesText = (text: string): Response =>
  json(response([outputMessage(text)]));

export const responsesToolStream = (
  name: string,
  input: Record<string, unknown>
): Response => {
  const args = JSON.stringify(input);
  const item = {
    type: "function_call",
    id: "fc_stub",
    call_id: "call_stub",
    name,
    arguments: args,
    status: "completed",
  };
  return sse([
    [
      "response.created",
      {
        type: "response.created",
        sequence_number: 0,
        response: { ...response([]), status: "in_progress", usage: null },
      },
    ],
    [
      "response.output_item.added",
      {
        type: "response.output_item.added",
        sequence_number: 1,
        output_index: 0,
        item: { ...item, arguments: "", status: "in_progress" },
      },
    ],
    [
      "response.function_call_arguments.delta",
      {
        type: "response.function_call_arguments.delta",
        sequence_number: 2,
        item_id: "fc_stub",
        output_index: 0,
        delta: args,
      },
    ],
    [
      "response.output_item.done",
      {
        type: "response.output_item.done",
        sequence_number: 3,
        output_index: 0,
        item,
      },
    ],
    [
      "response.completed",
      {
        type: "response.completed",
        sequence_number: 4,
        response: response([item]),
      },
    ],
  ]);
};

// ─── OpenAI chat completions (openai-compatible) ────────────────────────────

const CHAT_USAGE = {
  prompt_tokens: 10,
  completion_tokens: 2,
  total_tokens: 12,
};

export const chatText = (text: string): Response =>
  json({
    id: "chatcmpl_stub",
    object: "chat.completion",
    created: 1_700_000_000,
    model: "stub",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: text },
        finish_reason: "stop",
      },
    ],
    usage: CHAT_USAGE,
  });

export const chatToolStream = (
  name: string,
  input: Record<string, unknown>
): Response => {
  const chunk = (choice: Record<string, unknown>, extra = {}) => ({
    id: "chatcmpl_stub",
    object: "chat.completion.chunk",
    created: 1_700_000_000,
    model: "stub",
    choices: [{ index: 0, ...choice }],
    ...extra,
  });
  return sse([
    [
      null,
      chunk({
        delta: {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              index: 0,
              id: "call_stub",
              type: "function",
              function: { name, arguments: JSON.stringify(input) },
            },
          ],
        },
        finish_reason: null,
      }),
    ],
    [
      null,
      chunk({ delta: {}, finish_reason: "tool_calls" }, { usage: CHAT_USAGE }),
    ],
    [null, "[DONE]"],
  ]);
};

// ─── Amazon Bedrock Converse ────────────────────────────────────────────────

const BEDROCK_USAGE = { inputTokens: 10, outputTokens: 2, totalTokens: 12 };

/** A Converse reply: text, or a tool use (the SDK's forced `json` tool for
 *  structured output on Claude). */
export const bedrockReply = (
  content: { text: string } | { tool: string; input: Record<string, unknown> }
): Response =>
  json({
    output: {
      message: {
        role: "assistant",
        content: [
          "text" in content
            ? { text: content.text }
            : {
                toolUse: {
                  toolUseId: "tooluse_stub",
                  name: content.tool,
                  input: content.input,
                },
              },
        ],
      },
    },
    stopReason: "text" in content ? "end_turn" : "tool_use",
    usage: BEDROCK_USAGE,
    metrics: { latencyMs: 1 },
  });

const codec = new EventStreamCodec(toUtf8, fromUtf8);

/** One AWS event-stream frame carrying `body` as event `type`. */
const frame = (type: string, body: unknown): Uint8Array =>
  codec.encode({
    headers: {
      ":message-type": { type: "string", value: "event" },
      ":event-type": { type: "string", value: type },
      ":content-type": { type: "string", value: "application/json" },
    },
    body: fromUtf8(JSON.stringify(body)),
  });

export const bedrockToolStream = (
  name: string,
  input: Record<string, unknown>
): Response => {
  const frames = [
    frame("messageStart", { role: "assistant" }),
    frame("contentBlockStart", {
      contentBlockIndex: 0,
      start: { toolUse: { toolUseId: "tooluse_stub", name } },
    }),
    frame("contentBlockDelta", {
      contentBlockIndex: 0,
      delta: { toolUse: { input: JSON.stringify(input) } },
    }),
    frame("contentBlockStop", { contentBlockIndex: 0 }),
    frame("messageStop", { stopReason: "tool_use" }),
    frame("metadata", { usage: BEDROCK_USAGE, metrics: { latencyMs: 1 } }),
  ];
  const bytes = new Uint8Array(frames.reduce((n, f) => n + f.length, 0));
  let at = 0;
  for (const f of frames) {
    bytes.set(f, at);
    at += f.length;
  }
  return new Response(bytes, {
    headers: { "content-type": "application/vnd.amazon.eventstream" },
  });
};

// ─── Vertex Gemini generateContent ──────────────────────────────────────────

const GEMINI_USAGE = {
  promptTokenCount: 10,
  candidatesTokenCount: 2,
  totalTokenCount: 12,
};

const geminiResponse = (parts: unknown[]) => ({
  candidates: [
    { content: { role: "model", parts }, finishReason: "STOP", index: 0 },
  ],
  usageMetadata: GEMINI_USAGE,
});

export const geminiText = (text: string): Response =>
  json(geminiResponse([{ text }]));

export const geminiToolStream = (
  name: string,
  input: Record<string, unknown>
): Response =>
  sse([[null, geminiResponse([{ functionCall: { name, args: input } }])]]);
