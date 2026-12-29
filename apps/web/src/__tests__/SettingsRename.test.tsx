import { jest } from "@jest/globals";

// ── Mocks ────────────────────────────────────────────────────────────

const mockProfile = jest.fn();
const mockCurrent = jest.fn();
const mockUsage = jest.fn();
const mockUpdate = jest.fn();
const mockMutate = jest.fn(
  (_vars: unknown, opts?: { onSuccess?: () => void }) => {
    opts?.onSuccess?.();
  }
);
const mockReset = jest.fn();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    // AI models section (#1180) — inert stub; behavior is covered by
    // AiModelsSection.integration.test.tsx.
    aiModels: {
      get: () => ({ data: { roles: [] }, isLoading: false, error: null }),
      update: () => ({
        mutateAsync: jest.fn(),
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
    },
    // Provider accounts (#1181) — inert stub; behavior is covered by
    // AiModelsSection.integration.test.tsx.
    aiCredentials: {
      list: () => ({ data: undefined, isLoading: false, error: null }),
      create: () => ({
        mutateAsync: jest.fn(),
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
      replace: () => ({
        mutateAsync: jest.fn(),
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
      remove: () => ({
        mutateAsync: jest.fn(),
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
    },
    // Checkout-return sync (#939) — inert stub; behavior is covered by
    // SettingsBilling.test.tsx.
    billing: {
      sync: () => ({ mutateAsync: jest.fn(), isPending: false, error: null }),
    },
    auth: { profile: mockProfile, logout: () => ({ logout: jest.fn() }) },
    organizations: {
      current: mockCurrent,
      usage: mockUsage,
      usageLedger: () => ({
        data: { entries: [], total: 0 },
        isLoading: false,
        isError: false,
        error: null,
      }),
      update: mockUpdate,
      delete: () => ({
        mutate: jest.fn(),
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
    },
  },
}));

const { render, screen, waitFor } = await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { queryKeys } = await import("../api/keys");
const { ApiError } = await import("../utils/api.util");
const { SettingsView } = await import("../views/Settings.view");

// ── Fixtures (DataResult's QueryResultLike shape) ────────────────────

const loaded = <T,>(data: T) => ({
  data,
  error: null,
  isLoading: false,
  isError: false,
  isSuccess: true,
});

const profileData = {
  profile: {
    name: "Jane Doe",
    email: "jane@example.com",
    picture: "",
    nickname: null,
  },
  lastLogin: 1_700_000_000_000,
};

const ownerCaps = {
  "billing.manage": true,
  "org.delete": true,
  "org.write": true,
  "org.audit.read": true,
  "member.role.assign": true,
  "member.invite": true,
  "member.remove": true,
};
const memberCaps = {
  "billing.manage": false,
  "org.delete": false,
  "org.write": false,
  "org.audit.read": false,
  "member.role.assign": false,
  "member.invite": false,
  "member.remove": false,
};

const orgData = {
  roles: ["owner"],
  capabilities: ownerCaps,
  organization: {
    id: "org-1",
    name: "Acme Corp",
    timezone: "UTC",
    created: 1_700_000_000_000,
    updated: null,
  },
};

const usageData = {
  tier: {
    tier: "standard",
    period: { kind: "monthly", anchorDay: 1 },
    allocations: {
      free: { unitsPerPeriod: null, ratePerMin: null },
      metered: { unitsPerPeriod: 1000, ratePerMin: 20 },
      expensive: { unitsPerPeriod: 100, ratePerMin: 5 },
    },
    perToolCaps: null,
    agentTurns: { perMin: null, perDay: null },
    overage: "hard-deny",
  },
  usage: {
    periodId: "2026-07",
    byClass: {
      free: { used: 0, available: null },
      metered: { used: 30, available: 970 },
      expensive: { used: 0, available: 100 },
    },
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  mockProfile.mockReturnValue(loaded(profileData));
  mockCurrent.mockReturnValue(loaded(orgData));
  mockUsage.mockReturnValue(loaded(usageData));
  mockUpdate.mockReturnValue({
    mutate: mockMutate,
    reset: mockReset,
    isPending: false,
    error: null,
  });
});

const openOrganizationTab = async () => {
  render(<SettingsView />);
  await userEvent.click(screen.getByRole("tab", { name: "Organization" }));
};

const renameField = () =>
  screen.getByRole("textbox", { name: /organization name/i });

describe("SettingsView — Rename organization (#907)", () => {
  it("shows Rename to a caller with org.write", async () => {
    await openOrganizationTab();
    expect(screen.getByRole("button", { name: "Rename" })).toBeInTheDocument();
    // The mutation hook is created against the loaded org's id.
    expect(mockUpdate).toHaveBeenCalledWith("org-1");
  });

  it("hides Rename from a caller without org.write", async () => {
    mockCurrent.mockReturnValue(
      loaded({ ...orgData, roles: ["member"], capabilities: memberCaps })
    );
    await openOrganizationTab();
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
  });

  it("submits the new name, invalidates organizations.root and closes", async () => {
    await openOrganizationTab();
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(mockReset).toHaveBeenCalled();

    await userEvent.clear(renameField());
    await userEvent.type(renameField(), "Acme Industries{Enter}");

    await waitFor(() =>
      // #985: the refresh is the call's `invalidate` option, which runs
      // from the request even if the page unmounts.
      expect(mockMutate).toHaveBeenCalledWith(
        { name: "Acme Industries" },
        expect.objectContaining({
          invalidate: [queryKeys.organizations.root, queryKeys.auditLog.root],
          onSuccess: expect.any(Function),
        })
      )
    );
    await waitFor(() =>
      expect(screen.queryByText("Rename organization")).toBeNull()
    );
  });

  it("shows a refusal in the dialog's FormAlert and keeps the input", async () => {
    mockUpdate.mockReturnValue({
      mutate: jest.fn(),
      reset: mockReset,
      isPending: false,
      error: new ApiError(
        "You don't have permission to edit the organization.",
        "PERMISSION_DENIED",
        403
      ),
    });
    await openOrganizationTab();
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "permission to edit the organization"
    );
    expect(renameField()).toHaveValue("Acme Corp");
  });
});

describe("SettingsView — Organization time zone (#1407)", () => {
  const zoneField = () => screen.getByRole("combobox", { name: /time zone/i });

  it("shows the saved zone with its offset", async () => {
    await openOrganizationTab();
    expect(screen.getByText("UTC (GMT+00:00)")).toBeInTheDocument();
  });

  it("names an unrecognised saved zone as the UTC fallback", async () => {
    mockCurrent.mockReturnValue(
      loaded({
        ...orgData,
        organization: { ...orgData.organization, timezone: "Mars/Olympus" },
      })
    );
    await openOrganizationTab();
    expect(
      screen.getByText("UTC (fallback: the saved zone isn't recognised)")
    ).toBeInTheDocument();
  });

  it("shows Change to a caller with org.write", async () => {
    await openOrganizationTab();
    expect(
      screen.getByRole("button", { name: "Change time zone" })
    ).toBeInTheDocument();
  });

  it("hides Change from a caller without org.write", async () => {
    mockCurrent.mockReturnValue(
      loaded({ ...orgData, roles: ["member"], capabilities: memberCaps })
    );
    await openOrganizationTab();
    expect(screen.getByText("UTC (GMT+00:00)")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Change time zone" })
    ).toBeNull();
  });

  it("submits the picked zone with a toast, refreshes the org and closes", async () => {
    await openOrganizationTab();
    await userEvent.click(
      screen.getByRole("button", { name: "Change time zone" })
    );
    await waitFor(() => expect(zoneField()).toHaveFocus());
    await userEvent.clear(zoneField());
    await userEvent.type(zoneField(), "America/New_York");
    await userEvent.click(
      await screen.findByRole("option", { name: /^America\/New_York \(/ })
    );
    await userEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(mockMutate).toHaveBeenCalledWith(
        { timezone: "America/New_York" },
        expect.objectContaining({
          toast: { success: "Time zone changed to America/New_York." },
          invalidate: [queryKeys.organizations.root, queryKeys.auditLog.root],
          onSuccess: expect.any(Function),
        })
      )
    );
    await waitFor(() =>
      expect(
        screen.queryByText("Change time zone", { selector: "h2" })
      ).toBeNull()
    );
  });
});

describe("SettingsView — Organization dialog keys (#1457)", () => {
  const duplicateKeyWarnings = (
    spy: jest.SpiedFunction<typeof console.error>
  ) =>
    spy.mock.calls.filter((args) =>
      args.some(
        (a) =>
          typeof a === "string" && a.includes("two children with the same key")
      )
    );

  it("renders the tab and opens each dialog without a duplicate-key warning", async () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      await openOrganizationTab();
      expect(duplicateKeyWarnings(spy)).toEqual([]);

      // Each opening bumps its own counter; one of each brings them level.
      await userEvent.click(screen.getByRole("button", { name: "Rename" }));
      await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
      await userEvent.click(
        await screen.findByRole("button", { name: "Change time zone" })
      );
      expect(duplicateKeyWarnings(spy)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it("still starts Rename from the saved name on each opening", async () => {
    await openOrganizationTab();
    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    await userEvent.clear(renameField());
    await userEvent.type(renameField(), "Draft");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("textbox", { name: /organization name/i })
      ).toBeNull()
    );

    await userEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(renameField()).toHaveValue("Acme Corp");
  });
});
