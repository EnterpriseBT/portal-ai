import { describe, it, expect, jest, beforeEach } from "@jest/globals";

const mockFindBySlug = jest.fn<(slug: string) => Promise<unknown>>();
jest.unstable_mockModule(
  "../../db/repositories/connector-definitions.repository.js",
  () => ({ connectorDefinitionsRepo: { findBySlug: mockFindBySlug } })
);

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

  it("assertSlugActive answers 404 when the type is missing", async () => {
    mockFindBySlug.mockResolvedValue(undefined);
    await expect(
      ConnectorTypePolicy.assertSlugActive("file-upload")
    ).rejects.toMatchObject({
      status: 404,
      code: ApiCode.CONNECTOR_DEFINITION_NOT_FOUND,
    });
  });
});
