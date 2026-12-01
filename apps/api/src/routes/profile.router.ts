import { Router, Response, NextFunction } from "express";
import { createLogger } from "../utils/logger.util.js";
import { Auth0Service } from "../services/auth0.service.js";
import { tokenIssuer } from "../utils/token-issuer.util.js";
import { HttpService, ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import {
  AcknowledgeReleaseNotesBodySchema,
  type AcknowledgeReleaseNotesResponse,
  type ReleaseNotesStateResponse,
  Auth0UserProfileGetResponse,
  Auth0UserProfileSchema,
} from "@portalai/core/contracts";
import { usersRepo } from "../db/repositories/users.repository.js";
import { ReleaseNotesService } from "../services/release-notes.service.js";
import { invalidPayload } from "../utils/zod-issue.util.js";

import type { Request } from "../types/request.js";

const logger = createLogger({ module: "profile" });

export const profileRouter = Router();

/**
 * Validation middleware — ensures the Authorization header contains a Bearer token.
 */
function validateProfileRequest(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  if (!Auth0Service.hasAccessToken(req.headers.authorization)) {
    return next(
      new ApiError(
        401,
        ApiCode.PROFILE_MISSING_TOKEN,
        "Missing or malformed access token"
      )
    );
  }
  next();
}

/**
 * @openapi
 * /api/profile:
 *   get:
 *     tags:
 *       - Profile
 *     summary: Get authenticated user profile
 *     description: Returns the authenticated user's complete profile information from Auth0, including name, email, picture, and other profile details
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User profile retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/UserProfile'
 *       401:
 *         description: Unauthorized - Invalid or missing JWT token
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Internal server error - Failed to fetch user profile
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
profileRouter.get(
  "/",
  validateProfileRequest,
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      logger.info({ userId: req.auth?.payload.sub }, "GET /api/profile called");

      const accessToken = Auth0Service.getAccessToken(
        req.headers.authorization
      );
      const profile = await Auth0Service.getAuth0UserProfile(
        accessToken,
        tokenIssuer(req)
      ).catch((error) => {
        if (error instanceof ApiError) throw error;
        throw new ApiError(
          500,
          ApiCode.PROFILE_FETCH_FAILED,
          error instanceof Error
            ? error.message
            : "Failed to fetch profile from Auth0"
        );
      });
      const validatedProfile = Auth0UserProfileSchema.safeParse(profile);
      if (!validatedProfile.success) {
        return next(
          new ApiError(
            500,
            ApiCode.PROFILE_INVALID_RESPONSE,
            "Malformed profile response from Auth0"
          )
        );
      }

      logger.info(
        { userId: validatedProfile.data.sub },
        "User retrieved their profile information"
      );

      const user = await usersRepo
        .findByAuth0Id(validatedProfile.data.sub)
        .catch((error) => {
          if (error instanceof ApiError) throw error;
          throw new ApiError(
            500,
            ApiCode.PROFILE_USER_NOT_FOUND,
            error instanceof Error
              ? error.message
              : "Failed to fetch user from database"
          );
        });

      return HttpService.success<Auth0UserProfileGetResponse>(res, {
        profile: validatedProfile.data,
        lastLogin: user?.lastLogin ?? null,
        // #176: the DB user id — clients compare it to
        // `organization.ownerUserId` for owner-only billing affordances.
        userId: user?.id ?? null,
      });
    } catch (error) {
      logger.error({ error }, "Failed to fetch user profile");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PROFILE_FETCH_FAILED,
              error instanceof Error
                ? error.message
                : "Failed to fetch user profile"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/profile/release-notes:
 *   get:
 *     tags:
 *       - Profile
 *     summary: Get the caller's release-notes state
 *     description: >-
 *       What the "new release notes" notice compares against (#1128):
 *       when the caller's user row was created and the newest release whose
 *       notes they've seen. Read from the caller's own user row, resolved
 *       from the bearer token, with no call to the identity provider, so the
 *       app can read it on every page. Both fields are null until the row
 *       exists.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: The caller's release-notes state
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/ReleaseNotesStateResponse'
 *       401:
 *         description: No authenticated subject (PROFILE_MISSING_TOKEN)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
profileRouter.get(
  "/release-notes",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth0Id = req.auth?.payload.sub;
      if (!auth0Id) {
        throw new ApiError(
          401,
          ApiCode.PROFILE_MISSING_TOKEN,
          "Missing authentication subject"
        );
      }
      const user = await usersRepo.findByAuth0Id(auth0Id);
      return HttpService.success<ReleaseNotesStateResponse>(res, {
        created: user?.created ?? null,
        releaseNotesSeenVersion: user?.releaseNotesSeenVersion ?? null,
      });
    } catch (error) {
      logger.error({ error }, "Failed to read release-notes state");
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PROFILE_FETCH_FAILED,
              "Failed to read the release-notes state"
            )
      );
    }
  }
);

/**
 * @openapi
 * /api/profile/release-notes-seen:
 *   put:
 *     tags:
 *       - Profile
 *     summary: Acknowledge release notes
 *     description: >-
 *       Records that the caller has seen the release notes up to `version`
 *       (#1128), so the app stops announcing it. The mark only rises: an
 *       older version leaves it unchanged and returns the stored one. The
 *       caller's own user row is resolved from the bearer token.
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/AcknowledgeReleaseNotesBody'
 *     responses:
 *       200:
 *         description: The caller's release-notes mark after the call
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 success:
 *                   type: boolean
 *                   example: true
 *                 payload:
 *                   $ref: '#/components/schemas/AcknowledgeReleaseNotesResponse'
 *       400:
 *         description: >-
 *           Invalid body (PROFILE_INVALID_PAYLOAD), or a version with no
 *           release notes (PROFILE_RELEASE_UNKNOWN)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       401:
 *         description: No authenticated subject (PROFILE_MISSING_TOKEN)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       404:
 *         description: The caller has no user row yet (PROFILE_USER_NOT_FOUND)
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 *       500:
 *         description: Internal server error
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/ApiErrorResponse'
 */
profileRouter.put(
  "/release-notes-seen",
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const auth0Id = req.auth?.payload.sub;
      if (!auth0Id) {
        throw new ApiError(
          401,
          ApiCode.PROFILE_MISSING_TOKEN,
          "Missing authentication subject"
        );
      }
      const body = AcknowledgeReleaseNotesBodySchema.safeParse(req.body);
      if (!body.success) {
        throw invalidPayload(
          ApiCode.PROFILE_INVALID_PAYLOAD,
          "Invalid release-notes acknowledgement payload",
          body.error
        );
      }
      const { version } = body.data;
      if (!ReleaseNotesService.isKnownVersion(version)) {
        throw new ApiError(
          400,
          ApiCode.PROFILE_RELEASE_UNKNOWN,
          `No release notes exist for version ${version}.`
        );
      }
      const user = await usersRepo.findByAuth0Id(auth0Id);
      if (!user) {
        throw new ApiError(
          404,
          ApiCode.PROFILE_USER_NOT_FOUND,
          "No user record exists for the caller yet."
        );
      }
      const releaseNotesSeenVersion = await usersRepo.raiseReleaseNotesSeen(
        user.id,
        version
      );
      logger.info(
        { userId: user.id, version, releaseNotesSeenVersion },
        "Release notes acknowledged"
      );
      return HttpService.success<AcknowledgeReleaseNotesResponse>(res, {
        releaseNotesSeenVersion,
      });
    } catch (error) {
      // A refusal (bad body, unknown version mid-deploy, no user row) is the
      // client's, so it's a warning; only an unexpected failure is an error.
      if (error instanceof ApiError && (error.status ?? 500) < 500) {
        logger.warn(
          { code: error.code, status: error.status },
          "Release-notes acknowledgement refused"
        );
      } else {
        logger.error({ error }, "Failed to acknowledge release notes");
      }
      return next(
        error instanceof ApiError
          ? error
          : new ApiError(
              500,
              ApiCode.PROFILE_RELEASE_ACK_FAILED,
              "Failed to record the release-notes acknowledgement"
            )
      );
    }
  }
);
