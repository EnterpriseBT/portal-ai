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
