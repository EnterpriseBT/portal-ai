import {
  CreatePortalBodySchema,
  StartPortalBodySchema,
  InitialMessageOutcomeSchema,
  PortalCreateResponsePayloadSchema,
  SendMessageBodySchema,
  UpdatePortalBodySchema,
  UpdatePortalResultBodySchema,
  PinResultBodySchema,
  PinSourceBodySchema,
  PortalMessageResponseSchema,
  PortalBlockTypeSchema,
  PINNABLE_BLOCK_TYPES,
  DeltaEventSchema,
  ToolCallEventSchema,
  ToolCallEndEventSchema,
  ToolResultEventSchema,
  DoneEventSchema,
  StreamErrorEventSchema,
  PortalSSEEventSchema,
  TurnCancelledEventSchema,
  TurnCancelledBlockContentSchema,
  TURN_CANCELLED_BLOCK_TYPE,
  PortalTurnCancelBodySchema,
  PortalTurnCancelResponsePayloadSchema,
  PortalListResponsePayloadSchema,
  MutationResultContentBlockSchema,
  SingleMutationResultContentBlockSchema,
  BulkMutationResultContentBlockSchema,
  isBulkMutationResult,
  MutationOperationSchema,
  MutationToolResultSchema,
  MUTATION_ITEM_CAP,
  capMutationResultContent,
  PinDefinerChangeBodySchema,
  PinExposureResponsePayloadSchema,
  PinViewerSourceChoiceBodySchema,
} from "../../contracts/portal.contract.js";

// #688: list and get rows carry the caller's capabilities.
const CAPS = { read: true, write: true, delete: false };

// ── Helpers ──────────────────────────────────────────────────────────

const validPortal = {
  id: "p-1",
  organizationId: "org-1",
  stationId: "st-1",
  name: "Portal — 2026-03-25",
  created: Date.now(),
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  lastOpened: null,
};

// ── CreatePortalBodySchema ──────────────────────────────────────────

describe("CreatePortalBodySchema", () => {
  it("should accept valid input", () => {
    const result = CreatePortalBodySchema.safeParse({ stationId: "st-1" });
    expect(result.success).toBe(true);
  });

  it("should reject missing stationId", () => {
    const result = CreatePortalBodySchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("should reject empty stationId", () => {
    const result = CreatePortalBodySchema.safeParse({ stationId: "" });
    expect(result.success).toBe(false);
  });

  // #1079: a portal can start with its first message.
  it("accepts an initial message and trims it", () => {
    const result = CreatePortalBodySchema.parse({
      stationId: "st-1",
      initialMessage: "  What changed in Q3?  ",
    });
    expect(result.initialMessage).toBe("What changed in Q3?");
  });

  it("rejects a blank or over-long initial message, naming the field", () => {
    const blank = CreatePortalBodySchema.safeParse({
      stationId: "st-1",
      initialMessage: "   ",
    });
    expect(blank.success).toBe(false);
    expect(blank.error!.issues[0]!.message).toBe("Initial message is required");
    const long = CreatePortalBodySchema.safeParse({
      stationId: "st-1",
      initialMessage: "a".repeat(20_001),
    });
    expect(long.error!.issues[0]!.message).toBe(
      "Initial message must be 20000 characters or fewer"
    );
  });

  it("rejects an unknown key", () => {
    const result = CreatePortalBodySchema.safeParse({
      stationId: "st-1",
      message: "hi",
    });
    expect(result.success).toBe(false);
  });
});

// ── StartPortalBodySchema (#1079) ───────────────────────────────────

describe("StartPortalBodySchema", () => {
  it("accepts a station and a question", () => {
    expect(
      StartPortalBodySchema.parse({ stationId: "st-1", initialMessage: " Hi " })
    ).toEqual({ stationId: "st-1", initialMessage: "Hi" });
  });

  it("requires both, with the start box's messages", () => {
    const result = StartPortalBodySchema.safeParse({
      stationId: "",
      initialMessage: "",
    });
    expect(result.success).toBe(false);
    const byField = Object.fromEntries(
      result.error!.issues.map((i) => [i.path[0], i.message])
    );
    expect(byField).toEqual({
      stationId: "Pick a station",
      initialMessage: "Question is required",
    });
  });
});

// ── InitialMessageOutcomeSchema (#1079) ─────────────────────────────

describe("InitialMessageOutcomeSchema", () => {
  it("parses a pending and a refused outcome", () => {
    expect(
      InitialMessageOutcomeSchema.parse({ status: "pending" }).status
    ).toBe("pending");
    expect(
      InitialMessageOutcomeSchema.parse({
        status: "refused",
        code: "AGENT_TURN_LIMITED",
        message: "Try again in a moment.",
        retryAfterSeconds: 30,
      }).status
    ).toBe("refused");
  });

  it("rides the create response only when present", () => {
    expect(
      PortalCreateResponsePayloadSchema.parse({ portal: validPortal })
        .initialMessage
    ).toBeUndefined();
    expect(
      PortalCreateResponsePayloadSchema.parse({
        portal: validPortal,
        initialMessage: { status: "pending" },
      }).initialMessage
    ).toEqual({ status: "pending" });
  });
});

// ── SendMessageBodySchema ───────────────────────────────────────────

describe("SendMessageBodySchema", () => {
  it("should accept valid input", () => {
    const result = SendMessageBodySchema.safeParse({ message: "hello" });
    expect(result.success).toBe(true);
  });

  it("should reject missing message", () => {
    const result = SendMessageBodySchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("should reject empty message", () => {
    const result = SendMessageBodySchema.safeParse({ message: "" });
    expect(result.success).toBe(false);
  });

  // #1079: every portal message shares one limit.
  it("trims the message and rejects one over the limit", () => {
    expect(SendMessageBodySchema.parse({ message: " hi " }).message).toBe("hi");
    const result = SendMessageBodySchema.safeParse({
      message: "a".repeat(20_001),
    });
    expect(result.error!.issues[0]!.message).toBe(
      "Message must be 20000 characters or fewer"
    );
  });
});

// ── PinResultBodySchema ─────────────────────────────────────────────

// #745: the PATCH bodies are contracts, so a wrongly typed or unknown key is
// a 400 naming it rather than a silent no-op.
describe("UpdatePortalBodySchema", () => {
  const firstPath = (body: unknown) => {
    const r = UpdatePortalBodySchema.safeParse(body);
    return r.success ? null : r.error.issues[0];
  };

  it("accepts a rename, an open, or both", () => {
    expect(UpdatePortalBodySchema.safeParse({ name: "A" }).success).toBe(true);
    expect(
      UpdatePortalBodySchema.safeParse({ lastOpened: 1700000000000 }).success
    ).toBe(true);
    expect(
      UpdatePortalBodySchema.safeParse({ name: "A", lastOpened: 0 }).success
    ).toBe(true);
  });

  it("trims the name", () => {
    expect(UpdatePortalBodySchema.parse({ name: "  A  " })).toEqual({
      name: "A",
    });
  });

  it("rejects a blank name with the message the rename dialog shows", () => {
    expect(firstPath({ name: "   " })?.message).toBe("Name is required");
  });

  it("rejects an empty body", () => {
    expect(firstPath({})?.message).toBe("At least one field must be provided");
  });

  it.each([
    ["a string lastOpened", { lastOpened: "1700000000" }, ["lastOpened"]],
    ["a negative lastOpened", { lastOpened: -1 }, ["lastOpened"]],
    ["a fractional lastOpened", { lastOpened: 1.5 }, ["lastOpened"]],
    ["a numeric name", { name: 123, lastOpened: 1 }, ["name"]],
    ["a blank name", { name: "   " }, ["name"]],
  ])("rejects %s, naming the field", (_label, body, path) => {
    expect(firstPath(body)?.path).toEqual(path);
  });

  it("rejects an unknown key", () => {
    expect(firstPath({ name: "A", extra: 1 })?.code).toBe("unrecognized_keys");
  });
});

describe("UpdatePortalResultBodySchema", () => {
  const first = (body: unknown) => {
    const r = UpdatePortalResultBodySchema.safeParse(body);
    return r.success ? null : r.error.issues[0];
  };

  it("accepts a name and trims it", () => {
    expect(UpdatePortalResultBodySchema.parse({ name: " A " })).toEqual({
      name: "A",
    });
  });

  it.each([
    ["a numeric name", { name: 123 }],
    ["a blank name", { name: "  " }],
    ["a missing name", {}],
  ])("rejects %s, naming the field", (_label, body) => {
    expect(first(body)?.path).toEqual(["name"]);
  });

  it("rejects a blank name with the message the rename dialog shows", () => {
    expect(first({ name: "   " })?.message).toBe("Name is required");
  });

  it("rejects an unknown key", () => {
    expect(first({ name: "A", portalId: "p" })?.code).toBe("unrecognized_keys");
  });
});

describe("PinResultBodySchema", () => {
  it("should accept valid input", () => {
    const result = PinResultBodySchema.safeParse({
      portalId: "p-1",
      blockIndex: 0,
      name: "My Pin",
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing fields", () => {
    const result = PinResultBodySchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("should reject negative blockIndex", () => {
    const result = PinResultBodySchema.safeParse({
      portalId: "p-1",
      blockIndex: -1,
      name: "My Pin",
    });
    expect(result.success).toBe(false);
  });

  it("should reject non-integer blockIndex", () => {
    const result = PinResultBodySchema.safeParse({
      portalId: "p-1",
      blockIndex: 1.5,
      name: "My Pin",
    });
    expect(result.success).toBe(false);
  });
});

// ── PortalMessageResponseSchema ─────────────────────────────────────

// #1389: pin a view or an entity directly.
describe("PinSourceBodySchema", () => {
  it("accepts a view or an entity, with an optional name", () => {
    expect(PinSourceBodySchema.safeParse({ curatedViewId: "v1" }).success).toBe(
      true
    );
    expect(
      PinSourceBodySchema.safeParse({ connectorEntityId: "e1", name: "Mine" })
        .success
    ).toBe(true);
  });

  it("refuses both ids, neither, and an unknown key", () => {
    expect(
      PinSourceBodySchema.safeParse({
        curatedViewId: "v1",
        connectorEntityId: "e1",
      }).success
    ).toBe(false);
    expect(PinSourceBodySchema.safeParse({}).success).toBe(false);
    expect(PinSourceBodySchema.safeParse({ name: "x" }).success).toBe(false);
    expect(
      PinSourceBodySchema.safeParse({ curatedViewId: "v1", extra: 1 }).success
    ).toBe(false);
  });

  it("refuses an empty id and caps the name", () => {
    expect(PinSourceBodySchema.safeParse({ curatedViewId: "" }).success).toBe(
      false
    );
    expect(
      PinSourceBodySchema.safeParse({
        curatedViewId: "v1",
        name: "x".repeat(10_000),
      }).success
    ).toBe(false);
  });
});

describe("PortalMessageResponseSchema", () => {
  const validMessage = {
    id: "m-1",
    portalId: "p-1",
    organizationId: "org-1",
    role: "user",
    blocks: [{ type: "text", content: "hello" }],
    created: Date.now(),
  };

  it("should accept a valid message object", () => {
    const result = PortalMessageResponseSchema.safeParse(validMessage);
    expect(result.success).toBe(true);
  });

  it("should accept role 'user'", () => {
    const result = PortalMessageResponseSchema.safeParse({
      ...validMessage,
      role: "user",
    });
    expect(result.success).toBe(true);
  });

  it("should accept role 'assistant'", () => {
    const result = PortalMessageResponseSchema.safeParse({
      ...validMessage,
      role: "assistant",
    });
    expect(result.success).toBe(true);
  });

  it("should reject invalid role", () => {
    const result = PortalMessageResponseSchema.safeParse({
      ...validMessage,
      role: "system",
    });
    expect(result.success).toBe(false);
  });
  it("carries the model that wrote an assistant turn, or none (#1180)", () => {
    const model = {
      modelId: "claude-sonnet-4-6",
      displayName: "Claude Sonnet 4.6",
      account: "platform",
    };
    for (const m of [model, null, undefined]) {
      expect(
        PortalMessageResponseSchema.safeParse({
          ...validMessage,
          role: "assistant",
          model: m,
        }).success
      ).toBe(true);
    }
  });
});

// ── PortalBlockTypeSchema ────────────────────────────────────────────

describe("PortalBlockTypeSchema", () => {
  // #272: the Vega block types are removed.
  it('should reject the retired "vega" / "vega-lite" block types', () => {
    expect(PortalBlockTypeSchema.safeParse("vega").success).toBe(false);
    expect(PortalBlockTypeSchema.safeParse("vega-lite").success).toBe(false);
  });

  // #268: sandboxed D3 render programs are a first-class block type.
  it('should accept "d3" as a valid block type', () => {
    expect(PortalBlockTypeSchema.safeParse("d3").success).toBe(true);
  });

  // #1049: platform_help's verbatim help entries.
  it('should accept "help" as a valid block type, not pinnable', () => {
    expect(PortalBlockTypeSchema.safeParse("help").success).toBe(true);
    expect(PINNABLE_BLOCK_TYPES.has("help" as never)).toBe(false);
  });

  it('should accept "invitation" as a valid block type, not pinnable (#847)', () => {
    expect(PortalBlockTypeSchema.safeParse("invitation").success).toBe(true);
    expect(PINNABLE_BLOCK_TYPES.has("invitation" as never)).toBe(false);
  });
});

// ── PINNABLE_BLOCK_TYPES ────────────────────────────────────────────

describe("PINNABLE_BLOCK_TYPES", () => {
  // #312 (supersedes the #272/#273 gate): every durable block kind is
  // pinnable — pins materialize a snapshot + pipeline, so viz kinds no
  // longer need the dashboards model to pin safely.
  it("contains every durable block kind", () => {
    expect(PINNABLE_BLOCK_TYPES.has("text")).toBe(true);
    expect(PINNABLE_BLOCK_TYPES.has("data-table")).toBe(true);
    expect(PINNABLE_BLOCK_TYPES.has("d3")).toBe(true);
    expect(PINNABLE_BLOCK_TYPES.has("geo")).toBe(true);
  });

  it("contains no retired or transient type", () => {
    expect(PINNABLE_BLOCK_TYPES.has("vega" as never)).toBe(false);
    expect(PINNABLE_BLOCK_TYPES.has("vega-lite" as never)).toBe(false);
    expect(PINNABLE_BLOCK_TYPES.has("bulk-job-progress" as never)).toBe(false);
    expect(PINNABLE_BLOCK_TYPES.has("tool-call" as never)).toBe(false);
  });
});

// ── MutationResultContentBlockSchema ────────────────────────────────

describe("MutationResultContentBlockSchema", () => {
  describe("Single variant", () => {
    it("accepts a single-item shape with an `item` object", () => {
      const result = MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "created",
        entity: "record",
        item: { entityId: "r-1", summary: { sourceId: "abc" } },
      });
      expect(result.success).toBe(true);
    });

    it("accepts a single-item shape with no summary", () => {
      const result = MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "deleted",
        entity: "field mapping",
        item: { entityId: "fm-1" },
      });
      expect(result.success).toBe(true);
    });

    it("parses as a Single variant through its dedicated schema", () => {
      const parsed = SingleMutationResultContentBlockSchema.parse({
        type: "mutation-result",
        operation: "updated",
        entity: "connector entity",
        item: { entityId: "ce-1", summary: { label: "Customers" } },
      });
      expect(parsed.item.entityId).toBe("ce-1");
    });
  });

  describe("Bulk variant", () => {
    it("accepts a bulk shape with count and items", () => {
      const result = MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "created",
        entity: "record",
        count: 2,
        items: [
          { entityId: "r-1", summary: { sourceId: "a" } },
          { entityId: "r-2" },
        ],
      });
      expect(result.success).toBe(true);
    });

    it("rejects bulk with fewer than 2 items", () => {
      const result = BulkMutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "created",
        entity: "record",
        count: 1,
        items: [{ entityId: "r-1" }],
      });
      expect(result.success).toBe(false);
    });
  });

  describe("Discriminator", () => {
    it("isBulkMutationResult returns false for Single", () => {
      const block = SingleMutationResultContentBlockSchema.parse({
        type: "mutation-result",
        operation: "created",
        entity: "record",
        item: { entityId: "r-1" },
      });
      expect(isBulkMutationResult(block)).toBe(false);
    });

    it("isBulkMutationResult returns true for Bulk", () => {
      const block = BulkMutationResultContentBlockSchema.parse({
        type: "mutation-result",
        operation: "created",
        entity: "record",
        count: 2,
        items: [{ entityId: "r-1" }, { entityId: "r-2" }],
      });
      expect(isBulkMutationResult(block)).toBe(true);
    });
  });

  describe("Rejections", () => {
    it("rejects invalid operation", () => {
      const result = MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "upserted",
        entity: "record",
        item: { entityId: "r-1" },
      });
      expect(result.success).toBe(false);
    });

    it("rejects missing entity", () => {
      const result = MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "created",
        item: { entityId: "r-1" },
      });
      expect(result.success).toBe(false);
    });

    it("rejects a shape with neither item nor items", () => {
      const result = MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "deleted",
        entity: "record",
      });
      expect(result.success).toBe(false);
    });
  });
});

// ── DeltaEventSchema ────────────────────────────────────────────────

describe("DeltaEventSchema", () => {
  it("should accept valid delta event", () => {
    const result = DeltaEventSchema.safeParse({
      type: "delta",
      content: "text",
    });
    expect(result.success).toBe(true);
  });

  it("should reject wrong type", () => {
    const result = DeltaEventSchema.safeParse({
      type: "done",
      content: "text",
    });
    expect(result.success).toBe(false);
  });

  it("should reject missing content", () => {
    const result = DeltaEventSchema.safeParse({ type: "delta" });
    expect(result.success).toBe(false);
  });
});

// ── ToolCallEventSchema (#279) ──────────────────────────────────────

describe("ToolCallEventSchema", () => {
  it("should accept valid tool call event", () => {
    const result = ToolCallEventSchema.safeParse({
      type: "tool_call",
      toolCallId: "call-1",
      toolName: "visualize_d3",
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing toolCallId", () => {
    const result = ToolCallEventSchema.safeParse({
      type: "tool_call",
      toolName: "visualize_d3",
    });
    expect(result.success).toBe(false);
  });

  it("should reject wrong type", () => {
    const result = ToolCallEventSchema.safeParse({
      type: "tool_result",
      toolCallId: "call-1",
      toolName: "visualize_d3",
    });
    expect(result.success).toBe(false);
  });
});

// ── ToolCallEndEventSchema (#279) ───────────────────────────────────

describe("ToolCallEndEventSchema", () => {
  it("should accept valid tool call end event", () => {
    const result = ToolCallEndEventSchema.safeParse({
      type: "tool_call_end",
      toolCallId: "call-1",
      toolName: "hypothesis_test",
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing toolCallId", () => {
    const result = ToolCallEndEventSchema.safeParse({
      type: "tool_call_end",
      toolName: "hypothesis_test",
    });
    expect(result.success).toBe(false);
  });
});

// ── ToolResultEventSchema ───────────────────────────────────────────

describe("ToolResultEventSchema", () => {
  it("should accept valid tool result event", () => {
    const result = ToolResultEventSchema.safeParse({
      type: "tool_result",
      toolName: "sql_query",
      result: { rows: [], columns: [] },
    });
    expect(result.success).toBe(true);
  });

  it("should reject wrong type", () => {
    const result = ToolResultEventSchema.safeParse({
      type: "delta",
      toolName: "sql_query",
      result: {},
    });
    expect(result.success).toBe(false);
  });

  // #279 D3: the step-lifecycle events are additive — `tool_result` keeps its
  // exact shape. It must still parse WITHOUT a `toolCallId`, which is what
  // proves no required field was bolted on when `tool_call_end` was added.
  it("should still parse without a toolCallId (additive-contract pin)", () => {
    const result = ToolResultEventSchema.safeParse({
      type: "tool_result",
      toolName: "sql_query",
      result: { rows: [] },
    });
    expect(result.success).toBe(true);
    expect(Object.keys(ToolResultEventSchema.shape).sort()).toEqual([
      "result",
      "toolName",
      "type",
    ]);
  });
});

// ── DoneEventSchema ─────────────────────────────────────────────────

describe("DoneEventSchema", () => {
  it("should accept valid done event", () => {
    const result = DoneEventSchema.safeParse({
      type: "done",
      portalId: "p-1",
      messageId: "m-1",
      model: null,
    });
    expect(result.success).toBe(true);
  });

  it("names the stored model, and requires the field (#1180)", () => {
    const base = { type: "done", portalId: "p-1", messageId: "m-1" };
    expect(
      DoneEventSchema.safeParse({
        ...base,
        model: {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          account: "platform",
        },
      }).success
    ).toBe(true);
    expect(DoneEventSchema.safeParse(base).success).toBe(false);
  });

  it("should reject wrong type", () => {
    const result = DoneEventSchema.safeParse({
      type: "delta",
      portalId: "p-1",
      messageId: "m-1",
    });
    expect(result.success).toBe(false);
  });

  it("should reject missing fields", () => {
    const result = DoneEventSchema.safeParse({ type: "done" });
    expect(result.success).toBe(false);
  });
});

// ── PortalSSEEventSchema (#279) ─────────────────────────────────────

describe("PortalSSEEventSchema", () => {
  const events = [
    { type: "delta", content: "hi" },
    { type: "tool_call", toolCallId: "c-1", toolName: "sql_query" },
    { type: "tool_call_end", toolCallId: "c-1", toolName: "sql_query" },
    { type: "tool_result", toolName: "sql_query", result: {} },
    { type: "done", portalId: "p-1", messageId: "m-1", model: null },
    { type: "stream_error", message: "boom" },
  ];

  it.each(events)("should discriminate the $type event", (event) => {
    const result = PortalSSEEventSchema.safeParse(event);
    expect(result.success).toBe(true);
  });

  it("should cover every event name on the wire", () => {
    expect(events).toHaveLength(6);
  });

  it("should reject an unknown event type", () => {
    const result = PortalSSEEventSchema.safeParse({
      type: "tool_progress",
      toolCallId: "c-1",
    });
    expect(result.success).toBe(false);
  });

  it("should reject a known type with the wrong payload", () => {
    const result = PortalSSEEventSchema.safeParse({
      type: "tool_call",
      toolName: "sql_query",
    });
    expect(result.success).toBe(false);
  });
});

// ── StreamErrorEventSchema ──────────────────────────────────────────

describe("StreamErrorEventSchema", () => {
  it("should accept valid stream error event", () => {
    const result = StreamErrorEventSchema.safeParse({
      type: "stream_error",
      message: "Connection lost",
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing message", () => {
    const result = StreamErrorEventSchema.safeParse({ type: "stream_error" });
    expect(result.success).toBe(false);
  });
});

// ── PortalListResponsePayloadSchema ─────────────────────────────────

describe("PortalListResponsePayloadSchema", () => {
  it("should accept a valid response with portals array", () => {
    const result = PortalListResponsePayloadSchema.safeParse({
      total: 1,
      limit: 20,
      offset: 0,
      portals: [{ ...validPortal, capabilities: CAPS }],
    });
    expect(result.success).toBe(true);
  });

  it("should accept an empty portals array", () => {
    const result = PortalListResponsePayloadSchema.safeParse({
      total: 0,
      limit: 20,
      offset: 0,
      portals: [],
    });
    expect(result.success).toBe(true);
  });

  it("should reject missing pagination fields", () => {
    const result = PortalListResponsePayloadSchema.safeParse({
      portals: [],
    });
    expect(result.success).toBe(false);
  });
});

describe("PortalListResponsePayloadSchema capabilities (#688)", () => {
  it("rejects a row without capabilities", () => {
    expect(
      PortalListResponsePayloadSchema.safeParse({
        total: 1,
        limit: 20,
        offset: 0,
        portals: [validPortal],
      }).success
    ).toBe(false);
  });
});

// ── #1156: relationship verbs, targets, no-change and refused items ──

describe("MutationResultContentBlockSchema (#1156 extensions)", () => {
  const single = {
    type: "mutation-result" as const,
    operation: "created" as const,
    entity: "role",
    item: { entityId: "r-1", label: "Editor" },
  };

  it.each([
    "created",
    "updated",
    "deleted",
    "attached",
    "detached",
    "shared",
    "revoked",
    "assigned",
    "unassigned",
    "set",
  ])("accepts the %s verb", (operation) => {
    expect(MutationOperationSchema.safeParse(operation).success).toBe(true);
  });

  it("rejects an unknown verb", () => {
    expect(MutationOperationSchema.safeParse("moved").success).toBe(false);
  });

  it("accepts an item with a label and a ref, both optional", () => {
    expect(
      MutationResultContentBlockSchema.safeParse({
        ...single,
        item: {
          entityId: "v-1",
          label: "Top customers",
          ref: { type: "curated_view", id: "v-1" },
        },
      }).success
    ).toBe(true);
  });

  it("rejects a ref with an empty type or id", () => {
    for (const ref of [
      { type: "", id: "v-1" },
      { type: "curated_view", id: "" },
    ]) {
      expect(
        MutationResultContentBlockSchema.safeParse({
          ...single,
          item: { entityId: "v-1", ref },
        }).success
      ).toBe(false);
    }
  });

  it("accepts a target, unchanged and refused items", () => {
    expect(
      MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "attached",
        entity: "curated view",
        count: 2,
        items: [
          {
            entityId: "v-1",
            label: "A",
            ref: { type: "curated_view", id: "v-1" },
          },
          { entityId: "v-2", label: "B" },
        ],
        target: {
          entity: "station",
          label: "Sales",
          ref: { type: "station", id: "s-1" },
        },
        unchanged: [{ label: "C", reason: "already attached" }],
        refused: [
          { label: "D", code: "TOOL_PERMISSION_DENIED", reason: "no access" },
        ],
      }).success
    ).toBe(true);
  });

  it("rejects more than MUTATION_ITEM_CAP items, unchanged or refused", () => {
    const many = Array.from({ length: MUTATION_ITEM_CAP + 1 }, (_, i) => ({
      entityId: `v-${i}`,
    }));
    const notes = Array.from({ length: MUTATION_ITEM_CAP + 1 }, (_, i) => ({
      label: `v-${i}`,
      reason: "already attached",
    }));
    const refusals = notes.map((n) => ({ ...n, code: "X" }));
    const bulk = {
      type: "mutation-result" as const,
      operation: "attached" as const,
      entity: "curated view",
      count: 2,
      items: many.slice(0, 2),
    };
    expect(
      MutationResultContentBlockSchema.safeParse({
        ...bulk,
        count: many.length,
        items: many,
      }).success
    ).toBe(false);
    expect(
      MutationResultContentBlockSchema.safeParse({ ...bulk, unchanged: notes })
        .success
    ).toBe(false);
    expect(
      MutationResultContentBlockSchema.safeParse({ ...bulk, refused: refusals })
        .success
    ).toBe(false);
  });

  it("accepts a bulk count larger than the stored items (capped), not smaller", () => {
    const items = [{ entityId: "a" }, { entityId: "b" }];
    const bulk = {
      type: "mutation-result" as const,
      operation: "assigned" as const,
      entity: "object",
      items,
    };
    expect(
      MutationResultContentBlockSchema.safeParse({ ...bulk, count: 60 }).success
    ).toBe(true);
    expect(
      BulkMutationResultContentBlockSchema.safeParse({ ...bulk, count: 1 })
        .success
    ).toBe(false);
  });

  it("still parses a pre-#1156 entity_management block", () => {
    expect(
      MutationResultContentBlockSchema.safeParse({
        type: "mutation-result",
        operation: "updated",
        entity: "record",
        count: 2,
        items: [
          { entityId: "r-1", summary: { fields: ["name"] } },
          { entityId: "r-2", summary: { fields: ["name"] } },
        ],
      }).success
    ).toBe(true);
  });
});

describe("MutationToolResultSchema (#1156)", () => {
  it("accepts a write tool's result", () => {
    expect(
      MutationToolResultSchema.safeParse({
        success: true,
        operation: "detached",
        entity: "curated view",
        items: [{ entityId: "v-1", label: "A" }],
        target: { entity: "station", label: "Sales" },
        unchanged: [{ label: "B", reason: "not attached" }],
      }).success
    ).toBe(true);
  });

  it("refuses a result where nothing changed", () => {
    expect(
      MutationToolResultSchema.safeParse({
        success: true,
        operation: "attached",
        entity: "curated view",
        items: [],
        unchanged: [{ label: "B", reason: "already attached" }],
      }).success
    ).toBe(false);
  });

  it("refuses a failed result", () => {
    expect(
      MutationToolResultSchema.safeParse({
        success: false,
        operation: "created",
        entity: "role",
        items: [{ entityId: "r-1" }],
      }).success
    ).toBe(false);
  });
});

describe("capMutationResultContent (#1156)", () => {
  const items = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ entityId: `r-${i}` }));

  it("trims a stored card saved before the cap, keeping its true count", () => {
    const old = {
      type: "mutation-result",
      operation: "created",
      entity: "record",
      count: 80,
      items: items(80),
    };
    const capped = capMutationResultContent(old) as typeof old;
    expect(capped.items).toHaveLength(MUTATION_ITEM_CAP);
    expect(capped.count).toBe(80);
    expect(MutationResultContentBlockSchema.safeParse(capped).success).toBe(
      true
    );
  });

  it("sets count from the items when an old card had none", () => {
    const capped = capMutationResultContent({
      type: "mutation-result",
      operation: "deleted",
      entity: "record",
      items: items(70),
    }) as { count: number; items: unknown[] };
    expect(capped.count).toBe(70);
    expect(capped.items).toHaveLength(MUTATION_ITEM_CAP);
  });

  it("trims the no-change and not-done lists too", () => {
    const capped = capMutationResultContent({
      type: "mutation-result",
      operation: "attached",
      entity: "curated view",
      count: 2,
      items: items(2),
      unchanged: Array.from({ length: 60 }, () => ({
        label: "x",
        reason: "already attached",
      })),
    }) as { unchanged: unknown[] };
    expect(capped.unchanged).toHaveLength(MUTATION_ITEM_CAP);
  });

  it("returns anything else unchanged", () => {
    const small = {
      type: "mutation-result",
      operation: "created",
      entity: "record",
      item: { entityId: "r-1" },
    };
    expect(capMutationResultContent(small)).toBe(small);
    expect(capMutationResultContent(null)).toBeNull();
    expect(capMutationResultContent("x")).toBe("x");
  });
});

// ── Turn cancel (#1244) ─────────────────────────────────────────────

describe("turn cancel contracts (#1244)", () => {
  it("parses a cancelled-turn block's content, and refuses one without who and when", () => {
    expect(TURN_CANCELLED_BLOCK_TYPE).toBe("turn-cancelled");
    expect(
      TurnCancelledBlockContentSchema.safeParse({
        cancelledAt: 1_796_775_475_648,
        cancelledBy: "user-1",
      }).success
    ).toBe(true);
    expect(
      TurnCancelledBlockContentSchema.safeParse({ cancelledAt: 1 }).success
    ).toBe(false);
  });

  it("parses the turn_cancelled event and refuses another type", () => {
    const event = {
      type: "turn_cancelled",
      portalId: "p-1",
      messageId: "m-1",
      model: null,
    };
    expect(TurnCancelledEventSchema.safeParse(event).success).toBe(true);
    expect(
      TurnCancelledEventSchema.safeParse({ ...event, type: "done" }).success
    ).toBe(false);
  });

  it("admits turn_cancelled to the portal SSE event union", () => {
    expect(
      PortalSSEEventSchema.safeParse({
        type: "turn_cancelled",
        portalId: "p-1",
        messageId: "m-1",
        model: null,
      }).success
    ).toBe(true);
  });

  it("carries the turn's model on turn_cancelled, required like done's (#1180)", () => {
    const base = { type: "turn_cancelled", portalId: "p-1", messageId: "m-1" };
    expect(TurnCancelledEventSchema.safeParse(base).success).toBe(false);
    expect(
      TurnCancelledEventSchema.safeParse({
        ...base,
        model: {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          account: "platform",
        },
      }).success
    ).toBe(true);
  });

  it("takes an empty cancel body, refuses an unknown key, and returns the pending message id", () => {
    expect(PortalTurnCancelBodySchema.safeParse({}).success).toBe(true);
    expect(
      PortalTurnCancelBodySchema.safeParse({ messageId: "m-1" }).success
    ).toBe(false);
    expect(
      PortalTurnCancelResponsePayloadSchema.safeParse({ messageId: "m-1" })
        .success
    ).toBe(true);
  });
});

// #1248: whose access a pin runs with.
describe("PinDefinerChangeBodySchema", () => {
  it("accepts each mode", () => {
    for (const body of [
      { type: "user" },
      { type: "group", groupId: "grp-1" },
      { type: "viewer" },
    ]) {
      expect(PinDefinerChangeBodySchema.safeParse(body).success).toBe(true);
    }
  });

  it("needs a groupId for a group", () => {
    expect(
      PinDefinerChangeBodySchema.safeParse({ type: "group" }).success
    ).toBe(false);
    expect(
      PinDefinerChangeBodySchema.safeParse({ type: "group", groupId: "" })
        .success
    ).toBe(false);
  });

  it("is strict: an unknown key, or a groupId on another mode, is refused", () => {
    expect(
      PinDefinerChangeBodySchema.safeParse({ type: "user", groupId: "grp-1" })
        .success
    ).toBe(false);
    expect(
      PinDefinerChangeBodySchema.safeParse({ type: "viewer", extra: true })
        .success
    ).toBe(false);
  });

  it("refuses a mode outside the union (role is gone)", () => {
    expect(
      PinDefinerChangeBodySchema.safeParse({ type: "role", roleId: "r" })
        .success
    ).toBe(false);
  });
});

describe("PinExposureResponsePayloadSchema", () => {
  it("allows a count that ran out of time", () => {
    expect(
      PinExposureResponsePayloadSchema.safeParse({
        mode: "group",
        sources: [
          { key: "deals", label: "Deals", rowCount: null, columnCount: 3 },
        ],
      }).success
    ).toBe(true);
  });
});

describe("PinViewerSourceChoiceBodySchema (#1248)", () => {
  it("takes one view id, strictly", () => {
    expect(
      PinViewerSourceChoiceBodySchema.safeParse({ curatedViewId: "v-1" })
        .success
    ).toBe(true);
    expect(PinViewerSourceChoiceBodySchema.safeParse({}).success).toBe(false);
    expect(
      PinViewerSourceChoiceBodySchema.safeParse({
        curatedViewId: "v-1",
        key: "deals",
      }).success
    ).toBe(false);
  });
});

// ── The viewer's time zone (#1407) ────────────────────────────────────

describe("a turn's timeZone (#1407)", () => {
  const bodies = [
    ["CreatePortalBodySchema", CreatePortalBodySchema, { stationId: "st-1" }],
    [
      "StartPortalBodySchema",
      StartPortalBodySchema,
      { stationId: "st-1", initialMessage: "Hi" },
    ],
    ["SendMessageBodySchema", SendMessageBodySchema, { message: "Hi" }],
  ] as const;

  it.each(bodies)("%s leaves timeZone optional", (_name, schema, body) => {
    expect(schema.safeParse(body).success).toBe(true);
  });

  it.each(bodies)("%s carries a valid zone", (_name, schema, body) => {
    const result = schema.safeParse({ ...body, timeZone: "Asia/Tokyo" });
    expect(result.success).toBe(true);
    expect(result.data).toMatchObject({ timeZone: "Asia/Tokyo" });
  });

  it.each(bodies)(
    "%s carries a zone by its canonical name",
    (_name, schema, body) => {
      const result = schema.safeParse({ ...body, timeZone: "US/Pacific-New" });
      expect(result.success).toBe(true);
      expect(result.data).toMatchObject({ timeZone: "America/Los_Angeles" });
    }
  );

  it.each(bodies)("%s refuses a zone that isn't one", (_name, schema, body) => {
    const result = schema.safeParse({ ...body, timeZone: "Mars/Olympus" });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["timeZone"]);
  });
});
