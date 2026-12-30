import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import { act, renderHook, waitFor } from "@testing-library/react";

type KeysInUseBody = { keys: string[]; includeNumbered?: boolean };
type KeysInUsePayload = {
  inUse: { key: string; connectorInstanceId: string; connectorName: string }[];
};

const keysInUseMock =
  jest.fn<(body: KeysInUseBody) => Promise<KeysInUsePayload>>();

jest.unstable_mockModule("../../../../api/sdk", () => ({
  sdk: {
    connectorEntities: {
      keysInUse: () => ({ mutateAsync: keysInUseMock }),
    },
  },
}));

const { useEntityKeyAvailability } =
  await import("../use-entity-key-availability.util");

describe("useEntityKeyAvailability (#1480)", () => {
  beforeEach(() => {
    keysInUseMock.mockReset();
  });

  it("validateEntityKey names the connector whose entity holds the key", async () => {
    keysInUseMock.mockResolvedValue({
      inUse: [
        {
          key: "sheet1",
          connectorInstanceId: "ci-1",
          connectorName: "Sales 2024",
        },
      ],
    });
    const { result } = renderHook(() => useEntityKeyAvailability());

    await expect(result.current.validateEntityKey("sheet1")).resolves.toEqual({
      ok: false,
      ownedBy: "Sales 2024",
    });
    expect(keysInUseMock).toHaveBeenCalledWith({ keys: ["sheet1"] });
  });

  it("validateEntityKey is ok when no entity holds the key", async () => {
    keysInUseMock.mockResolvedValue({ inUse: [] });
    const { result } = renderHook(() => useEntityKeyAvailability());

    await expect(result.current.validateEntityKey("free_key")).resolves.toEqual(
      { ok: true }
    );
  });

  it("loadTakenKeys asks for numbered variants and returns every key in use", async () => {
    keysInUseMock.mockResolvedValue({
      inUse: [
        { key: "sheet1", connectorInstanceId: "ci-1", connectorName: "A" },
        { key: "sheet1_2", connectorInstanceId: "ci-2", connectorName: "B" },
      ],
    });
    const { result } = renderHook(() => useEntityKeyAvailability());

    const taken = await result.current.loadTakenKeys(["sheet1", "sheet1"]);
    expect([...taken].sort()).toEqual(["sheet1", "sheet1_2"]);
    expect(keysInUseMock).toHaveBeenCalledWith({
      keys: ["sheet1"],
      includeNumbered: true,
    });
  });

  it("loadTakenKeys treats a failed lookup as nothing taken", async () => {
    keysInUseMock.mockRejectedValue(new Error("network down"));
    const { result } = renderHook(() => useEntityKeyAvailability());

    await expect(result.current.loadTakenKeys(["sheet1"])).resolves.toEqual(
      new Set()
    );
  });

  it("loadTakenKeys sends nothing for no candidates", async () => {
    const { result } = renderHook(() => useEntityKeyAvailability());

    await expect(result.current.loadTakenKeys([])).resolves.toEqual(new Set());
    expect(keysInUseMock).not.toHaveBeenCalled();
  });

  describe("the sheet-key context of the current pick", () => {
    const workbook = (name: string) => ({
      sheets: [{ id: "s0", name, rowCount: 1, colCount: 1, cells: [["x"]] }],
    });
    const deferred = () => {
      let resolve!: (v: KeysInUsePayload) => void;
      const promise = new Promise<KeysInUsePayload>((r) => (resolve = r));
      return { promise, resolve };
    };
    const inUse = (key: string) => ({
      inUse: [{ key, connectorInstanceId: "ci-1", connectorName: "A" }],
    });

    it("a slower first pick finishing after a second doesn't overwrite the second's", async () => {
      const first = deferred();
      const second = deferred();
      keysInUseMock
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);
      const { result } = renderHook(() => useEntityKeyAvailability());

      let firstLoad!: Promise<void>;
      let secondLoad!: Promise<void>;
      act(() => {
        firstLoad = result.current.startSheetKeyPick()(
          workbook("Contacts"),
          "First workbook"
        );
      });
      act(() => {
        secondLoad = result.current.startSheetKeyPick()(
          workbook("Deals"),
          "Second workbook"
        );
      });
      await act(async () => {
        second.resolve(inUse("deals"));
        await secondLoad;
      });
      await act(async () => {
        first.resolve(inUse("contacts"));
        await firstLoad;
      });

      expect(result.current.sheetKeyContext.workbookName).toBe(
        "Second workbook"
      );
      expect([...result.current.sheetKeyContext.takenKeys!]).toEqual(["deals"]);
    });

    it("a first pick whose sheet arrives after a second pick started sets nothing", async () => {
      keysInUseMock.mockResolvedValue(inUse("deals"));
      const { result } = renderHook(() => useEntityKeyAvailability());

      // Both picks start before either sheet arrives; the second lands first.
      let applyFirst!: ReturnType<typeof result.current.startSheetKeyPick>;
      let applySecond!: ReturnType<typeof result.current.startSheetKeyPick>;
      act(() => {
        applyFirst = result.current.startSheetKeyPick();
      });
      act(() => {
        applySecond = result.current.startSheetKeyPick();
      });
      await act(() => applySecond(workbook("Deals"), "Second workbook"));
      await act(() => applyFirst(workbook("Contacts"), "First workbook"));

      expect(result.current.sheetKeyContext.workbookName).toBe(
        "Second workbook"
      );
    });

    it("a re-pick keeps the current context until its lookup succeeds, and after its workbook fails to load", async () => {
      keysInUseMock.mockResolvedValue(inUse("contacts"));
      const { result } = renderHook(() => useEntityKeyAvailability());
      await act(() =>
        result.current.startSheetKeyPick()(workbook("Contacts"), "Sales")
      );

      // The re-pick claims, then its workbook fetch fails: apply never runs.
      act(() => {
        result.current.startSheetKeyPick();
      });

      expect(result.current.sheetKeyContext.workbookName).toBe("Sales");
      expect([...result.current.sheetKeyContext.takenKeys!]).toEqual([
        "contacts",
      ]);
    });

    it("a re-pick of the same workbook whose key lookup fails keeps the current context", async () => {
      keysInUseMock.mockResolvedValueOnce(inUse("contacts"));
      const { result } = renderHook(() => useEntityKeyAvailability());
      await act(() =>
        result.current.startSheetKeyPick()(workbook("Contacts"), "Sales")
      );

      keysInUseMock.mockRejectedValueOnce(new Error("network down"));
      await act(() =>
        result.current.startSheetKeyPick()(workbook("Contacts"), "Sales")
      );

      expect(result.current.sheetKeyContext.workbookName).toBe("Sales");
      expect([...result.current.sheetKeyContext.takenKeys!]).toEqual([
        "contacts",
      ]);
    });

    it("a pick of another workbook whose key lookup fails derives against its own name, nothing taken", async () => {
      keysInUseMock.mockResolvedValueOnce(inUse("contacts"));
      const { result } = renderHook(() => useEntityKeyAvailability());
      await act(() =>
        result.current.startSheetKeyPick()(workbook("Contacts"), "Sales")
      );

      keysInUseMock.mockRejectedValueOnce(new Error("network down"));
      await act(() =>
        result.current.startSheetKeyPick()(workbook("Deals"), "Pipeline")
      );

      expect(result.current.sheetKeyContext.workbookName).toBe("Pipeline");
      expect([...result.current.sheetKeyContext.takenKeys!]).toEqual([]);
    });

    it("leaves the connector's own keys out of the taken keys", async () => {
      keysInUseMock.mockResolvedValue({
        inUse: [
          {
            key: "contacts",
            connectorInstanceId: "ci-own",
            connectorName: "Own",
          },
          { key: "deals", connectorInstanceId: "ci-other", connectorName: "B" },
        ],
      });
      const { result } = renderHook(() => useEntityKeyAvailability());

      await act(() =>
        result.current.startSheetKeyPick()(workbook("Contacts"), "Own", {
          ownConnectorInstanceId: "ci-own",
        })
      );
      expect([...result.current.sheetKeyContext.takenKeys!]).toEqual(["deals"]);
    });

    it("an aborted pick sets nothing, and reset clears the context", async () => {
      keysInUseMock.mockResolvedValue(inUse("contacts"));
      const { result } = renderHook(() => useEntityKeyAvailability());

      const aborted = new AbortController();
      aborted.abort();
      await act(() =>
        result.current.startSheetKeyPick()(workbook("Contacts"), "Upload", {
          signal: aborted.signal,
        })
      );
      expect(result.current.sheetKeyContext).toEqual({});

      await act(() =>
        result.current.startSheetKeyPick()(workbook("Contacts"), "Upload")
      );
      await waitFor(() =>
        expect(result.current.sheetKeyContext.workbookName).toBe("Upload")
      );
      act(() => result.current.resetSheetKeyContext());
      expect(result.current.sheetKeyContext).toEqual({});
    });
  });
});
