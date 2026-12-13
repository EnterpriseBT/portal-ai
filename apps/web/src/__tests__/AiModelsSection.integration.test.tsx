/**
 * The AI models section's container (#1180): its read, its capability
 * check, and its save through the settings PATCH. The SDK is mocked; the
 * section's UI behaviour is covered by AiModelsSection.test.tsx.
 */
import { jest } from "@jest/globals";

import type {
  OrganizationAiModelRole,
  OrganizationAiModelsGetResponsePayload,
} from "@portalai/core/contracts";

const mockGet = jest.fn();
const mockRefetch = jest.fn();
const mockMutateAsync = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockReset = jest.fn();
const mockCurrent = jest.fn();
// #1181: the provider accounts' calls.
const mockList = jest.fn();
const mockCreate = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockReplace = jest.fn<(...args: unknown[]) => Promise<unknown>>();
const mockRemove = jest.fn<(...args: unknown[]) => Promise<unknown>>();
let removeState: { isPending: boolean; error: unknown } = {
  isPending: false,
  error: null,
};
let updateState: { isPending: boolean; error: unknown } = {
  isPending: false,
  error: null,
};

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    aiModels: {
      get: mockGet,
      update: () => ({
        mutateAsync: mockMutateAsync,
        reset: mockReset,
        ...updateState,
      }),
    },
    organizations: { current: mockCurrent },
    aiCredentials: {
      list: mockList,
      create: () => ({
        mutateAsync: mockCreate,
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
      replace: () => ({
        mutateAsync: mockReplace,
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
      remove: () => ({
        mutateAsync: mockRemove,
        reset: jest.fn(),
        ...removeState,
      }),
    },
  },
}));

const { render, screen, fireEvent, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { AiModelsSection, AI_MODELS_READ_ONLY_REASON } =
  await import("../components/AiModelsSection.component");
const { ApiError } = await import("../utils/api.util");
const { queryKeys } = await import("../api/keys");

// ── Fixtures ──────────────────────────────────────────────────────────

const choice = (modelId: string, displayName: string) => ({
  modelId,
  displayName,
  retiresOn: null,
  provider: "anthropic" as const,
});
const SONNET = choice("claude-sonnet-4-6", "Claude Sonnet 4.6");
const OPUS = choice("claude-opus-4-8", "Claude Opus 4.8");

const agent: OrganizationAiModelRole = {
  role: "agent",
  name: "Portal agent",
  description: "Answers questions and runs tools in portal sessions.",
  sends: "Your messages in the portal.",
  default: SONNET,
  selected: null,
  effective: {
    ...SONNET,
    account: "platform",
    credentialId: null,
    accountName: null,
  },
  fallback: null,
  choices: [SONNET, OPUS],
  excluded: [],
  orgChoices: [],
};
const PAYLOAD: OrganizationAiModelsGetResponsePayload = { roles: [agent] };

const withCaps = (caps: Record<string, boolean>) =>
  mockCurrent.mockReturnValue({
    data: { capabilities: caps, roles: [], groups: [] },
  });

const pick = (picker: string, option: string) => {
  fireEvent.mouseDown(screen.getByRole("combobox", { name: picker }));
  fireEvent.click(screen.getByRole("option", { name: option }));
};

const openConfirmAndSave = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Save" }));
  const dialog = await screen.findByRole("dialog");
  await user.click(
    (await screen.findAllByRole("button", { name: "Save" })).at(-1)!
  );
  return dialog;
};

describe("AiModelsSection (#1180)", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    jest.clearAllMocks();
    updateState = { isPending: false, error: null };
    mockGet.mockReturnValue({
      data: PAYLOAD,
      isLoading: false,
      error: null,
      refetch: mockRefetch,
    });
    mockMutateAsync.mockResolvedValue(PAYLOAD);
    withCaps({ "ai_model.write": true });
  });

  it("loads the settings and shows each feature with what it sends", async () => {
    const { container } = render(<AiModelsSection />);
    expect(
      screen.getByRole("combobox", { name: "Portal agent model" })
    ).toBeInTheDocument();
    expect(container).toHaveTextContent("Sends: Your messages in the portal.");
    expect(screen.queryByText(AI_MODELS_READ_ONLY_REASON)).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("is read-only, saying why, without permission to change AI models", () => {
    withCaps({ "ai_model.write": false });
    render(<AiModelsSection />);
    expect(screen.getByText(AI_MODELS_READ_ONLY_REASON)).toBeInTheDocument();
    fireEvent.mouseDown(
      screen.getByRole("combobox", { name: "Portal agent model" })
    );
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("waits for the caller's capabilities before showing any picker", () => {
    mockCurrent.mockReturnValue({ data: undefined });
    render(<AiModelsSection />);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Loading AI model settings")).toBeInTheDocument();
  });

  it("saves only the changed features, with a toast and a refresh of the settings, accounts and activity", async () => {
    render(<AiModelsSection />);
    pick("Portal agent model", "Claude Opus 4.8");
    await openConfirmAndSave(user);

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1));
    const [body, options] = mockMutateAsync.mock.calls[0] as [
      unknown,
      { toast: { success: string }; invalidate: unknown[] },
    ];
    expect(body).toEqual({
      selections: { agent: { modelId: OPUS.modelId, account: "platform" } },
    });
    expect(options.toast.success).toBe("AI models saved");
    expect(options.invalidate).toEqual([
      queryKeys.aiModels.root,
      // The accounts' "Used by" lists, which Remove reads (#1181).
      queryKeys.aiCredentials.root,
      queryKeys.auditLog.root,
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the confirmation open with the error when the save fails", async () => {
    updateState = {
      isPending: false,
      error: new ApiError(
        "That model isn't on your plan.",
        "AI_MODEL_NOT_ENTITLED",
        403
      ),
    };
    mockMutateAsync.mockRejectedValue(updateState.error);
    render(<AiModelsSection />);
    pick("Portal agent model", "Claude Opus 4.8");
    const dialog = await openConfirmAndSave(user);

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(dialog).toBeInTheDocument();
    expect(dialog).toHaveTextContent("That model isn't on your plan.");
  });

  it("re-reads the settings when a save is refused, so the pickers show what the plan offers now", async () => {
    const refusal = new ApiError(
      "Your plan doesn't include Claude Opus 4.8 for Portal agent.",
      "AI_MODEL_NOT_IN_PLAN",
      400
    );
    updateState = { isPending: false, error: refusal };
    mockMutateAsync.mockRejectedValue(refusal);
    render(<AiModelsSection />);
    pick("Portal agent model", "Claude Opus 4.8");
    await openConfirmAndSave(user);

    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(1));
  });

  it("doesn't re-read the settings on a successful save beyond its refresh", async () => {
    render(<AiModelsSection />);
    pick("Portal agent model", "Claude Opus 4.8");
    await openConfirmAndSave(user);

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalled());
    expect(mockRefetch).not.toHaveBeenCalled();
  });

  it("resets the save each time the confirmation opens", async () => {
    render(<AiModelsSection />);
    pick("Portal agent model", "Claude Opus 4.8");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("dialog");
    expect(mockReset).toHaveBeenCalledTimes(1);
  });
});

// ── #1181: Provider accounts ─────────────────────────────────────────

const CREDENTIAL = {
  id: "cred-1",
  name: "Acme Anthropic key",
  provider: "anthropic" as const,
  region: null,
  resourceName: null,
  location: null,
  project: null,
  keyHint: "…4f2a",
  status: "active" as const,
  rejectedReason: null,
  rejectedAt: null,
  usedBy: [],
  created: 1,
  updated: null,
};
const ORG_AGENT: OrganizationAiModelRole = {
  ...agent,
  orgChoices: [SONNET, OPUS],
};

describe("AiModelsSection: provider accounts (#1181)", () => {
  const user = userEvent.setup();

  const listing = (over: Record<string, unknown> = {}) =>
    mockList.mockReturnValue({
      data: {
        credentials: [CREDENTIAL],
        providers: ["anthropic", "openai"],
        entitled: true,
        ...over,
      },
      error: null,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    updateState = { isPending: false, error: null };
    removeState = { isPending: false, error: null };
    mockGet.mockReturnValue({
      data: { roles: [ORG_AGENT] },
      isLoading: false,
      error: null,
      refetch: mockRefetch,
    });
    mockMutateAsync.mockResolvedValue(PAYLOAD);
    withCaps({ "ai_model.write": true, "ai_credential.manage": true });
    listing();
  });

  it("is hidden, and the list isn't read, without permission to manage provider accounts", () => {
    withCaps({ "ai_model.write": true });
    render(<AiModelsSection />);
    expect(screen.queryByText("Provider accounts")).toBeNull();
    expect(mockList).toHaveBeenCalledWith({ enabled: false });
    expect(
      screen.queryByRole("combobox", { name: "Portal agent account" })
    ).toBeNull();
  });

  it("offers the upgrade when the plan doesn't include provider accounts", async () => {
    listing({ credentials: [], entitled: false });
    const { container } = render(<AiModelsSection />);
    expect(
      screen.getByText("Your plan doesn't include your own provider accounts.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add provider account" })
    ).toBeNull();
    await expectNoAxeViolations(container);
  });

  it('saves a key, then moves the features picked in "Use this key for" onto it', async () => {
    listing({ credentials: [] });
    mockCreate.mockResolvedValue({ credential: CREDENTIAL });
    render(<AiModelsSection />);
    await user.click(
      screen.getByRole("button", { name: "Add provider account" })
    );
    fireEvent.mouseDown(
      await screen.findByRole("combobox", { name: /Provider/ })
    );
    fireEvent.click(screen.getByRole("option", { name: "Anthropic" }));
    await user.type(screen.getByLabelText(/^Name/), "Acme Anthropic key");
    await user.type(screen.getByLabelText(/^API key/), "sk-ant-1{Enter}");

    await waitFor(() => expect(mockCreate).toHaveBeenCalledTimes(1));
    const [body, options] = mockCreate.mock.calls[0] as [
      unknown,
      { invalidate: unknown[] },
    ];
    expect(body).toEqual({
      provider: "anthropic",
      name: "Acme Anthropic key",
      apiKey: "sk-ant-1",
    });
    expect(options.invalidate).toEqual([
      queryKeys.aiCredentials.root,
      queryKeys.aiModels.root,
      queryKeys.auditLog.root,
    ]);
    // Nothing moved yet: the next step asks which features use the key.
    expect(mockMutateAsync).not.toHaveBeenCalled();
    const step = await screen.findByRole("dialog", {
      name: "Use Acme Anthropic key for",
    });
    expect(
      screen.getByRole("checkbox", { name: "Portal agent" })
    ).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Use for these" }));

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockMutateAsync.mock.calls[0][0]).toEqual({
      selections: {
        agent: {
          modelId: SONNET.modelId,
          account: "org",
          credentialId: "cred-1",
        },
      },
    });
    await waitFor(() => expect(step).not.toBeInTheDocument());
  });

  it("moves a feature to the org's account from its account selector", async () => {
    render(<AiModelsSection />);
    pick("Portal agent account", "Acme Anthropic key");
    // On the account, the picker offers that account's models only.
    fireEvent.mouseDown(
      screen.getByRole("combobox", { name: "Portal agent model" })
    );
    expect(screen.queryByRole("option", { name: /\(default\)/ })).toBeNull();
    fireEvent.click(screen.getByRole("option", { name: "Claude Opus 4.8" }));
    const dialog = await openConfirmAndSave(user);
    expect(dialog).toHaveTextContent("on Acme Anthropic key");

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(1));
    expect(mockMutateAsync.mock.calls[0][0]).toEqual({
      selections: {
        agent: {
          modelId: OPUS.modelId,
          account: "org",
          credentialId: "cred-1",
        },
      },
    });
  });

  it("removing an account in use shows the refusal naming its features", async () => {
    listing({ credentials: [{ ...CREDENTIAL, usedBy: ["agent"] }] });
    const refusal = new ApiError(
      "Portal agent runs on this provider account. Move it to another account first.",
      "AI_CREDENTIAL_IN_USE",
      409
    );
    removeState = { isPending: false, error: refusal };
    mockRemove.mockRejectedValue(refusal);
    render(<AiModelsSection />);
    await user.click(
      screen.getByRole("button", { name: "Remove Acme Anthropic key" })
    );
    const dialog = await screen.findByRole("dialog", {
      name: "Remove Acme Anthropic key",
    });
    expect(dialog).toHaveTextContent("Portal agent runs on this account.");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(mockRemove).toHaveBeenCalledWith(
        { id: "cred-1" },
        expect.anything()
      )
    );
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Move it to another account first."
    );
  });

  it("says AI is paused, with the cause's copy, for a rejected key", () => {
    listing({
      credentials: [
        {
          ...CREDENTIAL,
          status: "rejected",
          rejectedReason: "out_of_credit",
          usedBy: ["agent"],
        },
      ],
    });
    mockGet.mockReturnValue({
      data: {
        roles: [
          {
            ...ORG_AGENT,
            selected: {
              modelId: SONNET.modelId,
              account: "org",
              credentialId: "cred-1",
              accountName: "Acme Anthropic key",
              displayName: SONNET.displayName,
            },
            effective: {
              ...SONNET,
              account: "org",
              credentialId: "cred-1",
              accountName: "Acme Anthropic key",
            },
            fallback: { reason: "credential_unavailable" },
          },
        ],
      },
      isLoading: false,
      error: null,
      refetch: mockRefetch,
    });
    const { container } = render(<AiModelsSection />);
    expect(container).toHaveTextContent(
      "This key can't be used. The provider account is out of credit or over its quota. AI is paused for Portal agent until you replace it."
    );
    expect(container).toHaveTextContent(
      "AI is paused for Portal agent: Acme Anthropic key can't be used."
    );
    // Paused isn't a fallback: no "Using the default model" notice.
    expect(container).not.toHaveTextContent("Using the default model");
  });
});
