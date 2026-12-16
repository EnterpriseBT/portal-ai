import { NextFunction, Response, Router } from "express";

import {
  FileUploadConfirmRequestBodySchema,
  FileUploadParseSessionRequestBodySchema,
  FileUploadPresignRequestBodySchema,
  FileUploadSheetSliceRequestQuerySchema,
} from "@portalai/core/contracts";
import type {
  FileUploadConfirmResponsePayload,
  FileUploadParseSessionResponsePayload,
  FileUploadPresignResponsePayload,
  FileUploadSheetSliceResponsePayload,
} from "@portalai/core/contracts";

import { ApiCode } from "../constants/api-codes.constants.js";
import { invalidPayload } from "../utils/zod-issue.util.js";
import { getApplicationMetadata } from "../middleware/metadata.middleware.js";
import { FileUploadAccessService } from "../services/file-upload-access.service.js";
import { FileUploadSessionService } from "../services/file-upload-session.service.js";
import { ApiError, HttpService } from "../services/http.service.js";
import { ConnectorTypePolicy } from "../services/connector-type-policy.service.js";

import type { Request } from "../types/request.js";

export const fileUploadsRouter = Router();

// ── Streaming pipeline ────────────────────────────────────────────────

/**
 * @openapi
 * /api/file-uploads/presign:
 *   post:
 *     tags: [File Uploads]
 *     summary: Mint presigned PUT URLs for direct-to-S3 upload
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [files]
 *             properties:
 *               files:
 *                 type: array
 *                 items:
 *                   type: object
 *                   required: [fileName, contentType, sizeBytes]
 *                   properties:
 *                     fileName:
 *                       type: string
 *                     contentType:
 *                       type: string
 *                     sizeBytes:
 *                       type: integer
 *     responses:
 *       200:
 *         description: Presigned URLs issued
 *       400:
 *         description: Invalid body, unsupported extension, or too many files
 *       409:
 *         description: The install doesn't offer file uploads (`CONNECTOR_TYPE_NOT_OFFERED`, #1276)
 *       413:
 *         description: File size exceeds configured cap
 */
fileUploadsRouter.post(
  "/presign",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const organizationId = req.application?.metadata.organizationId as string;
      const userId = req.application?.metadata.userId as string;
      const parsed = FileUploadPresignRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.FILE_UPLOAD_PARSE_INVALID_PAYLOAD,
            "Invalid presign body",
            parsed.error
          )
        );
      }
      // #1276: no uploads while the install doesn't offer file uploads.
      await ConnectorTypePolicy.assertSlugActive("file-upload");
      const payload = await FileUploadSessionService.presign(
        organizationId,
        userId,
        parsed.data.files
      );
      return HttpService.success<FileUploadPresignResponsePayload>(
        res,
        payload
      );
    } catch (err) {
      return next(
        err instanceof ApiError
          ? err
          : new ApiError(
              500,
              ApiCode.FILE_UPLOAD_PARSE_FAILED,
              err instanceof Error ? err.message : "Presign failed"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/file-uploads/confirm:
 *   post:
 *     tags: [File Uploads]
 *     summary: Confirm that the browser's PUT to the presigned URL succeeded
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [uploadId]
 *             properties:
 *               uploadId:
 *                 type: string
 *     responses:
 *       200:
 *         description: Upload confirmed
 *       404:
 *         description: Upload row not found
 *       403:
 *         description: Upload belongs to another organization
 *       409:
 *         description: Upload not in state "pending", S3 object missing, or the install doesn't offer file uploads (`CONNECTOR_TYPE_NOT_OFFERED`)
 */
fileUploadsRouter.post(
  "/confirm",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const organizationId = req.application?.metadata.organizationId as string;
      const parsed = FileUploadConfirmRequestBodySchema.safeParse(req.body);
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.FILE_UPLOAD_PARSE_INVALID_PAYLOAD,
            "Invalid confirm body",
            parsed.error
          )
        );
      }
      // #685: only the uploader may confirm it.
      await FileUploadAccessService.assertOwnUploads(
        req.application!.metadata,
        [parsed.data.uploadId]
      );
      await ConnectorTypePolicy.assertSlugActive("file-upload");
      const payload = await FileUploadSessionService.confirm(
        organizationId,
        parsed.data.uploadId
      );
      return HttpService.success<FileUploadConfirmResponsePayload>(
        res,
        payload
      );
    } catch (err) {
      return next(
        err instanceof ApiError
          ? err
          : new ApiError(
              500,
              ApiCode.FILE_UPLOAD_PARSE_FAILED,
              err instanceof Error ? err.message : "Confirm failed"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/file-uploads/parse:
 *   post:
 *     tags: [File Uploads]
 *     summary: Enqueue async parse of one or more uploads, return jobId for SSE tracking
 *     description: |
 *       Validates upload ownership and status synchronously, then enqueues a
 *       `file_upload_parse` job on the shared async-jobs queue. Returns 202
 *       with `{ uploadSessionId, jobId, status: "pending" }`; the client awaits
 *       parse completion via `GET /api/sse/jobs/{jobId}/events`. The terminal
 *       SSE event carries the inline-preview payload
 *       (`FileUploadParseJobResult`): `{ uploadSessionId, sheets, sliced? }`.
 *       Sheets whose cell count exceeds `FILE_UPLOAD_INLINE_CELLS_MAX` come
 *       back with `cells: []` and the top-level `sliced: true` flag set —
 *       clients fetch those sheets via `/api/file-uploads/sheet-slice`.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       403:
 *         description: The caller lacks permission on this object or it isn't theirs (#685)
 *       202:
 *         description: Job enqueued; client tracks completion via SSE.
 *       409:
 *         description: The install doesn't offer file uploads (`CONNECTOR_TYPE_NOT_OFFERED`, #1276)
 */
fileUploadsRouter.post(
  "/parse",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const organizationId = req.application?.metadata.organizationId as string;
      const userId = req.application?.metadata.userId as string;
      const parsed = FileUploadParseSessionRequestBodySchema.safeParse(
        req.body
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.FILE_UPLOAD_PARSE_INVALID_PAYLOAD,
            "Invalid parse-session body",
            parsed.error
          )
        );
      }
      // #685: only the uploader may parse (and so read) their uploads.
      await FileUploadAccessService.assertOwnUploads(
        req.application!.metadata,
        parsed.data.uploadIds
      );
      await ConnectorTypePolicy.assertSlugActive("file-upload");
      const payload = await FileUploadSessionService.parseSession(
        organizationId,
        userId,
        parsed.data.uploadIds
      );
      return HttpService.success<FileUploadParseSessionResponsePayload>(
        res,
        payload,
        202
      );
    } catch (err) {
      return next(
        err instanceof ApiError
          ? err
          : new ApiError(
              500,
              ApiCode.FILE_UPLOAD_PARSE_FAILED,
              err instanceof Error ? err.message : "Parse session failed"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/file-uploads/sheet-slice:
 *   get:
 *     tags: [File Uploads]
 *     summary: Fetch a cell rectangle from a parsed workbook
 *     description: |
 *       Serves slices for sheets that came back with `sliced: true` from
 *       `/parse-session`. Coordinates clamp to the sheet's dimensions; the
 *       rectangle's cell count must be ≤ `FILE_UPLOAD_SLICE_CELLS_MAX`.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: uploadSessionId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: sheetId
 *         required: true
 *         schema: { type: string }
 *       - in: query
 *         name: rowStart
 *         required: true
 *         schema: { type: integer, minimum: 0 }
 *       - in: query
 *         name: rowEnd
 *         required: true
 *         schema: { type: integer, minimum: 0 }
 *       - in: query
 *         name: colStart
 *         required: true
 *         schema: { type: integer, minimum: 0 }
 *       - in: query
 *         name: colEnd
 *         required: true
 *         schema: { type: integer, minimum: 0 }
 *     responses:
 *       200:
 *         description: The requested cell rectangle, clamped to the sheet
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/SheetSliceResponse'
 *       400:
 *         description: Malformed or missing query params (`FILE_UPLOAD_PARSE_INVALID_PAYLOAD`)
 *       404:
 *         description: >
 *           No cached session for this id, or it belongs to another organization
 *           (`FILE_UPLOAD_SESSION_NOT_FOUND`), or the rectangle falls outside the
 *           sheet (`FILE_UPLOAD_SLICE_OUT_OF_BOUNDS`)
 *       500:
 *         description: Slice read failed (`FILE_UPLOAD_PARSE_FAILED`)
 */
fileUploadsRouter.get(
  "/sheet-slice",
  getApplicationMetadata,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const organizationId = req.application?.metadata.organizationId as string;
      const parsed = FileUploadSheetSliceRequestQuerySchema.safeParse(
        req.query
      );
      if (!parsed.success) {
        return next(
          invalidPayload(
            ApiCode.FILE_UPLOAD_PARSE_INVALID_QUERY,
            "Invalid sheet-slice query",
            parsed.error
          )
        );
      }
      // #692: an upload is its uploader's own (#685), as parse/confirm and
      // the layout-plan routes already enforce. Org scope alone let any
      // member, or the session's cache surviving its rows, read the cells.
      await FileUploadAccessService.assertOwnUploadSession(
        req.application!.metadata,
        parsed.data.uploadSessionId
      );
      const payload = await FileUploadSessionService.sheetSlice(
        organizationId,
        parsed.data
      );
      return HttpService.success<FileUploadSheetSliceResponsePayload>(
        res,
        payload
      );
    } catch (err) {
      return next(
        err instanceof ApiError
          ? err
          : new ApiError(
              500,
              ApiCode.FILE_UPLOAD_PARSE_FAILED,
              err instanceof Error ? err.message : "Slice failed"
            )
      );
    }
  }
);
