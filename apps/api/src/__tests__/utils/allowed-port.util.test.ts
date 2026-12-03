/**
 * #1163: the form-time half of the port rule. A URL the user submits on a
 * port other than 80/443 is a 400 naming the rule, with the same carve-outs
 * as guardedFetch's runtime check.
 */
import { describe, it, expect, afterEach, jest } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { environment } from "../../environment.js";
import { assertAllowedPort } from "../../utils/allowed-port.util.js";

const restores: Array<() => void> = [];
afterEach(() => {
  for (const r of restores.splice(0)) r();
});
function setEnv<K extends "NODE_ENV" | "DISABLE_OUTBOUND_URL_GUARD">(
  key: K,
  value: (typeof environment)[K]
): void {
  const replaced = jest.replaceProperty(environment, key, value);
  restores.push(() => replaced.restore());
}

describe("assertAllowedPort (#1163)", () => {
  it("throws 400 with the given code, naming the port and the rule", () => {
    setEnv("NODE_ENV", "production");
    let err: unknown;
    try {
      assertAllowedPort(
        "https://h.example:8443/x",
        ApiCode.REST_API_URL_PORT_NOT_ALLOWED
      );
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({
      status: 400,
      code: ApiCode.REST_API_URL_PORT_NOT_ALLOWED,
      details: {
        url: "https://h.example:8443/x",
        port: 8443,
        allowedPorts: [80, 443],
      },
    });
    expect((err as Error).message).toBe(
      "Only ports 80 and 443 are allowed; https://h.example:8443/x uses port 8443."
    );
  });

  it.each([
    "https://h.example/",
    "https://h.example:443/",
    "http://h.example:80/",
    "http://localhost:4010/",
    "not a url",
  ])("passes %s", (url) => {
    setEnv("NODE_ENV", "production");
    expect(() =>
      assertAllowedPort(url, ApiCode.TOOLPACK_URL_PORT_NOT_ALLOWED)
    ).not.toThrow();
  });

  it("is off with the guard disabled", () => {
    setEnv("NODE_ENV", "production");
    setEnv("DISABLE_OUTBOUND_URL_GUARD", true);
    expect(() =>
      assertAllowedPort(
        "https://h.example:8443/",
        ApiCode.TOOLPACK_URL_PORT_NOT_ALLOWED
      )
    ).not.toThrow();
  });
});
