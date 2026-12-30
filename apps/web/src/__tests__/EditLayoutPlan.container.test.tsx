import React from "react";
import { jest, beforeEach, afterEach } from "@jest/globals";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";

import type { LayoutPlan } from "@portalai/core/contracts";

// #1009: Edit layout used to throw while hydrating a plan whose region's
// sheet was deleted or renamed at the source. It now opens, lists the region
// with Move to sheet / Delete, and keeps the rest editable.

const region = (id: string, sheet: string): LayoutPlan["regions"][number] => ({
  id,
  sheet,
  bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 2 },
  targetEntityDefinitionId: "contacts",
  headerAxes: ["row"],
  segmentsByAxis: { row: [{ kind: "field", positionCount: 2 }] },
  headerStrategyByAxis: {
    row: {
      kind: "row",
      locator: { kind: "row", sheet, row: 1 },
      confidence: 0.9,
    },
  },
  identityStrategy: { kind: "rowPosition", confidence: 0.3 },
  columnBindings: [],
  skipRules: [],
  drift: {
    headerShiftRows: 0,
    addedColumns: "halt",
    removedColumns: { max: 0, action: "halt" },
  },
  confidence: { region: 0.9, aggregate: 0.9 },
  warnings: [],
});

const editContext = {
  planId: "plan_1",
  plan: {
    planVersion: "1.0.0",
    workbookFingerprint: {
      sheetNames: ["Sheet1", "Q3"],
      dimensions: { Sheet1: { rows: 2, cols: 2 }, Q3: { rows: 2, cols: 2 } },
      anchorCells: [],
    },
    regions: [region("kept", "Sheet1"), region("orphan", "Q3")],
    confidence: { overall: 0.9, perRegion: { kept: 0.9, orphan: 0.9 } },
  } as LayoutPlan,
  connectorDefinitionSlug: "google-sheets",
  workbookPreview: {
    sheets: [
      {
        id: "sheet_0_sheet1",
        name: "Sheet1",
        dimensions: { rows: 2, cols: 2 },
        cells: [
          ["name", "age"],
          ["alice", 30],
        ],
      },
    ],
  },
  entityCatalog: [{ id: "contacts", label: "Contacts" }],
  editable: true,
};

// #1480: an entity renamed since import, on a tab whose name gives its key.
const renamedEntityContext = {
  ...editContext,
  planId: "plan_renamed",
  plan: {
    ...editContext.plan,
    workbookFingerprint: {
      sheetNames: ["Contacts"],
      dimensions: { Contacts: { rows: 2, cols: 2 } },
      anchorCells: [],
    },
    regions: [region("kept", "Contacts")],
    confidence: { overall: 0.9, perRegion: { kept: 0.9 } },
  } as LayoutPlan,
  workbookPreview: {
    sheets: [{ ...editContext.workbookPreview.sheets[0]!, name: "Contacts" }],
  },
  entityCatalog: [{ id: "contacts", label: "Renamed contacts" }],
};
let currentEditContext: typeof editContext = editContext;
// #1480: the edit-context query's state beyond its data, overridable to fail.
const editContextRefetch = jest.fn();
let editContextQueryState: Record<string, unknown> = {};

const keysInUseMock = jest.fn(async () => ({
  inUse: [
    {
      key: "contacts",
      connectorInstanceId: "ci_1",
      connectorName: "Sheets connector",
    },
  ],
}));

const query = <T,>(data: T) => ({
  data,
  isLoading: false,
  error: null,
  refetch: jest.fn(),
});

// #1480: the connector instance query, overridable to fail.
const instanceRefetch = jest.fn();
const instanceQueryOk = () =>
  query({
    connectorInstance: {
      id: "ci_1",
      name: "Sheets connector",
      capabilities: { read: true, write: true, delete: true },
    },
  });
let instanceQuery: () => unknown = instanceQueryOk;

const mutation = {
  mutateAsync: jest.fn(),
  mutate: jest.fn(),
  isPending: false,
  error: null,
  reset: jest.fn(),
};

// #1480: the recommit's calls, apart from the other mutations.
const interpretMutation = { ...mutation, mutateAsync: jest.fn() };
const patchMutation = { ...mutation, mutateAsync: jest.fn() };
const commitMutation = { ...mutation, mutateAsync: jest.fn() };

jest.unstable_mockModule("@tanstack/react-router", () => ({
  useNavigate: () => jest.fn(),
  // #1180: the interpret result's model label links to Settings.
  Link: React.forwardRef<
    HTMLAnchorElement,
    { to: string; hash?: string; children?: React.ReactNode }
  >(({ to, hash, children, ...rest }, ref) => (
    <a ref={ref} href={hash ? `${to}#${hash}` : to} {...rest}>
      {children}
    </a>
  )),
}));
jest.unstable_mockModule("../utils/use-running-job-subscriptions.util", () => ({
  useRunningJobSubscriptions: () => undefined,
}));
jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    connectorInstanceLayoutPlans: {
      getEditContext: () => ({
        ...query(currentEditContext),
        ...editContextQueryState,
      }),
      commit: () => commitMutation,
      patch: () => patchMutation,
    },
    connectorInstances: {
      get: () => instanceQuery(),
      runningJobs: () => query({ runningJobs: [] }),
    },
    layoutPlans: { interpret: () => interpretMutation },
    // The review step's binding editor (#795).
    columnDefinitions: {
      listAll: () => query({ columnDefinitions: [] }),
      search: () => ({ onSearch: async () => [], labelMap: {} }),
    },
    connectorEntities: {
      search: () => ({ onSearch: async () => [], labelMap: {}, metaMap: {} }),
      keysInUse: () => ({ mutateAsync: keysInUseMock }),
    },
    googleSheets: { sheetSlice: () => mutation },
    microsoftExcel: { sheetSlice: () => mutation },
    fileUploads: { sheetSlice: () => mutation },
  },
  queryKeys: {
    connectorInstances: { root: ["connectorInstances"] },
    connectorEntities: { root: ["connectorEntities"] },
    entityRecords: { root: ["entityRecords"] },
    fieldMappings: { root: ["fieldMappings"] },
    jobs: { root: ["jobs"] },
  },
}));

const { render, screen, fireEvent, within, waitFor } =
  await import("@testing-library/react");
const { ThemeProvider } = await import("@portalai/core/ui");
const { EditLayoutPlanView } = await import("../views/EditLayoutPlan.view");

const renderPage = () =>
  render(
    <ThemeProvider defaultTheme="brand">
      <QueryClientProvider client={new QueryClient()}>
        <EditLayoutPlanView connectorInstanceId="ci_1" />
      </QueryClientProvider>
    </ThemeProvider>
  );

describe("EditLayoutPlanView (container) — a region whose sheet is missing", () => {
  it("opens, and lists the region whose sheet is gone", async () => {
    renderPage();
    const notice = await screen.findByRole("region", {
      name: "Regions whose sheet is missing",
    });
    expect(notice).toHaveTextContent(
      'A1:B2 (Contacts) was on sheet "Q3", which is no longer in the workbook.'
    );
  });

  it("deleting it clears the list", async () => {
    renderPage();
    const notice = await screen.findByRole("region", {
      name: "Regions whose sheet is missing",
    });
    fireEvent.click(
      within(notice).getByRole("button", { name: "Delete region A1:B2" })
    );
    expect(
      screen.queryByRole("region", { name: "Regions whose sheet is missing" })
    ).toBeNull();
  });

  it("moving it onto a sheet adds it to the editor and clears the list", async () => {
    renderPage();
    const notice = await screen.findByRole("region", {
      name: "Regions whose sheet is missing",
    });
    fireEvent.mouseDown(
      within(notice).getByRole("combobox", { name: "Move A1:B2 to sheet" })
    );
    fireEvent.click(screen.getByRole("option", { name: "Sheet1" }));
    expect(
      screen.queryByRole("region", { name: "Regions whose sheet is missing" })
    ).toBeNull();
    // Both regions are now drafts on Sheet1, and the moved one is selected.
    fireEvent.mouseDown(
      screen.getByRole("combobox", { name: "Jump to region" })
    );
    const regions = within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .filter((o) => o.getAttribute("aria-disabled") !== "true");
    expect(regions.map((o) => o.getAttribute("data-value"))).toEqual([
      "kept",
      "orphan",
    ]);
    expect(regions[1]).toHaveAttribute("aria-selected", "true");
  });
});

describe("EditLayoutPlanView (container) — an entity renamed since import (#1480)", () => {
  beforeEach(() => {
    currentEditContext = renamedEntityContext;
  });
  afterEach(() => {
    currentEditContext = editContext;
  });

  it("keeps the entity's name in the picker when a tab's name gives its key", async () => {
    renderPage();
    const picker = await screen.findByRole("combobox", {
      name: /Target entity/,
    });
    expect(picker).toHaveTextContent("Renamed contacts");
    expect(picker).not.toHaveTextContent("new");
  });

  it("looks up the tab keys under the connector's name", async () => {
    renderPage();
    await screen.findByRole("combobox", { name: /Target entity/ });
    expect(keysInUseMock).toHaveBeenCalledWith(
      expect.objectContaining({
        keys: expect.arrayContaining(["contacts", "sheets_connector_contacts"]),
        includeNumbered: true,
      })
    );
  });
});

describe("EditLayoutPlanView (container) — the tab options wait for the key lookup (#1480)", () => {
  beforeEach(() => {
    currentEditContext = renamedEntityContext;
  });
  afterEach(() => {
    currentEditContext = editContext;
    instanceQuery = instanceQueryOk;
  });

  it("shows no entity options until the lookup resolves", async () => {
    let resolveLookup!: (v: Awaited<ReturnType<typeof keysInUseMock>>) => void;
    keysInUseMock.mockImplementationOnce(
      () => new Promise((r) => (resolveLookup = r))
    );
    renderPage();
    expect(await screen.findByText("Loading layout plan…")).toBeTruthy();
    expect(
      screen.queryByRole("combobox", { name: /Target entity/ })
    ).toBeNull();

    resolveLookup({ inUse: [] });
    expect(
      await screen.findByRole("combobox", { name: /Target entity/ })
    ).toBeTruthy();
  });

  it("a failed connector query shows an error with Retry, not options built without the lookup", async () => {
    keysInUseMock.mockClear();
    instanceRefetch.mockClear();
    instanceQuery = () => ({
      data: undefined,
      isLoading: false,
      error: { message: "Connector lookup failed", code: "INTERNAL_ERROR" },
      refetch: instanceRefetch,
    });
    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connector lookup failed"
    );
    expect(
      screen.queryByRole("combobox", { name: /Target entity/ })
    ).toBeNull();
    expect(keysInUseMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(instanceRefetch).toHaveBeenCalled();
  });
});

describe("EditLayoutPlanView (container) — a failed refresh keeps the editor (#1480)", () => {
  const failure = { message: "Refresh failed", code: "INTERNAL_ERROR" };
  beforeEach(() => {
    instanceRefetch.mockClear();
    editContextRefetch.mockClear();
  });
  afterEach(() => {
    instanceQuery = instanceQueryOk;
    editContextQueryState = {};
  });

  it("keeps the editor when the connector query's background refetch fails", async () => {
    instanceQuery = () => ({
      ...(instanceQueryOk() as object),
      error: failure,
      refetch: instanceRefetch,
    });
    renderPage();
    expect(
      await screen.findByRole("combobox", { name: /Target entity/ })
    ).toBeTruthy();
    expect(screen.queryByText("Refresh failed")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("keeps the editor when the edit context's background refetch fails", async () => {
    editContextQueryState = { error: failure, refetch: editContextRefetch };
    renderPage();
    expect(
      await screen.findByRole("combobox", { name: /Target entity/ })
    ).toBeTruthy();
    expect(screen.queryByText("Refresh failed")).toBeNull();
  });

  it("an edit context that failed with no data shows the error with Retry", async () => {
    editContextQueryState = {
      data: undefined,
      error: failure,
      refetch: editContextRefetch,
    };
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Refresh failed"
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(editContextRefetch).toHaveBeenCalledTimes(1);
  });

  it("Retry refetches only the query that failed to load", async () => {
    editContextQueryState = {
      error: { message: "Edit context refresh failed", code: "X" },
      refetch: editContextRefetch,
    };
    instanceQuery = () => ({
      data: undefined,
      isLoading: false,
      error: failure,
      refetch: instanceRefetch,
    });
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Refresh failed"
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(instanceRefetch).toHaveBeenCalledTimes(1);
    expect(editContextRefetch).not.toHaveBeenCalled();
  });
});

// #1480: Retry against a real QueryClient, so the states are React Query's
// own: a query with no data that refetches drops its error and goes pending.
describe("EditLayoutPlanView (container) — Retry through React Query (#1480)", () => {
  const instanceFetch = jest.fn<() => Promise<unknown>>();
  const lookupFailure = () =>
    Object.assign(new Error("Connector lookup failed"), {
      code: "INTERNAL_ERROR",
    });
  const useRealInstanceQuery = () =>
    useQuery({
      queryKey: ["connectorInstances", "get", "ci_1"],
      queryFn: instanceFetch,
      retry: false,
    });
  beforeEach(() => {
    instanceFetch.mockReset();
    instanceQuery = useRealInstanceQuery;
  });
  afterEach(() => {
    instanceQuery = instanceQueryOk;
  });

  it("shows the loading screen during a Retry, then the editor", async () => {
    let resolveRetry!: (v: unknown) => void;
    instanceFetch
      .mockRejectedValueOnce(lookupFailure())
      .mockImplementationOnce(() => new Promise((r) => (resolveRetry = r)));
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Connector lookup failed"
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Loading layout plan…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    resolveRetry(instanceQueryOk().data);
    expect(
      await screen.findByRole("combobox", { name: /Target entity/ })
    ).toBeTruthy();
    expect(instanceFetch).toHaveBeenCalledTimes(2);
  });

  it("moves focus to Retry when the Retry fails again", async () => {
    let rejectRetry!: (e: unknown) => void;
    instanceFetch
      .mockRejectedValueOnce(lookupFailure())
      .mockImplementationOnce(
        () => new Promise((_, reject) => (rejectRetry = reject))
      );
    renderPage();
    const firstRetry = await screen.findByRole("button", { name: "Retry" });
    expect(firstRetry).not.toHaveFocus();

    fireEvent.click(firstRetry);
    expect(await screen.findByText("Loading layout plan…")).toBeTruthy();
    rejectRetry(lookupFailure());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Retry" })).toHaveFocus()
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Connector lookup failed"
    );
    expect(instanceFetch).toHaveBeenCalledTimes(2);
  });
});

describe("EditLayoutPlanView (container) — the recommit's entity labels (#1480)", () => {
  afterEach(() => {
    currentEditContext = editContext;
  });

  async function interpretThenCommit() {
    interpretMutation.mutateAsync.mockImplementation(async () => ({
      plan: currentEditContext.plan,
      models: [],
    }));
    patchMutation.mutateAsync.mockImplementation(async () => ({}));
    commitMutation.mutateAsync.mockReset();
    commitMutation.mutateAsync.mockImplementation(async () => ({}));
    renderPage();
    await screen.findByRole("combobox", { name: /Target entity/ });
    fireEvent.click(screen.getByRole("button", { name: /interpret/i }));
    fireEvent.click(
      await screen.findByRole("button", { name: /commit plan/i })
    );
    await waitFor(() =>
      expect(commitMutation.mutateAsync).toHaveBeenCalledTimes(1)
    );
    return commitMutation.mutateAsync.mock.calls[0]![0];
  }

  it("names an entity the recommit creates with its tab's label", async () => {
    // No entity yet: the first commit failed before creating it.
    currentEditContext = { ...renamedEntityContext, entityCatalog: [] };
    keysInUseMock.mockImplementationOnce(async () => ({ inUse: [] }));

    expect(await interpretThenCommit()).toEqual({
      connectorInstanceId: "ci_1",
      entityLabels: { contacts: "Contacts" },
    });
  });

  it("sends no label for an entity the connector already has", async () => {
    currentEditContext = renamedEntityContext;

    expect(await interpretThenCommit()).toEqual({
      connectorInstanceId: "ci_1",
      entityLabels: {},
    });
  });
});
