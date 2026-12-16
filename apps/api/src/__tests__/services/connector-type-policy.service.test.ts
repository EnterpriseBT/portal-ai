import { describe, it, expect, jest, beforeEach } from "@jest/globals";

const mockFindBySlug = jest.fn<(slug: string) => Promise<unknown>>();
const mockFindById = jest.fn<(id: string) => Promise<unknown>>();
const mockFindEntity = jest.fn<(id: string) => Promise<unknown>>();
const mockFindInstance = jest.fn<(id: string) => Promise<unknown>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      connectorDefinitions: {
        findBySlug: mockFindBySlug,
        findById: mockFindById,
      },
      connectorEntities: { findById: mockFindEntity },
      connectorInstances: { findById: mockFindInstance },
    },
  },
}));

const { ConnectorTypePolicy } =
  await import("../../services/connector-type-policy.service.js");
const { ApiCode } = await import("../../constants/api-codes.constants.js");

beforeEach(() => {
  jest.clearAllMocks();
});

// #1276: the one refusal for a connector type the install doesn't offer.
describe("ConnectorTypePolicy", () => {
  it("assertActive passes an active type", () => {
    expect(() =>
      ConnectorTypePolicy.assertActive({
        isActive: true,
        display: "Google Sheets",
      })
    ).not.toThrow();
  });

  it("assertActive refuses an inactive type with 409 naming it", () => {
    expect(() =>
      ConnectorTypePolicy.assertActive({
        isActive: false,
        display: "Google Sheets",
      })
    ).toThrow(
      expect.objectContaining({
        status: 409,
        code: ApiCode.CONNECTOR_TYPE_NOT_OFFERED,
        message: "Google Sheets isn't available on this install.",
      })
    );
  });

  it("assertSlugActive loads the type by slug and refuses it when inactive", async () => {
    mockFindBySlug.mockResolvedValue({
      isActive: false,
      display: "Microsoft Excel",
    });
    await expect(
      ConnectorTypePolicy.assertSlugActive("microsoft-excel")
    ).rejects.toMatchObject({
      status: 409,
      code: ApiCode.CONNECTOR_TYPE_NOT_OFFERED,
    });
    expect(mockFindBySlug).toHaveBeenCalledWith("microsoft-excel");
  });

  it("assertSlugActive passes when the type's row is missing", async () => {
    mockFindBySlug.mockResolvedValue(undefined);
    await expect(
      ConnectorTypePolicy.assertSlugActive("file-upload")
    ).resolves.toBeUndefined();
  });

  it("assertInstanceActive refuses a connection whose type is inactive", async () => {
    mockFindById.mockResolvedValue({ isActive: false, display: "REST API" });
    await expect(
      ConnectorTypePolicy.assertInstanceActive({ connectorDefinitionId: "d-1" })
    ).rejects.toMatchObject({ status: 409 });
    expect(mockFindById).toHaveBeenCalledWith("d-1");
  });

  it("assertEntitiesActive refuses when any entity's connection type is inactive", async () => {
    mockFindEntity.mockImplementation(async (id) => ({
      id,
      connectorInstanceId: id === "e-2" ? "ci-2" : "ci-1",
    }));
    mockFindInstance.mockImplementation(async (id) => ({
      id,
      connectorDefinitionId: id === "ci-2" ? "d-off" : "d-on",
    }));
    mockFindById.mockImplementation(async (id) => ({
      isActive: id !== "d-off",
      display: "Google Sheets",
    }));

    await expect(
      ConnectorTypePolicy.assertEntitiesActive(["e-1", "e-1"])
    ).resolves.toBeUndefined();
    expect(mockFindEntity).toHaveBeenCalledTimes(1);
    await expect(
      ConnectorTypePolicy.assertEntitiesActive(["e-1", "e-2"])
    ).rejects.toMatchObject({
      status: 409,
      code: ApiCode.CONNECTOR_TYPE_NOT_OFFERED,
    });
  });

  it("assertEntitiesActive leaves a missing entity to the caller", async () => {
    mockFindEntity.mockResolvedValue(undefined);
    await expect(
      ConnectorTypePolicy.assertEntitiesActive(["gone"])
    ).resolves.toBeUndefined();
    expect(mockFindInstance).not.toHaveBeenCalled();
  });
});
