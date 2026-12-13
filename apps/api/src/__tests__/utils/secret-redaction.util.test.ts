import { describe, it, expect } from "@jest/globals";
import { APICallError } from "ai";

import {
  redactSecrets,
  secretValues,
} from "../../utils/secret-redaction.util.js";

const KEY = "sk-ant-api03-SECRETVALUE-0123456789abcdef";

describe("redactSecrets (#1181)", () => {
  it("redacts the secret from the message and the stack", () => {
    const err = new Error(`Bad key ${KEY} rejected`);
    redactSecrets(err, [KEY]);
    expect(err.message).toBe("Bad key [redacted] rejected");
    expect(err.stack).not.toContain(KEY);
    expect(err.stack).toContain("[redacted]");
  });

  it("follows the cause chain, cycles included", () => {
    const inner = new Error(`header x-api-key: ${KEY}`);
    const outer = new Error("call failed", { cause: inner });
    (inner as Error & { cause?: unknown }).cause = outer;
    redactSecrets(outer, [KEY]);
    expect(inner.message).toBe("header x-api-key: [redacted]");
  });

  it("redacts APICallError's url, request body, response body and headers", () => {
    const err = new APICallError({
      message: "Unauthorized",
      url: `https://api.example.com/v1?key=${KEY}`,
      requestBodyValues: { headers: { authorization: `Bearer ${KEY}` } },
      statusCode: 401,
      responseHeaders: { "x-echo": KEY },
      responseBody: JSON.stringify({ error: `invalid x-api-key ${KEY}` }),
    });
    redactSecrets(err, [KEY]);
    const dump = JSON.stringify({
      url: err.url,
      requestBodyValues: err.requestBodyValues,
      responseHeaders: err.responseHeaders,
      responseBody: err.responseBody,
    });
    expect(dump).not.toContain(KEY);
    expect(dump).not.toContain("SECRETVALUE");
    expect(err.statusCode).toBe(401);
  });

  it("redacts any 8-character piece of the secret, as a truncated echo would show", () => {
    const err = new Error(
      `got key ending ${KEY.slice(-12)} and starting ${KEY.slice(0, 9)}…`
    );
    redactSecrets(err, [KEY]);
    expect(err.message).toBe(
      "got key ending [redacted] and starting [redacted]…"
    );
    // A 7-character piece is too short to say anything and stays.
    const short = new Error(`code ${KEY.slice(3, 10)}`);
    redactSecrets(short, [KEY]);
    expect(short.message).toBe(`code ${KEY.slice(3, 10)}`);
  });

  it("covers a Vertex key file's private key as well as the file text", () => {
    const privateKey =
      "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\n";
    const json = JSON.stringify({
      type: "service_account",
      private_key: privateKey,
      client_email: "a@b.iam.gserviceaccount.com",
    });
    const values = secretValues({ serviceAccountJson: json });
    const err = new Error(`could not sign with ${privateKey}`);
    redactSecrets(err, values);
    expect(err.message).not.toContain("MIIEvQIBADANBgkqhkiG9w0BAQEFAASC");
    expect(secretValues({ apiKey: KEY })).toEqual([KEY]);
    expect(
      secretValues({
        accessKeyId: "AKIAIOSFODNN7EXAMPLE",
        secretAccessKey: "wJalr/K7MDENG",
      })
    ).toEqual(["AKIAIOSFODNN7EXAMPLE", "wJalr/K7MDENG"]);
  });

  it("returns a string redacted, not the original (code review #6)", () => {
    const secret = "sk-org-STRING-0123456789";
    const out = redactSecrets(`Invalid API key ${secret}`, [secret]);
    expect(out).not.toContain(secret);
    expect(out).toContain("Invalid API key");
  });
});
