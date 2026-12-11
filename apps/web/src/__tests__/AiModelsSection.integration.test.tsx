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

  it("saves only the changed features, with a toast and a refresh of the settings and activity", async () => {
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
