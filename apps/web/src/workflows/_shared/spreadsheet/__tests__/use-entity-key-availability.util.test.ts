import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import { renderHook } from "@testing-library/react";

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
});
