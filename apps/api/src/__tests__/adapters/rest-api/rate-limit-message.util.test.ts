import { describe, it, expect } from "@jest/globals";

import {
  formatWait,
  rateLimitMessage,
} from "../../../adapters/rest-api/rate-limit-message.util.js";

describe("formatWait (#1310)", () => {
  it.each([
    [0, "about a minute"],
    [89_000, "about a minute"],
    [90_000, "about 2 minutes"],
    [119 * 60_000, "about 119 minutes"],
    [120 * 60_000, "about 2 hours"],
    [200 * 60_000, "about 3 hours"],
    [48 * 3_600_000, "about 48 hours"],
    [49 * 3_600_000, "more than a day"],
    [Number.MAX_SAFE_INTEGER, "more than a day"],
    [Infinity, "more than a day"],
  ])("%d ms reads %s", (ms, text) => {
    expect(formatWait(ms)).toBe(text);
  });
});

// Adversarial walk: a 400-digit Retry-After parses to Infinity, which read
// "about Infinity hours".
describe("a Retry-After too large to be a number (#1310)", () => {
  it("never prints Infinity or NaN", () => {
    const message = rateLimitMessage({ retryAfterMs: Infinity });
    expect(message).toBe(
      "The API's request limit was reached. It asked to wait more than a day before trying again. If a full sync needs more requests than the API allows in that time, set a lower Max pages on the endpoint."
    );
    expect(message).not.toMatch(/Infinity|NaN/);
  });
});

describe("rateLimitMessage (#1310)", () => {
  it("a retrying sync names the wait and says it retries on its own", () => {
    expect(rateLimitMessage({ retryAfterMs: 600_000, retrying: true })).toBe(
      "The API's request limit was reached. It asked to wait about 10 minutes, so the sync will retry automatically then."
    );
  });

  it("a final failure names the wait and the Max pages remedy", () => {
    expect(rateLimitMessage({ retryAfterMs: 3_600_000 })).toBe(
      "The API's request limit was reached. It asked to wait about 60 minutes before trying again. If a full sync needs more requests than the API allows in that time, set a lower Max pages on the endpoint."
    );
  });

  it("with no Retry-After it says the API didn't say how long", () => {
    expect(rateLimitMessage({})).toBe(
      "The API's request limit was reached, and it didn't say how long to wait. Wait before trying again. If a full sync needs more requests than the API allows, set a lower Max pages on the endpoint."
    );
  });

  it("never claims a retry without a wait", () => {
    expect(rateLimitMessage({ retrying: true })).toBe(rateLimitMessage({}));
  });
});
