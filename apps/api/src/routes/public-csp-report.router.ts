/**
 * Content-Security-Policy report endpoint (#1285): where the web app's policy
 * sends the browser's violation reports (`report-uri` / `report-to`, built by
 * `apps/web/scripts/csp-policy.mjs`). Anonymous by design: browsers post
 * reports without credentials, and a violation can happen before sign-in.
 *
 * Safe because:
 *
 * 1. **It returns nothing and stores nothing.** Each report becomes one
 *    `warn` log line of known fields (`summarizeCspReports`): strings capped,
 *    URLs without their query or fragment, at most 20 per request.
 * 2. **It is bounded.** 8 KiB per body, and a per-IP rate limit in its own
 *    window.
 *
 * Mounted ahead of `express.json()` and the JSON-only body guard (#775),
 * because browsers send `application/csp-report` and
 * `application/reports+json`, which that guard refuses; this route parses
 * its own body.
 */

import cors from "cors";
import express, { Router, Response, NextFunction } from "express";

import { ApiError } from "../services/http.service.js";
import { publicRateLimit } from "../middleware/public-rate-limit.middleware.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { environment } from "../environment.js";
import { createLogger } from "../utils/logger.util.js";
import { summarizeCspReports } from "../utils/csp-report.util.js";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "csp-report" });

export const CSP_REPORT_BODY_LIMIT = "8kb";

const parseReport = express.json({
  type: [
    "application/csp-report",
    "application/reports+json",
    "application/json",
  ],
  limit: CSP_REPORT_BODY_LIMIT,
  // A Reporting API batch is an array; the legacy body an object.
  strict: true,
});

const invalid = () =>
  new ApiError(
    400,
    ApiCode.CSP_REPORT_INVALID,
    "Not a Content-Security-Policy report."
  );

export const publicCspReportRouter = Router();

// The route sits ahead of the app-wide cors(), and in SaaS the web app is
// cross-origin from the API: the Reporting API posts in CORS mode, so a
// response without Access-Control-Allow-Origin reads to the browser as a
// failed delivery, which it retries and then backs off from. Same origins as
// the app-wide policy; this also answers the preflight.
publicCspReportRouter.use(
  "/csp-report",
  cors({ origin: environment.CORS_ORIGIN, methods: ["POST"] })
);

/**
 * @openapi
 * /api/public/csp-report:
 *   post:
 *     tags:
 *       - Public
 *     summary: Receive Content-Security-Policy violation reports (anonymous)
 *     description: >
 *       Where the web app's Content-Security-Policy sends the browser's
 *       violation reports. Accepts the legacy `report-uri` body
 *       (`application/csp-report`) and the Reporting API's batch
 *       (`application/reports+json`). Each violation is logged as one line;
 *       nothing is stored and nothing is returned.
 *
 *
 *       **No authentication.** Browsers send reports without credentials.
 *       Bodies are capped at 8 KiB and rate-limited per IP.
 *     requestBody:
 *       required: true
 *       content:
 *         application/csp-report:
 *           schema:
 *             type: object
 *             properties:
 *               csp-report:
 *                 type: object
 *         application/reports+json:
 *           schema:
 *             type: array
 *             items:
 *               type: object
 *     responses:
 *       204:
 *         description: Report received
 *       400:
 *         description: Not a CSP report (CSP_REPORT_INVALID)
 *       413:
 *         description: Body over 8 KiB (REQUEST_PAYLOAD_TOO_LARGE)
 *       429:
 *         description: Per-IP rate limit exceeded (CSP_REPORT_RATE_LIMITED)
 */
publicCspReportRouter.post(
  "/csp-report",
  publicRateLimit(
    environment.PUBLIC_CSP_REPORT_RATE_LIMIT_PER_MIN,
    ApiCode.CSP_REPORT_RATE_LIMITED,
    "csp-report"
  ),
  (req: Request, res: Response, next: NextFunction) => {
    parseReport(req, res, (err?: unknown) => {
      if (err) {
        // A body over the limit keeps the global 413; anything unparseable
        // is simply not a report.
        const type = (err as { type?: string }).type;
        return next(type === "entity.too.large" ? err : invalid());
      }
      next();
    });
  },
  (req: Request, res: Response, next: NextFunction) => {
    const violations = summarizeCspReports(req.body);
    if (violations === null) return next(invalid());

    for (const violation of violations) {
      logger.warn(violation, "Content-Security-Policy violation");
    }
    res.status(204).end();
  }
);
