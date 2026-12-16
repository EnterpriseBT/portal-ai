/**
 * #1163: the form-time half of the port rule. A URL the user submits on a
 * port other than 80/443 is a 400 naming the rule, with the same carve-outs
 * as guardedFetch's runtime check.
 */
import { describe, it, expect, afterEach, jest } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { environment } from "../../environment.js";
import {
  assertAllowedPort,
  assertReachableLiteral,
} from "../../utils/allowed-port.util.js";

const restores: Array<() => void> = [];
afterEach(() => {
  for (const r of restores.splice(0)) r();
});
function setEnv<K extends "NODE_ENV" | "OUTBOUND_ALLOWED_PRIVATE_HOSTS">(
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
      },
    });
    expect((err as { details: object }).details).not.toHaveProperty(
      "allowedPorts"
    );
    expect((err as Error).message).toBe(
      "Port 8443 isn't allowed for https://h.example:8443/x. Whoever runs this install can allow this host."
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
});

describe("assertReachableLiteral (#1275)", () => {
  const code = ApiCode.TOOLPACK_URL_PRIVATE_HOST;

  it("refuses an unlisted private literal with 400 and the hint", () => {
    setEnv("NODE_ENV", "production");
    let err: unknown;
    try {
      assertReachableLiteral("https://10.0.0.5/run", code);
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({
      status: 400,
      code,
      details: { url: "https://10.0.0.5/run" },
    });
    expect((err as Error).message).toBe(
      "https://10.0.0.5/run names an address that isn't public. Whoever runs this install can allow this host."
    );
  });

  it("passes a literal inside a listed range on its port", () => {
    setEnv("NODE_ENV", "production");
    setEnv("OUTBOUND_ALLOWED_PRIVATE_HOSTS", "10.0.0.0/24:8443");
    expect(() =>
      assertReachableLiteral("https://10.0.0.5:8443/run", code)
    ).not.toThrow();
    expect(() =>
      assertReachableLiteral("https://10.0.0.5/run", code)
    ).toThrow();
  });

  it("refuses the metadata address whatever the list says", () => {
    setEnv("NODE_ENV", "production");
    setEnv("OUTBOUND_ALLOWED_PRIVATE_HOSTS", "100.64.0.0/10:*");
    expect(() =>
      assertReachableLiteral("https://169.254.169.254/", code)
    ).toThrow();
    expect(() =>
      assertReachableLiteral("https://100.100.100.200/", code)
    ).toThrow();
  });

  it.each([
    "https://example.com/run",
    "https://internal.corp/run",
    "https://93.184.216.34/run",
    "not a url",
  ])("passes %s (hostnames are checked when a request is made)", (url) => {
    setEnv("NODE_ENV", "production");
    expect(() => assertReachableLiteral(url, code)).not.toThrow();
  });

  it("passes loopback outside production, for local mock servers", () => {
    setEnv("NODE_ENV", "development");
    expect(() =>
      assertReachableLiteral("http://127.0.0.1:4100/run", code)
    ).not.toThrow();
  });
});
