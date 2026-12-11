/**
 * AiModelSelectionService (#1179, spec cases 19–29): the repository, tier
 * and entitlement reads are mocked; the catalog is real.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";

import { AI_MODEL_ROLES } from "@portalai/core/registries";

// ── Mocks ─────────────────────────────────────────────────────────────

type Row = {
  id: string;
  organizationId: string;
  role: string;
  modelId: string;
  account: "platform";
};

const mockFindRows = jest.fn<(orgId: string, tx?: unknown) => Promise<Row[]>>();
const mockUpsert = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockReset = jest.fn<(...args: unknown[]) => Promise<boolean>>();
const mockFindOrg = jest.fn<() => Promise<unknown>>();
const mockExecute = jest.fn<(query: unknown) => Promise<unknown>>(
  async () => undefined
);
const TX = { tx: true, execute: mockExecute };

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      organizations: { findById: mockFindOrg },
      organizationAiModels: {
        findByOrganizationId: mockFindRows,
        upsertForRole: mockUpsert,
        resetRole: mockReset,
      },
    },
    transaction: async <R>(fn: (tx: unknown) => Promise<R>) => fn(TX),
  },
}));

const mockResolveTier = jest.fn<() => Promise<unknown>>();
jest.unstable_mockModule("../../services/tier.service.js", () => ({
  TierService: { resolveTier: mockResolveTier, DEFAULT_TIER: "standard" },
}));

const mockModelEntitled =
  jest.fn<(org: string, role: string, id: string) => Promise<boolean>>();
jest.unstable_mockModule("../../services/entitlement.service.js", () => ({
  EntitlementService: { modelEntitled: mockModelEntitled },
}));

const mockWarn = jest.fn();
const mockError = jest.fn();
jest.unstable_mockModule("../../utils/logger.util.js", () => {
  const stub = {
    info: jest.fn(),
    warn: mockWarn,
    error: mockError,
    debug: jest.fn(),
    trace: jest.fn(),
    fatal: jest.fn(),
  };
  return { createLogger: () => ({ ...stub, child: () => stub }) };
});

const { AiModelSelectionService } =
  await import("../../services/ai-model-selection.service.js");
const {
  DEFAULT_CATALOG,
  resolveAiConfig,
  setAiConfigForTesting,
  setTierModelWarnerForTesting,
} = await import("../../config/ai-catalog.config.js");
const { ApiError } = await import("../../services/http.service.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");

// ── Fixtures ──────────────────────────────────────────────────────────

const ORG = "org-1";
const ACTOR = "user-1";
const SONNET = "claude-sonnet-4-6";
const OPUS = "claude-opus-4-8";
const HAIKU = "claude-haiku-4-5-20251001";

const row = (role: string, modelId: string): Row => ({
  id: `row-${role}`,
  organizationId: ORG,
  role,
  modelId,
  account: "platform",
});

const policy = (allowedModels: Record<string, string[]>) => ({
  tier: "plus",
  entitlements: { allowedModels },
});

async function refusal(p: Promise<unknown>) {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as InstanceType<typeof ApiError>;
}

beforeEach(() => {
  jest.clearAllMocks();
  setTierModelWarnerForTesting(() => undefined);
  setAiConfigForTesting(
    resolveAiConfig({
      AI_MODEL_CATALOG: JSON.stringify([
        ...DEFAULT_CATALOG,
        {
          ...DEFAULT_CATALOG[0],
          id: "gone",
          model: "gone",
          displayName: "Gone",
          deprecated: { retiresOn: "2026-01-01" },
        },
      ]),
    }).config
  );
  mockFindOrg.mockResolvedValue({ id: ORG, tier: "plus" });
  mockResolveTier.mockResolvedValue(policy({ agent: [OPUS, HAIKU] }));
  mockFindRows.mockResolvedValue([]);
  mockModelEntitled.mockResolvedValue(true);
});

afterEach(() => {
  setAiConfigForTesting(undefined);
  setTierModelWarnerForTesting(undefined);
});

// ── forCall ───────────────────────────────────────────────────────────

describe("forCall", () => {
  it("returns undefined with no org id, and reads nothing (case 19)", async () => {
    expect(await AiModelSelectionService.forCall(undefined, "agent")).toBe(
      undefined
    );
    expect(mockFindRows).not.toHaveBeenCalled();
    expect(mockResolveTier).not.toHaveBeenCalled();
  });

  it("returns undefined when the role has no saved choice (case 20)", async () => {
    mockFindRows.mockResolvedValue([row("chart_codegen", OPUS)]);
    expect(await AiModelSelectionService.forCall(ORG, "agent")).toBe(undefined);
  });

  it("returns the row's model with the tier's list (case 21)", async () => {
    mockFindRows.mockResolvedValue([row("agent", OPUS)]);
    expect(await AiModelSelectionService.forCall(ORG, "agent")).toEqual({
      modelId: OPUS,
      allowedModels: { agent: [OPUS, HAIKU] },
    });
    expect(mockResolveTier).toHaveBeenCalledWith({ id: ORG, tier: "plus" });
  });

  it("serves the default for a row on an account it can't route yet (#1179 adversarial)", async () => {
    mockWarn.mockClear();
    mockFindRows.mockResolvedValue([
      { ...row("agent", HAIKU), account: "org" as never },
    ]);
    expect(await AiModelSelectionService.forCall(ORG, "agent")).toBe(undefined);
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn.mock.calls[0][0]).toMatchObject({
      event: "ai.selection_account_unsupported",
      organizationId: ORG,
      role: "agent",
      account: "org",
    });
  });

  it("fails open to undefined with one error log when the read throws (case 22)", async () => {
    mockError.mockClear();
    mockFindRows.mockRejectedValue(new Error("connection refused"));
    expect(await AiModelSelectionService.forCall(ORG, "agent")).toBe(undefined);
    expect(mockError).toHaveBeenCalledTimes(1);
    expect(mockError.mock.calls[0][0]).toMatchObject({
      event: "ai.selection_load_failed",
      organizationId: ORG,
      role: "agent",
    });
  });
});

describe("orLoad", () => {
  it("serves the caller's selection, null as the default, and loads only when none was passed", async () => {
    const sel = { modelId: OPUS, allowedModels: {} };
    mockFindRows.mockClear();
    expect(await AiModelSelectionService.orLoad(sel, ORG, "agent")).toBe(sel);
    expect(await AiModelSelectionService.orLoad(null, ORG, "agent")).toBe(
      undefined
    );
    expect(mockFindRows).not.toHaveBeenCalled();

    mockFindRows.mockResolvedValue([]);
    expect(await AiModelSelectionService.orLoad(undefined, ORG, "agent")).toBe(
      undefined
    );
    expect(mockFindRows).toHaveBeenCalledTimes(1);
  });
});

// ── describe ──────────────────────────────────────────────────────────

describe("describe", () => {
  it("returns all six roles in order, with defaults and choices (case 23)", async () => {
    mockFindRows.mockResolvedValue([row("agent", OPUS)]);
    const { roles } = await AiModelSelectionService.describe(ORG);

    expect(roles.map((r) => r.role)).toEqual([...AI_MODEL_ROLES]);
    const agent = roles[0];
    expect(agent).toEqual({
      role: "agent",
      name: "Portal agent",
      description: expect.any(String),
      sends: expect.any(String),
      default: {
        modelId: SONNET,
        displayName: expect.any(String),
        retiresOn: null,
        provider: "anthropic",
      },
      selected: {
        modelId: OPUS,
        account: "platform",
        displayName: expect.any(String),
      },
      effective: expect.objectContaining({
        modelId: OPUS,
        account: "platform",
      }),
      fallback: null,
      choices: [SONNET, OPUS, HAIKU].map((modelId) =>
        expect.objectContaining({ modelId })
      ),
      excluded: [],
    });
    // A role with no row follows its default, and its plan offers only it.
    const chart = roles.find((r) => r.role === "chart_codegen")!;
    expect(chart.selected).toBeNull();
    expect(chart.effective.modelId).toBe(chart.default.modelId);
    expect(chart.choices).toEqual([chart.default]);
  });

  it("reports the default as effective, with the reason, after a downgrade (case 24)", async () => {
    mockFindRows.mockResolvedValue([
      row("agent", OPUS),
      row("chart_codegen", "gone"),
    ]);
    mockResolveTier.mockResolvedValue(policy({}));
    const { roles } = await AiModelSelectionService.describe(ORG);

    const agent = roles[0];
    expect(agent.selected).toEqual(
      expect.objectContaining({ modelId: OPUS, account: "platform" })
    );
    expect(agent.effective.modelId).toBe(SONNET);
    expect(agent.fallback).toEqual({ reason: "not_in_plan" });
    const chart = roles.find((r) => r.role === "chart_codegen")!;
    expect(chart.fallback).toEqual({ reason: "retired" });
  });

  it("reports a row on an account it can't route as not_in_install (#1179 adversarial)", async () => {
    mockFindRows.mockResolvedValue([
      { ...row("agent", HAIKU), account: "org" as never },
    ]);
    const { roles } = await AiModelSelectionService.describe(ORG);
    expect(roles[0].selected).toEqual(
      expect.objectContaining({ modelId: HAIKU, account: "org" })
    );
    expect(roles[0].effective.modelId).toBe(SONNET);
    expect(roles[0].fallback).toEqual({ reason: "not_in_install" });
  });
});

describe("tierModels: what a plan card lists (#1180)", () => {
  it("gives every feature its default first, then what the plan adds", () => {
    const models = AiModelSelectionService.tierModels({
      agent: [HAIKU, "gone", "not-in-catalog"],
    });
    expect(models.map((m) => m.role)).toEqual([
      "agent",
      "chart_codegen",
      "spreadsheet_interpret",
      "api_field_classifier",
      "api_transform_suggester",
      "view_filter_suggester",
    ]);
    // A retired or unknown id isn't listed.
    expect(models[0].models.map((m) => m.modelId)).toEqual([SONNET, HAIKU]);
    expect(models[0].models[0]).toMatchObject({
      displayName: "Claude Sonnet 4.6",
      provider: "anthropic",
    });
    expect(models[1].models.map((m) => m.modelId)).toEqual([OPUS]);
  });
});

describe("describe: what Settings shows (#1180)", () => {
  it("lists the platform's models the plan leaves out, in catalog order", async () => {
    mockResolveTier.mockResolvedValue(policy({}));
    const { roles } = await AiModelSelectionService.describe(ORG);
    const agent = roles[0];
    expect(agent.choices.map((c) => c.modelId)).toEqual([SONNET]);
    expect(agent.excluded.map((c) => c.modelId)).toEqual([OPUS, HAIKU]);
    // A retired model is neither offered nor listed as excluded.
    expect(agent.excluded.some((c) => c.modelId === "gone")).toBe(false);
  });

  it("names each choice's provider", async () => {
    const { roles } = await AiModelSelectionService.describe(ORG);
    for (const r of roles) {
      for (const c of [r.default, r.effective, ...r.choices, ...r.excluded]) {
        expect(c.provider).toBe("anthropic");
      }
    }
  });

  it("names a saved model, and gives null for one the catalog no longer lists", async () => {
    mockFindRows.mockResolvedValue([
      row("agent", OPUS),
      row("chart_codegen", "removed-model"),
    ]);
    const { roles } = await AiModelSelectionService.describe(ORG);
    expect(roles[0].selected?.displayName).toBe("Claude Opus 4.8");
    const chart = roles.find((r) => r.role === "chart_codegen")!;
    expect(chart.selected).toEqual({
      modelId: "removed-model",
      account: "platform",
      displayName: null,
    });
  });

  it("says what each role sends", async () => {
    const { roles } = await AiModelSelectionService.describe(ORG);
    for (const r of roles) expect(r.sends.length).toBeGreaterThan(0);
  });
});

// ── update ────────────────────────────────────────────────────────────

describe("update", () => {
  it("refuses an account other than the platform's, and writes nothing (case 25)", async () => {
    const err = await refusal(
      AiModelSelectionService.update(
        ORG,
        { agent: { modelId: OPUS, account: "org" as never } },
        ACTOR
      )
    );
    expect(err.status).toBe(400);
    expect(err.code).toBe(ApiCode.AI_MODEL_ACCOUNT_UNSUPPORTED);
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockReset).not.toHaveBeenCalled();
  });

  it.each([
    ["unknown", "gpt-oss-120b"],
    ["retired", "gone"],
  ])(
    "refuses an %s id with AI_MODEL_NOT_AVAILABLE (case 26)",
    async (_label, modelId) => {
      const err = await refusal(
        AiModelSelectionService.update(
          ORG,
          { agent: { modelId, account: "platform" } },
          ACTOR
        )
      );
      expect(err.status).toBe(400);
      expect(err.code).toBe(ApiCode.AI_MODEL_NOT_AVAILABLE);
      expect(mockUpsert).not.toHaveBeenCalled();
    }
  );

  it("refuses a model not in the plan, writing nothing for the valid roles (case 27)", async () => {
    mockModelEntitled.mockImplementation(
      async (_org, role) => role === "agent"
    );
    const err = await refusal(
      AiModelSelectionService.update(
        ORG,
        {
          agent: { modelId: OPUS, account: "platform" },
          chart_codegen: { modelId: HAIKU, account: "platform" },
          spreadsheet_interpret: null,
        },
        ACTOR
      )
    );
    expect(err.status).toBe(403);
    expect(err.code).toBe(ApiCode.AI_MODEL_NOT_IN_PLAN);
    expect(err.details).toMatchObject({
      role: "chart_codegen",
      modelId: HAIKU,
    });
    expect(mockUpsert).not.toHaveBeenCalled();
    expect(mockReset).not.toHaveBeenCalled();
  });

  it("stores a selection equal to the default, so it stays if the default moves (case 28)", async () => {
    mockFindRows.mockResolvedValue([row("agent", OPUS)]);
    const { changes } = await AiModelSelectionService.update(
      ORG,
      { agent: { modelId: SONNET, account: "platform" } },
      ACTOR
    );
    expect(mockReset).not.toHaveBeenCalled();
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert.mock.calls[0]).toEqual(
      expect.arrayContaining([ORG, "agent"])
    );
    expect(changes).toEqual([
      {
        role: "agent",
        from: { modelId: OPUS, account: "platform" },
        to: { modelId: SONNET, account: "platform" },
      },
    ]);
  });

  it("lists only changed roles, with from and to, and returns the new state (case 29)", async () => {
    mockFindRows.mockResolvedValue([row("agent", OPUS)]);
    const { changes, payload } = await AiModelSelectionService.update(
      ORG,
      {
        // Unchanged: already saved.
        agent: { modelId: OPUS, account: "platform" },
        // Unchanged: already the default.
        chart_codegen: null,
        // Changed.
        spreadsheet_interpret: { modelId: OPUS, account: "platform" },
      },
      ACTOR
    );
    expect(changes).toEqual([
      {
        role: "spreadsheet_interpret",
        from: null,
        to: { modelId: OPUS, account: "platform" },
      },
    ]);
    expect(mockUpsert).toHaveBeenCalledTimes(1);
    expect(mockUpsert).toHaveBeenCalledWith(
      ORG,
      "spreadsheet_interpret",
      { modelId: OPUS, account: "platform" },
      ACTOR,
      TX
    );
    expect(mockReset).not.toHaveBeenCalled();
    // The previous values were read inside the transaction, after it took
    // the org's save lock (so two saves can't both read the same `from`).
    expect(mockFindRows).toHaveBeenCalledWith(ORG, TX);
    expect(mockExecute).toHaveBeenCalledTimes(1);
    expect(mockExecute.mock.invocationCallOrder[0]).toBeLessThan(
      mockFindRows.mock.invocationCallOrder.at(-1)!
    );
    expect(payload.roles).toHaveLength(AI_MODEL_ROLES.length);
  });
});
