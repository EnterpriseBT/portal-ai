/**
 * The name an AI result's account is shown by (#1180).
 */
import { aiAccountName } from "../utils/ai-account-name.util";
import { readRuntimeConfig } from "../utils/runtime-config.util";

describe("aiAccountName", () => {
  it("names the platform Portals AI on the hosted service", () => {
    expect(aiAccountName("platform", readRuntimeConfig({}))).toBe("Portals AI");
  });

  it("names it by the install's configured name on a residency install", () => {
    const config = readRuntimeConfig({
      DEPLOY_MODE: "residency",
      AI_PLATFORM_ACCOUNT_NAME: "Acme IT",
    });
    expect(aiAccountName("platform", config)).toBe("Acme IT");
  });

  it("falls back to the install itself when a residency install names none", () => {
    const config = readRuntimeConfig({ DEPLOY_MODE: "residency" });
    expect(aiAccountName("platform", config)).toBe(
      "your organization's install"
    );
  });
});
