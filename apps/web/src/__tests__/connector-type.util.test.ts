import { isConnectorTypeActive } from "../utils/connector-type.util";

// #1276: a connection's type is active unless its definition says it isn't.
describe("isConnectorTypeActive", () => {
  it("is true when the definition isn't loaded", () => {
    expect(isConnectorTypeActive(undefined)).toBe(true);
    expect(isConnectorTypeActive({ connectorDefinition: null })).toBe(true);
  });

  it("is true for an active type", () => {
    expect(
      isConnectorTypeActive({ connectorDefinition: { isActive: true } })
    ).toBe(true);
  });

  it("is false for an inactive type", () => {
    expect(
      isConnectorTypeActive({ connectorDefinition: { isActive: false } })
    ).toBe(false);
  });
});
