import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import type { Auth0UserProfile } from "@portalai/core/contracts";

// Mock the auth middleware so the real app can be imported without JWT config
// An `x-test-iss` header stands in for a verified token's `iss` claim (#950).
jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    const iss = req.headers["x-test-iss"];
    if (typeof iss === "string") {
      (req as unknown as { auth: unknown }).auth = {
        payload: { sub: "kc-user", iss },
      };
    }
    next();
  },
}));

// Mock Auth0Service
jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

// Mock usersRepo
jest.unstable_mockModule(
  "../../../db/repositories/users.repository.js",
  () => ({
    usersRepo: {
      findByAuth0Id: jest.fn(),
      raiseReleaseNotesSeen: jest.fn(),
    },
  })
);

// #1128: which versions have notes is core's bundled data, empty until the
// first release compiles; the route asks through this seam.
jest.unstable_mockModule("../../../services/release-notes.service.js", () => ({
  ReleaseNotesService: {
    isKnownVersion: jest.fn(),
  },
}));

const { Auth0Service } = await import("../../../services/auth0.service.js");
const { usersRepo } =
  await import("../../../db/repositories/users.repository.js");
const { app } = await import("../../../app.js");
const { ApiError } = await import("../../../services/http.service.js");
const mockedAuth0Service = Auth0Service as jest.Mocked<typeof Auth0Service>;
const mockedUsersRepo = usersRepo as jest.Mocked<typeof usersRepo>;
const { ReleaseNotesService } =
  await import("../../../services/release-notes.service.js");
const mockedReleaseNotes = ReleaseNotesService as jest.Mocked<
  typeof ReleaseNotesService
>;

const dbUser = (overrides: Record<string, unknown> = {}) => ({
  id: "user-1",
  auth0Id: "kc-user",
  email: "test@example.com",
  name: "Test User",
  picture: null,
  lastLogin: 1706000000000,
  lastLoginSession: null,
  releaseNotesSeenVersion: null,
  created: 1700000000000,
  createdBy: "system",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  ...overrides,
});

const mockProfile: Auth0UserProfile = {
  sub: "auth0|user123",
  name: "Test User",
  email: "test@example.com",
  picture: "https://example.com/avatar.png",
  nickname: "testuser",
  email_verified: true,
  updated_at: "2026-01-01T00:00:00.000Z",
};

describe("Profile Router", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe("GET /api/profile", () => {
    describe("when no authorization header is provided", () => {
      it("should return 401 for missing token", async () => {
        // hasAccessToken returns false when no auth header is present
        mockedAuth0Service.hasAccessToken.mockReturnValue(false);

        const res = await request(app).get("/api/profile");

        expect(res.status).toBe(401);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe(ApiCode.PROFILE_MISSING_TOKEN);
      });
    });

    describe("when authorization header is malformed", () => {
      it("should return 401 for malformed token", async () => {
        mockedAuth0Service.hasAccessToken.mockReturnValue(false);

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "InvalidToken");

        expect(res.status).toBe(401);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe(ApiCode.PROFILE_MISSING_TOKEN);
      });
    });

    describe("when a valid access token is provided", () => {
      beforeEach(() => {
        mockedAuth0Service.hasAccessToken.mockReturnValue(true);
        mockedAuth0Service.getAccessToken.mockReturnValue("valid-token");
      });

      // #950: an OIDC install's token isn't Auth0's; omitting its issuer sent
      // the fetch to https://undefined/userinfo (500 PROFILE_FETCH_FAILED).
      it("fetches the profile from the token's own issuer", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockResolvedValue(mockProfile);
        mockedUsersRepo.findByAuth0Id.mockResolvedValue(undefined);
        const iss = "http://auth.portalai.localhost/realms/portalai";

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token")
          .set("x-test-iss", iss);

        expect(res.status).toBe(200);
        expect(mockedAuth0Service.getAuth0UserProfile).toHaveBeenCalledWith(
          "valid-token",
          iss
        );
      });

      it("should return 200 with the user profile and lastLogin", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockResolvedValue(mockProfile);
        mockedUsersRepo.findByAuth0Id.mockResolvedValue({
          id: "user-1",
          auth0Id: mockProfile.sub,
          email: mockProfile.email ?? null,
          name: mockProfile.name ?? null,
          picture: mockProfile.picture ?? null,
          lastLogin: 1706000000000,
          lastLoginSession: null,
          releaseNotesSeenVersion: null,
          created: Date.now(),
          createdBy: "system",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        });

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token");

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.payload.profile).toEqual(mockProfile);
        expect(res.body.payload.lastLogin).toBe(1706000000000);
      });

      it("should return 200 with lastLogin as null when user is not in the database", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockResolvedValue(mockProfile);
        mockedUsersRepo.findByAuth0Id.mockResolvedValue(undefined);

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token");

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(res.body.payload.profile).toEqual(mockProfile);
        expect(res.body.payload.lastLogin).toBeNull();
      });

      // #916: an enterprise connection's mapped email_verified arrives as a
      // string from /userinfo, which used to fail the schema with a 500.
      it("should return 200 with a boolean when Auth0 sends email_verified as a string", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockResolvedValue({
          ...mockProfile,
          email_verified: "true",
        } as unknown as Auth0UserProfile);
        mockedUsersRepo.findByAuth0Id.mockResolvedValue(undefined);

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token");

        expect(res.status).toBe(200);
        expect(res.body.payload.profile.email_verified).toBe(true);
      });

      it("should return 500 when Auth0 returns a profile without sub", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockResolvedValue({
          sub: "",
        } as Auth0UserProfile);

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token");

        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe(ApiCode.PROFILE_INVALID_RESPONSE);
      });

      it("should return 500 when Auth0 returns null profile", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockResolvedValue(
          null as unknown as Auth0UserProfile
        );

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token");

        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe(ApiCode.PROFILE_INVALID_RESPONSE);
      });

      it("should forward ApiError when Auth0Service throws one", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockRejectedValue(
          new ApiError(
            502,
            ApiCode.AUTH_UPSTREAM_ERROR,
            "Auth0 upstream failure"
          )
        );

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token");

        expect(res.status).toBe(502);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe(ApiCode.AUTH_UPSTREAM_ERROR);
      });

      it("should return 500 for unexpected errors", async () => {
        mockedAuth0Service.getAuth0UserProfile.mockRejectedValue(
          new Error("Network error")
        );

        const res = await request(app)
          .get("/api/profile")
          .set("Authorization", "Bearer valid-token");

        expect(res.status).toBe(500);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe(ApiCode.PROFILE_FETCH_FAILED);
      });
    });
  });

  describe("GET /api/profile/release-notes (#1128)", () => {
    const get = () =>
      request(app)
        .get("/api/profile/release-notes")
        .set("x-test-iss", "https://tenant.example/");

    it("returns the caller's created time and release-notes mark", async () => {
      mockedUsersRepo.findByAuth0Id.mockResolvedValue(
        dbUser({ releaseNotesSeenVersion: "1.3.1" }) as never
      );

      const res = await get();

      expect(res.status).toBe(200);
      expect(res.body.payload).toEqual({
        created: 1700000000000,
        releaseNotesSeenVersion: "1.3.1",
      });
      expect(mockedUsersRepo.findByAuth0Id).toHaveBeenCalledWith("kc-user");
    });

    it("never calls the identity provider", async () => {
      mockedUsersRepo.findByAuth0Id.mockResolvedValue(dbUser() as never);

      await get();

      expect(mockedAuth0Service.getAuth0UserProfile).not.toHaveBeenCalled();
    });

    it("returns nulls when the user row doesn't exist yet", async () => {
      mockedUsersRepo.findByAuth0Id.mockResolvedValue(undefined);

      const res = await get();

      expect(res.status).toBe(200);
      expect(res.body.payload).toEqual({
        created: null,
        releaseNotesSeenVersion: null,
      });
    });

    it("answers 401 with no authenticated subject", async () => {
      const res = await request(app).get("/api/profile/release-notes");

      expect(res.status).toBe(401);
      expect(res.body.code).toBe(ApiCode.PROFILE_MISSING_TOKEN);
    });
  });

  describe("PUT /api/profile/release-notes-seen (#1128)", () => {
    const put = () =>
      request(app)
        .put("/api/profile/release-notes-seen")
        .set("x-test-iss", "https://tenant.example/");

    beforeEach(() => {
      mockedUsersRepo.findByAuth0Id.mockResolvedValue(dbUser() as never);
      mockedReleaseNotes.isKnownVersion.mockReturnValue(true);
      mockedUsersRepo.raiseReleaseNotesSeen.mockResolvedValue("1.4.0");
    });

    it("raises the caller's own mark and returns it", async () => {
      const res = await put().send({ version: "1.4.0" });

      expect(res.status).toBe(200);
      expect(res.body.payload).toEqual({ releaseNotesSeenVersion: "1.4.0" });
      expect(mockedUsersRepo.findByAuth0Id).toHaveBeenCalledWith("kc-user");
      expect(mockedUsersRepo.raiseReleaseNotesSeen).toHaveBeenCalledTimes(1);
      expect(mockedUsersRepo.raiseReleaseNotesSeen).toHaveBeenCalledWith(
        "user-1",
        "1.4.0"
      );
    });

    it("returns the stored mark when the version is older (no lowering)", async () => {
      mockedUsersRepo.raiseReleaseNotesSeen.mockResolvedValue("1.5.0");

      const res = await put().send({ version: "1.4.0" });

      expect(res.status).toBe(200);
      expect(res.body.payload.releaseNotesSeenVersion).toBe("1.5.0");
    });

    it("refuses a version with no release notes", async () => {
      mockedReleaseNotes.isKnownVersion.mockReturnValue(false);

      const res = await put().send({ version: "9.9.9" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.PROFILE_RELEASE_UNKNOWN);
      expect(mockedUsersRepo.raiseReleaseNotesSeen).not.toHaveBeenCalled();
    });

    it.each([
      ["a malformed version", { version: "v1.4" }],
      ["a missing version", {}],
      ["an unknown key", { version: "1.4.0", userId: "someone-else" }],
    ])("refuses %s as an invalid payload", async (_label, body) => {
      const res = await put().send(body);

      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.PROFILE_INVALID_PAYLOAD);
      expect(mockedUsersRepo.raiseReleaseNotesSeen).not.toHaveBeenCalled();
    });

    it("refuses a body that isn't JSON", async () => {
      const res = await put()
        .set("Content-Type", "text/plain")
        .send("version=1.4.0");

      expect(res.status).toBe(415);
    });

    it("answers 404 when the caller has no user row", async () => {
      mockedUsersRepo.findByAuth0Id.mockResolvedValue(undefined);

      const res = await put().send({ version: "1.4.0" });

      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.PROFILE_USER_NOT_FOUND);
    });

    it("answers 401 with no authenticated subject", async () => {
      const res = await request(app)
        .put("/api/profile/release-notes-seen")
        .send({ version: "1.4.0" });

      expect(res.status).toBe(401);
      expect(res.body.code).toBe(ApiCode.PROFILE_MISSING_TOKEN);
    });
  });
});
