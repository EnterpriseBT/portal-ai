/**
 * `parseSession` (the route) and `runParseSession` (the worker) refuse the same
 * uploads the same way, before either does any work.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockFindById = jest.fn<(id: string) => Promise<unknown>>();
const mockCreateJob = jest.fn<(...a: unknown[]) => Promise<{ id: string }>>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: { repository: { fileUploads: { findById: mockFindById } } },
}));
jest.unstable_mockModule("../../services/jobs.service.js", () => ({
  JobsService: { create: mockCreateJob },
}));

const { FileUploadSessionService } =
  await import("../../services/file-upload-session.service.js");

const upload = (over: Record<string, unknown> = {}) => ({
  id: "u1",
  organizationId: "org-1",
  status: "uploaded",
  ...over,
});

beforeEach(() => {
  mockFindById.mockReset();
  mockCreateJob.mockReset().mockResolvedValue({ id: "job-1" });
});

describe.each([
  [
    "parseSession",
    (ids: string[]) =>
      FileUploadSessionService.parseSession("org-1", "user-1", ids),
  ],
  [
    "runParseSession",
    (ids: string[]) =>
      FileUploadSessionService.runParseSession("org-1", "session-1", ids),
  ],
])("%s refuses", (_name, run) => {
  it("an empty list", async () => {
    await expect(run([])).rejects.toMatchObject({
      status: 400,
      code: "FILE_UPLOAD_PARSE_INVALID_PAYLOAD",
    });
  });

  it("a missing upload, naming it", async () => {
    mockFindById.mockResolvedValue(undefined);
    await expect(run(["u1"])).rejects.toMatchObject({
      status: 404,
      code: "FILE_UPLOAD_NOT_FOUND",
      message: "Upload u1 not found",
    });
  });

  it("another org's upload, exactly as a missing one (#743)", async () => {
    mockFindById.mockResolvedValue(upload({ organizationId: "org-2" }));
    await expect(run(["u1"])).rejects.toMatchObject({
      status: 404,
      code: "FILE_UPLOAD_NOT_FOUND",
      message: "Upload u1 not found",
    });
  });

  it("an upload that hasn't finished", async () => {
    mockFindById.mockResolvedValue(upload({ status: "pending" }));
    await expect(run(["u1"])).rejects.toMatchObject({
      status: 409,
      code: "FILE_UPLOAD_INVALID_STATE",
      message: 'Upload u1 is in status "pending"; must be "uploaded" to parse',
    });
    expect(mockCreateJob).not.toHaveBeenCalled();
  });
});

describe("parseSession", () => {
  it.each(["uploaded", "parsed"])("enqueues a %s upload", async (status) => {
    mockFindById.mockResolvedValue(upload({ status }));
    await expect(
      FileUploadSessionService.parseSession("org-1", "user-1", ["u1"])
    ).resolves.toMatchObject({ jobId: "job-1", status: "pending" });
  });
});
