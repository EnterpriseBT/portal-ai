/**
 * Integration tests for `POST /api/public/csp-report` (#1285): where the web
 * app's Content-Security-Policy sends violation reports. Browsers post them
 * anonymously and with their own content types, so the route sits ahead of
 * both jwtCheck (mocked here to reject everything) and the JSON-only body
 * guard (#775). It logs and answers 204; it never stores anything.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterAll,
} from "@jest/globals";
import request from "supertest";
import { Response } from "express";
import { Redis } from "ioredis";

import { ApiCode } from "../../../constants/api-codes.constants.js";

// Read before environment.ts loads. 65 reports against a 30/min window
// guarantee a 429 even if a minute boundary splits the flood.
process.env.PUBLIC_CSP_REPORT_RATE_LIMIT_PER_MIN = "30";
// The web app's origin: in SaaS it's cross-origin from the API, and the
// Reporting API posts reports in CORS mode.
const APP_ORIGIN = "https://app.csp-report.test";
process.env.CORS_ORIGIN = APP_ORIGIN;

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (_req: unknown, res: Response) => res.status(401).end(),
}));

const { app } = await import("../../../app.js");

/** Drop the public rate-limit keys so each case starts at zero. */
async function clearPublicWindows(): Promise<void> {
  const redis = new Redis(process.env.REDIS_URL!, {
    maxRetriesPerRequest: 1,
    lazyConnect: true,
  });
  try {
    await redis.connect();
    const keys = await redis.keys("usage:rate:public-*");
    if (keys.length) await redis.del(...keys);
  } catch {
    // Redis unreachable: the limiter fails open anyway.
  } finally {
    redis.disconnect();
  }
}

const LEGACY = {
  "csp-report": {
    "document-uri": "https://app.portalsai.io/portals/abc",
    "blocked-uri": "https://evil.example/pixel.png",
    "effective-directive": "img-src",
    disposition: "enforce",
  },
};

const report = (body: string, contentType: string) =>
  request(app)
    .post("/api/public/csp-report")
    .set("content-type", contentType)
    .send(body);

describe("POST /api/public/csp-report (#1285)", () => {
  beforeEach(clearPublicWindows);
  afterAll(clearPublicWindows);

  it("accepts a legacy report-uri body without a token", async () => {
    const res = await report(JSON.stringify(LEGACY), "application/csp-report");
    expect(res.status).toBe(204);
  });

  it("answers the app's cross-origin report, its errors included, with CORS headers", async () => {
    const ok = await report(
      JSON.stringify(LEGACY),
      "application/csp-report"
    ).set("origin", APP_ORIGIN);
    expect(ok.status).toBe(204);
    expect(ok.headers["access-control-allow-origin"]).toBe(APP_ORIGIN);

    const bad = await report("{", "application/reports+json").set(
      "origin",
      APP_ORIGIN
    );
    expect(bad.status).toBe(400);
    expect(bad.headers["access-control-allow-origin"]).toBe(APP_ORIGIN);

    const preflight = await request(app)
      .options("/api/public/csp-report")
      .set("origin", APP_ORIGIN)
      .set("access-control-request-method", "POST")
      .set("access-control-request-headers", "content-type");
    expect(preflight.status).toBe(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe(APP_ORIGIN);
  });

  it("accepts a Reporting API batch", async () => {
    const res = await report(
      JSON.stringify([
        {
          type: "csp-violation",
          body: { blockedURL: "inline", effectiveDirective: "script-src-elem" },
        },
      ]),
      "application/reports+json"
    );
    expect(res.status).toBe(204);
  });

  it("accepts a plain JSON body", async () => {
    const res = await report(JSON.stringify(LEGACY), "application/json");
    expect(res.status).toBe(204);
  });

  it("refuses a body that isn't a report with CSP_REPORT_INVALID", async () => {
    const res = await report(
      JSON.stringify({ hello: "world" }),
      "application/csp-report"
    );
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.CSP_REPORT_INVALID);
  });

  it("refuses unparseable JSON with CSP_REPORT_INVALID", async () => {
    const res = await report("{not json", "application/csp-report");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.CSP_REPORT_INVALID);
  });

  it("refuses a body over 8 KiB", async () => {
    const big = {
      "csp-report": { "blocked-uri": `data:${"a".repeat(9 * 1024)}` },
    };
    const res = await report(JSON.stringify(big), "application/csp-report");
    expect(res.status).toBe(413);
  });

  it("rate-limits per IP with CSP_REPORT_RATE_LIMITED", async () => {
    let last = 0;
    let code: unknown;
    for (let i = 0; i < 65; i++) {
      const res = await report(
        JSON.stringify(LEGACY),
        "application/csp-report"
      );
      last = res.status;
      code = res.body?.code;
      if (last === 429) break;
    }
    expect(last).toBe(429);
    expect(code).toBe(ApiCode.CSP_REPORT_RATE_LIMITED);
  });
});
