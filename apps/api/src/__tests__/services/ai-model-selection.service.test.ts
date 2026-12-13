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
  account: "platform" | "org";
  credentialId?: string | null;
};

const mockFindRows = jest.fn<(orgId: string, tx?: unknown) => Promise<Row[]>>();
const mockUpsert = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockReset = jest.fn<(...args: unknown[]) => Promise<boolean>>();
const mockFindOrg = jest.fn<() => Promise<unknown>>();
const mockExecute = jest.fn<(query: unknown) => Promise<unknown>>(
  async () => undefined
);
const TX = { tx: true, execute: mockExecute };

const mockFindForCall = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockListCredentials = jest.fn<(...args: unknown[]) => Promise<unknown>>(
  async () => []
);
const mockFindCredential = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      organizations: { findById: mockFindOrg },
      organizationAiCredentials: {
        findForCall: mockFindForCall,
        findByOrganizationId: mockListCredentials,
        findOneForOrganization: mockFindCredential,
      },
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
const mockByoEntitled = jest.fn<(org: string) => Promise<boolean>>();
jest.unstable_mockModule("../../services/entitlement.service.js", () => ({
  EntitlementService: {
    modelEntitled: mockModelEntitled,
    byoModelCredentialsEntitled: mockByoEntitled,
  },
}));

const mockTestRole = jest.fn<(...args: unknown[]) => Promise<void>>();
jest.unstable_mockModule("../../services/ai-credential-test.service.js", () => {
  class AiCredentialTestError extends Error {
    constructor(readonly rejection: string) {
      super(rejection);
    }
  }
  return {
    AiCredentialTestError,
    AiCredentialTestService: { testRole: mockTestRole },
  };
});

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

const orgRow = (role: string, modelId: string): Row => ({
  ...row(role, modelId),
  account: "org",
  credentialId: "cred-1",
});

const CRED_ROW = {
  id: "cred-1",
  organizationId: ORG,
  name: "Acme prod",
  provider: "anthropic",
  version: 2,
  status: "active",
  rejectedReason: null,
  keyHint: "…6789",
  region: null,
  resourceName: null,
  location: null,
  project: null,
};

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
      AI_BYO_POLICY: JSON.stringify({
        enabled: true,
        connectionTypes: ["anthropic"],
      }),
    }).config
  );
  mockFindOrg.mockResolvedValue({ id: ORG, tier: "plus" });
  mockResolveTier.mockResolvedValue(policy({ agent: [OPUS, HAIKU] }));
  mockFindRows.mockResolvedValue([]);
  mockModelEntitled.mockResolvedValue(true);
  mockByoEntitled.mockResolvedValue(true);
  mockTestRole.mockResolvedValue(undefined);
  mockListCredentials.mockResolvedValue([]);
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
      account: "platform",
      modelId: OPUS,
      allowedModels: { agent: [OPUS, HAIKU] },
    });
    expect(mockResolveTier).toHaveBeenCalledWith({ id: ORG, tier: "plus" });
  });

  it("loads an org row's credential, entitlement and policy (#1181)", async () => {
    mockFindRows.mockResolvedValue([orgRow("agent", OPUS)]);
    mockFindForCall.mockResolvedValue({
      row: CRED_ROW,
      secrets: { apiKey: "sk-ant-org" },
    });
    const sel = await AiModelSelectionService.forCall(ORG, "agent");
    expect(mockFindForCall).toHaveBeenCalledWith(ORG, "cred-1");
    expect(sel).toMatchObject({
      account: "org",
      modelId: OPUS,
      byoEntitled: true,
      byoPolicy: { enabled: true, connectionTypes: ["anthropic"] },
      credential: {
        id: "cred-1",
        version: 2,
        name: "Acme prod",
        status: "active",
        secrets: { apiKey: "sk-ant-org" },
      },
    });
  });

  it("a missing or undecryptable credential loads as null; a read failure on an org row throws (#1181)", async () => {
    mockFindRows.mockResolvedValue([orgRow("agent", OPUS)]);
    mockFindForCall.mockResolvedValue({ row: CRED_ROW, secrets: null });
    expect(await AiModelSelectionService.forCall(ORG, "agent")).toMatchObject({
      account: "org",
      credential: null,
      // Undecryptable, not gone: the call says its key can't be read.
      unreadableCredential: { id: CRED_ROW.id, provider: CRED_ROW.provider },
    });
    mockFindForCall.mockResolvedValue(null);
    const gone = await AiModelSelectionService.forCall(ORG, "agent");
    expect(gone).toMatchObject({ account: "org", credential: null });
    expect(gone).not.toHaveProperty("unreadableCredential");
    mockFindForCall.mockRejectedValue(new Error("connection refused"));
    await expect(
      AiModelSelectionService.forCall(ORG, "agent")
    ).rejects.toMatchObject({
      name: "AiCallError",
      kind: "org_credential_unavailable",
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

describe("accountFor (#1181)", () => {
  it("answers org for a role saved on the org's account, platform otherwise and on a failed read", async () => {
    mockFindRows.mockResolvedValue([
      orgRow("agent", OPUS),
      row("chart_codegen", OPUS),
    ]);
    expect(await AiModelSelectionService.accountFor(ORG, "agent")).toBe("org");
    expect(await AiModelSelectionService.accountFor(ORG, "chart_codegen")).toBe(
      "platform"
    );
    expect(await AiModelSelectionService.accountFor(undefined, "agent")).toBe(
      "platform"
    );
    mockFindRows.mockRejectedValue(new Error("connection refused"));
    expect(await AiModelSelectionService.accountFor(ORG, "agent")).toBe(
      "platform"
    );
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
        credentialId: null,
        accountName: null,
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
      // #1181: the install's policy allows Anthropic accounts in this test.
      orgChoices: expect.arrayContaining([
        expect.objectContaining({ modelId: OPUS }),
      ]),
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

  it("names an org row's account and fills orgChoices from the policy (#1181)", async () => {
    mockFindRows.mockResolvedValue([orgRow("agent", OPUS)]);
    mockListCredentials.mockResolvedValue([CRED_ROW]);
    const { roles } = await AiModelSelectionService.describe(ORG);
    const agent = roles[0];
    expect(agent.selected).toMatchObject({
      modelId: OPUS,
      account: "org",
      credentialId: "cred-1",
      accountName: "Acme prod",
    });
    expect(agent.effective).toMatchObject({
      modelId: OPUS,
      account: "org",
      credentialId: "cred-1",
      accountName: "Acme prod",
    });
    expect(agent.fallback).toBeNull();
    expect(agent.orgChoices.map((c) => c.modelId)).toContain(OPUS);
    expect(roles[1].selected).toBeNull();
  });

  it("reports a rejected credential as credential_unavailable, saying why (#1181)", async () => {
    mockFindRows.mockResolvedValue([orgRow("agent", OPUS)]);
    mockListCredentials.mockResolvedValue([
      { ...CRED_ROW, status: "rejected" },
    ]);
    const { roles } = await AiModelSelectionService.describe(ORG);
    expect(roles[0].fallback).toEqual({
      reason: "credential_unavailable",
      accountProblem: "rejected",
    });
  });

  it("reports a key it can't decrypt as unreadable, not as a provider refusal (#1181)", async () => {
    mockFindRows.mockResolvedValue([orgRow("agent", OPUS)]);
    mockListCredentials.mockResolvedValue([
      { ...CRED_ROW, status: "rejected", rejectedReason: "undecryptable" },
    ]);
    const { roles } = await AiModelSelectionService.describe(ORG);
    expect(roles[0].fallback).toEqual({
      reason: "credential_unavailable",
      accountProblem: "unreadable",
    });
  });

  it("reports the plan as the reason, and no orgChoices, without the plan (#1181)", async () => {
    mockFindRows.mockResolvedValue([orgRow("agent", OPUS)]);
    mockListCredentials.mockResolvedValue([
      { ...CRED_ROW, status: "rejected" },
    ]);
    mockByoEntitled.mockResolvedValue(false);
    const { roles } = await AiModelSelectionService.describe(ORG);
    expect(roles[0].fallback).toEqual({
      reason: "credential_unavailable",
      accountProblem: "not_entitled",
    });
    expect(roles.every((r) => r.orgChoices.length === 0)).toBe(true);
  });
});

describe("ownProviders: who may use their own account (#1181, #1183)", () => {
  it("is the install's providers when the plan includes it", () => {
    expect(AiModelSelectionService.ownProviders(true)).toEqual(["anthropic"]);
  });

  it("is empty when the plan doesn't include it", () => {
    expect(AiModelSelectionService.ownProviders(false)).toEqual([]);
  });

  it("is empty when the install's policy is off, whatever the plan", () => {
    setAiConfigForTesting(
      resolveAiConfig({
        AI_BYO_POLICY: JSON.stringify({
          enabled: false,
          connectionTypes: ["anthropic"],
        }),
      }).config
    );
    expect(AiModelSelectionService.ownProviders(true)).toEqual([]);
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
      credentialId: null,
      accountName: null,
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
  it("refuses an org choice the org can't make, and writes nothing (#1181)", async () => {
    const pick = (over: object = {}) =>
      AiModelSelectionService.update(
        ORG,
        {
          agent: {
            modelId: OPUS,
            account: "org",
            credentialId: "cred-1",
            ...over,
          },
        },
        ACTOR
      );
    mockFindCredential.mockResolvedValue(null);
    expect((await refusal(pick())).code).toBe(ApiCode.AI_CREDENTIAL_NOT_FOUND);
    mockFindCredential.mockResolvedValue(CRED_ROW);
    mockByoEntitled.mockResolvedValue(false);
    expect((await refusal(pick())).code).toBe(
      ApiCode.AI_CREDENTIAL_NOT_ENTITLED
    );
    mockByoEntitled.mockResolvedValue(true);
    mockFindCredential.mockResolvedValue({ ...CRED_ROW, provider: "bedrock" });
    expect((await refusal(pick())).code).toBe(
      ApiCode.AI_CREDENTIAL_PROVIDER_NOT_ALLOWED
    );
    mockFindCredential.mockResolvedValue(CRED_ROW);
    expect((await refusal(pick({ modelId: "nope" }))).code).toBe(
      ApiCode.AI_MODEL_NOT_AVAILABLE
    );
    mockFindCredential.mockResolvedValue({
      ...CRED_ROW,
      status: "rejected",
      rejectedReason: "invalid_key",
    });
    const rejected = await refusal(pick());
    expect(rejected.status).toBe(409);
    expect(rejected.code).toBe(ApiCode.AI_CREDENTIAL_TEST_FAILED);
    expect(mockUpsert).not.toHaveBeenCalled();
  });

  it("checks each moved org role's model on the key before writing; a failure writes nothing (#1181)", async () => {
    mockFindCredential.mockResolvedValue(CRED_ROW);
    mockFindForCall.mockResolvedValue({
      row: CRED_ROW,
      secrets: { apiKey: "sk-ant-org" },
    });
    const { AiCredentialTestError } =
      await import("../../services/ai-credential-test.service.js");
    mockTestRole.mockRejectedValueOnce(
      new AiCredentialTestError("below_capability_floor" as never)
    );
    const err = await refusal(
      AiModelSelectionService.update(
        ORG,
        {
          agent: { modelId: OPUS, account: "org", credentialId: "cred-1" },
          chart_codegen: { modelId: OPUS, account: "platform" },
        },
        ACTOR
      )
    );
    expect(err.status).toBe(422);
    expect(err.details).toMatchObject({
      cause: "below_capability_floor",
      role: "agent",
    });
    expect(mockTestRole).toHaveBeenCalledTimes(1);
    expect(mockUpsert).not.toHaveBeenCalled();

    mockTestRole.mockResolvedValue(undefined);
    await AiModelSelectionService.update(
      ORG,
      { agent: { modelId: OPUS, account: "org", credentialId: "cred-1" } },
      ACTOR
    );
    expect(mockUpsert).toHaveBeenCalledWith(
      ORG,
      "agent",
      { modelId: OPUS, account: "org", credentialId: "cred-1" },
      ACTOR,
      TX
    );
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
