import { checkoutInfo } from "../../scripts/checkout-info.mjs";
import { devPorts } from "../../scripts/dev-ports.mjs";

/**
 * The Vite dev server's ports (#1237). A worktree's `apps/web/.env` names its
 * own; without one, nothing moves from 3000 and 3001.
 */
describe("devPorts", () => {
  it("defaults to the main checkout's ports", () => {
    expect(devPorts({})).toEqual({
      webPort: 3000,
      apiTarget: "http://localhost:3001",
    });
  });

  it("treats a blank value as unset", () => {
    expect(devPorts({ WEB_PORT: "", API_PORT: "" })).toEqual(devPorts({}));
  });

  it("reads both ports from the env", () => {
    expect(devPorts({ WEB_PORT: "3010", API_PORT: "3011" })).toEqual({
      webPort: 3010,
      apiTarget: "http://localhost:3011",
    });
  });

  it("refuses a value that isn't a port, naming the key", () => {
    expect(() => devPorts({ WEB_PORT: "abc" })).toThrow(/WEB_PORT/);
    expect(() => devPorts({ API_PORT: "70000" })).toThrow(/API_PORT/);
  });
});

describe("checkoutInfo", () => {
  it("runs only in the dev server, so no build carries the checkout's path", () => {
    const plugin = checkoutInfo("/workspace");
    expect(plugin.apply).toBe("serve");
    expect(Object.keys(plugin).sort()).toEqual([
      "apply",
      "configureServer",
      "name",
    ]);
  });
});
