/**
 * A recording HTTP stub for the provider wire tests (#1176). Injected as a
 * provider's `fetch` (ProviderRegistry.setFetchForTesting), it records every
 * request and answers with a responder in that provider's response shape.
 */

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
