/**
 * CONNECTOR_TYPES (#1276): the install's allowlist of active connector types.
 *
 * `parseConnectorTypes` takes its input explicitly, so the rules are tested
 * without reloading modules; `ConnectorTypesConfig` reads the real
 * `environment` (unset in the test env, so every type is active).
 */

import { describe, it, expect } from "@jest/globals";

import {
  CONNECTOR_SLUGS,
  ConnectorTypesConfig,
  ConnectorTypesConfigError,
  connectorTypeDrift,
  parseConnectorTypes,
} from "../../config/connector-types.config.js";

describe("parseConnectorTypes", () => {
  it("makes every type active when unset", () => {
    expect([...parseConnectorTypes(undefined)]).toEqual([...CONNECTOR_SLUGS]);
  });

  it("makes only the listed types active", () => {
    expect([...parseConnectorTypes("file-upload,rest-api")].sort()).toEqual([
      "file-upload",
      "rest-api",
    ]);
  });

  it("ignores whitespace and empty entries", () => {
    expect(
      [...parseConnectorTypes(" sandbox , ,google-sheets, ")].sort()
    ).toEqual(["google-sheets", "sandbox"]);
  });

  it("refuses a list that names no type", () => {
    expect(() => parseConnectorTypes("")).toThrow(ConnectorTypesConfigError);
    expect(() => parseConnectorTypes(" , ")).toThrow(/names no connector type/);
  });

  it("refuses an unknown type, naming it and the known ones", () => {
    expect(() => parseConnectorTypes("file-upload,google-sheet")).toThrow(
      ConnectorTypesConfigError
    );
    expect(() => parseConnectorTypes("file-upload,google-sheet")).toThrow(
      /"google-sheet".*sandbox, file-upload, google-sheets, microsoft-excel, rest-api/
    );
  });

  it("accepts a type named twice", () => {
    expect([...parseConnectorTypes("rest-api,rest-api")]).toEqual(["rest-api"]);
  });
});

describe("ConnectorTypesConfig", () => {
  it("reads the environment: unset means every type is active", () => {
    expect(ConnectorTypesConfig.active().size).toBe(CONNECTOR_SLUGS.length);
    for (const slug of CONNECTOR_SLUGS) {
      expect(ConnectorTypesConfig.isActive(slug)).toBe(true);
    }
    expect(ConnectorTypesConfig.isActive("not-a-type")).toBe(false);
  });
});

// #1276: a setting changed without a reseed leaves the catalog rows behind,
// and the runtime reads the rows, so boot refuses until they match.
describe("connectorTypeDrift", () => {
  const rows = (active: string[]) =>
    CONNECTOR_SLUGS.map((slug) => ({ slug, isActive: active.includes(slug) }));

  it("is empty when every row matches the setting", () => {
    expect(
      connectorTypeDrift(
        rows(["file-upload"]),
        parseConnectorTypes("file-upload")
      )
    ).toEqual([]);
  });

  it("names a type the setting leaves out but whose row is still active", () => {
    expect(
      connectorTypeDrift(
        rows([...CONNECTOR_SLUGS]),
        parseConnectorTypes("file-upload")
      ).map((d) => d.slug)
    ).toEqual(["sandbox", "google-sheets", "microsoft-excel", "rest-api"]);
  });

  it("names a type the setting offers but whose row is inactive", () => {
    expect(
      connectorTypeDrift(
        rows(["sandbox"]),
        parseConnectorTypes("sandbox,rest-api")
      )
    ).toEqual([{ slug: "rest-api", isActive: false, expected: true }]);
  });

  it("ignores missing rows and rows for types it doesn't know", () => {
    expect(
      connectorTypeDrift(
        [{ slug: "legacy", isActive: true }],
        parseConnectorTypes("file-upload")
      )
    ).toEqual([]);
  });
});
