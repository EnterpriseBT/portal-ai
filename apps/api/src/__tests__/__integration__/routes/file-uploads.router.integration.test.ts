import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  beforeEach,
  afterEach,
} from "@jest/globals";
import { Readable } from "node:stream";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { environment } from "../../../environment.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";
import { buildMultiSheetXlsx } from "../../utils/xlsx-fixtures.util.js";

const AUTH0_ID = "auth0|file-uploads-streaming";

beforeAll(() => {
  environment.UPLOAD_S3_BUCKET = "test-bucket";
  environment.UPLOAD_S3_REGION = "us-east-1";
  environment.UPLOAD_S3_PREFIX = "uploads";
  environment.UPLOAD_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
  environment.UPLOAD_MAX_FILES_PER_SESSION = 5;
  environment.UPLOAD_ALLOWED_EXTENSIONS = [".csv", ".tsv", ".xlsx", ".xls"];
  environment.FILE_UPLOAD_INLINE_CELLS_MAX = 1_000_000;
  environment.FILE_UPLOAD_SLICE_CELLS_MAX = 50_000;
});

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: AUTH0_ID } } as never;
    next();
  },
}));

jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

// Mock S3Service: in-memory bucket keyed by s3Key.
const s3Bucket = new Map<string, Buffer>();

jest.unstable_mockModule("../../../services/s3.service.js", () => ({
  S3Service: {
    createPresignedPutUrl: jest.fn(
      async (s3Key: string) =>
        `https://s3.test.example/${encodeURIComponent(s3Key)}`
    ),
    getObjectStream: jest.fn(async (s3Key: string) => {
      const buf = s3Bucket.get(s3Key);
      if (!buf) {
        const err = new Error("NotFound");
        (err as unknown as { name: string }).name = "NotFound";
        throw err;
      }
      return { stream: Readable.from(buf), contentLength: buf.length };
    }),
    headObject: jest.fn(async (s3Key: string) => {
      const buf = s3Bucket.get(s3Key);
      if (!buf) return null;
      return { contentLength: buf.length, contentType: "text/csv" };
    }),
    deleteObject: jest.fn(async (s3Key: string) => {
      s3Bucket.delete(s3Key);
    }),
  },
}));

// In-memory Redis shim — supports the methods the chunked workbook cache
// exercises (set/get/mget/del/scanStream) so file-upload's Phase-2 cache
// layout works without a live Redis.
const redisStore = new Map<string, string>();
jest.unstable_mockModule("../../../utils/redis.util.js", () => ({
  getRedisClient: () => ({
    set: async (
      key: string,
      value: string,
      _ex?: string,
      _ttl?: number
    ): Promise<"OK"> => {
      redisStore.set(key, value);
      return "OK";
    },
    get: async (key: string): Promise<string | null> =>
      redisStore.get(key) ?? null,
    mget: async (...keys: string[]): Promise<(string | null)[]> =>
      keys.map((k) => redisStore.get(k) ?? null),
    del: async (...keys: string[]): Promise<number> => {
      let n = 0;
      for (const k of keys) if (redisStore.delete(k)) n++;
      return n;
    },
    scanStream({ match }: { match: string }) {
      const re = new RegExp(
        "^" +
          match
            .split("*")
            .map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
            .join(".*") +
          "$"
      );
      const matched = [...redisStore.keys()].filter((k) => re.test(k));
      return (async function* () {
        if (matched.length > 0) yield matched;
      })();
    },
  }),
  closeRedis: async () => undefined,
}));

// Mock the BullMQ queue to a no-op `add` so `JobsService.create` returns a
// pending job row without touching real Redis. Tests that need the actual
// parse work to happen drive `FileUploadSessionService.runParseSession`
// directly — same code path the worker would take.
const mockJobsQueue = {
  add: jest.fn(async () => ({ id: "bull-mock" })),
  getJob: jest.fn(),
};
jest.unstable_mockModule("../../../queues/jobs.queue.js", () => ({
  JOBS_QUEUE_NAME: "async-jobs",
  BULK_JOBS_QUEUE_NAME: "bulk-jobs",
  getJobsQueue: () => mockJobsQueue,
  queueFor: () => mockJobsQueue,
  findQueuedJob: (id: string) => mockJobsQueue.getJob(id),
  closeJobsQueue: jest.fn(),
}));

const { app } = await import("../../../app.js");
const { FileUploadSessionService } =
  await import("../../../services/file-upload-session.service.js");
const { DbService } = await import("../../../services/db.service.js");

describe("File uploads streaming router", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let organizationId: string;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db as ReturnType<typeof drizzle>);
    s3Bucket.clear();
    redisStore.clear();
    const seed = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    organizationId = seed.organizationId;
  });

  afterEach(async () => {
    await connection.end();
  });

  async function presign(
    files: Array<{ fileName: string; sizeBytes: number; contentType?: string }>
  ) {
    return request(app)
      .post("/api/file-uploads/presign")
      .set("Authorization", "Bearer test-token")
      .send({
        files: files.map((f) => ({
          fileName: f.fileName,
          contentType: f.contentType ?? "text/csv",
          sizeBytes: f.sizeBytes,
        })),
      });
  }

  function simulatePut(s3Key: string, bytes: Buffer) {
    s3Bucket.set(s3Key, bytes);
  }

  describe("POST /api/file-uploads/presign", () => {
    it("mints one presigned URL + file_uploads row per file", async () => {
      const res = await presign([
        { fileName: "a.csv", sizeBytes: 100 },
        { fileName: "b.csv", sizeBytes: 200 },
      ]);
      expect(res.status).toBe(200);
      expect(res.body.payload.uploads).toHaveLength(2);
      const { uploads } = res.body.payload;
      expect(uploads[0]).toMatchObject({
        uploadId: expect.any(String),
        putUrl: expect.stringContaining("https://"),
        s3Key: expect.stringContaining(organizationId),
      });
      const rows = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.fileUploads);
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.status === "pending")).toBe(true);
    });

    it("rejects unsupported extensions", async () => {
      const res = await presign([
        {
          fileName: "notes.pdf",
          sizeBytes: 100,
          contentType: "application/pdf",
        },
      ]);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_PARSE_UNSUPPORTED);
    });

    it("rejects oversize files", async () => {
      const res = await presign([
        {
          fileName: "big.csv",
          sizeBytes: environment.UPLOAD_MAX_FILE_SIZE_BYTES + 1,
        },
      ]);
      expect(res.status).toBe(413);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_PARSE_TOO_LARGE);
    });

    it("#745: a malformed body names the field", async () => {
      const res = await presign([]);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_PARSE_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/^Invalid presign body: files: /);
      expect(res.body.details.issues[0].path).toEqual(["files"]);
    });

    it("rejects too many files per session", async () => {
      const files = Array.from({ length: 10 }, (_, i) => ({
        fileName: `file-${i}.csv`,
        sizeBytes: 10,
      }));
      const res = await presign(files);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_TOO_MANY_FILES);
    });
  });

  describe("POST /api/file-uploads/confirm", () => {
    it("returns 409 when the S3 object is missing", async () => {
      const { body: presignBody } = await presign([
        { fileName: "a.csv", sizeBytes: 50 },
      ]);
      const { uploadId } = presignBody.payload.uploads[0];
      const res = await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_S3_NOT_PRESENT);
    });

    it("transitions pending → uploaded on a real PUT", async () => {
      const { body: presignBody } = await presign([
        { fileName: "a.csv", sizeBytes: 50 },
      ]);
      const { uploadId, s3Key } = presignBody.payload.uploads[0];
      simulatePut(s3Key, Buffer.from("Name,Email\nAlice,a@x.com\n"));

      const res = await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId });
      expect(res.status).toBe(200);
      expect(res.body.payload.status).toBe("uploaded");

      const [row] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.fileUploads)
        .where(eq(schema.fileUploads.id, uploadId));
      expect(row.status).toBe("uploaded");
    });

    it("#745: a malformed body names the field", async () => {
      const res = await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId: "" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_PARSE_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/^Invalid confirm body: uploadId: /);
      expect(res.body.details.issues[0].path).toEqual(["uploadId"]);
    });

    it("returns 404 for an unknown uploadId", async () => {
      const res = await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId: "u_does_not_exist" });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_NOT_FOUND);
    });

    // #743: another org's upload is absent (404), the same as an unknown id,
    // never a 403 that confirms it exists.
    it("returns the unknown-id 404 for another organization's upload", async () => {
      const other = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        "auth0|other-org-uploader"
      );
      const uploadId = `u_${Date.now()}`;
      const now = Date.now();
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.fileUploads)
        .values({
          id: uploadId,
          organizationId: other.organizationId,
          filename: "data.csv",
          contentType: "text/csv",
          sizeBytes: 10,
          s3Key: `uploads/${uploadId}`,
          status: "pending",
          uploadSessionId: null,
          created: now,
          createdBy: other.userId,
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      const res = await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId });
      const unknown = await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId: "u_does_not_exist" });
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_NOT_FOUND);
      expect(res.body).toEqual(unknown.body);
    });
  });

  describe("POST /api/file-uploads/parse", () => {
    it("#745: a malformed body names the field", async () => {
      const res = await request(app)
        .post("/api/file-uploads/parse")
        .set("Authorization", "Bearer test-token")
        .send({ uploadIds: [] });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_PARSE_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(
        /^Invalid parse-session body: uploadIds: /
      );
      expect(res.body.details.issues[0].path).toEqual(["uploadIds"]);
    });

    async function uploadAndConfirm(
      files: Array<{ fileName: string; bytes: Buffer; contentType?: string }>
    ): Promise<string[]> {
      const { body: presignBody } = await presign(
        files.map((f) => ({
          fileName: f.fileName,
          sizeBytes: f.bytes.length,
          contentType: f.contentType,
        }))
      );
      const ids: string[] = [];
      for (let i = 0; i < files.length; i++) {
        const { uploadId, s3Key } = presignBody.payload.uploads[i];
        simulatePut(s3Key, files[i].bytes);
        await request(app)
          .post("/api/file-uploads/confirm")
          .set("Authorization", "Bearer test-token")
          .send({ uploadId });
        ids.push(uploadId);
      }
      return ids;
    }

    /**
     * Drive the parse work the worker would normally pick up off the queue.
     * The route's 202 response carries `{ uploadSessionId, jobId }`; the
     * actual work is the same `runParseSession` call the processor makes.
     * Returning the result lets each test assert against the exact payload
     * the SSE terminal event would carry.
     */
    async function runParseInline(
      uploadIds: string[],
      sessionIdOverride?: string
    ) {
      const uploadSessionId = sessionIdOverride ?? generateId();
      const result = await FileUploadSessionService.runParseSession(
        organizationId,
        uploadSessionId,
        uploadIds
      );
      return result;
    }

    // #1198: the bucket's lifecycle rule expires a current object after 7
    // days. A session that outlives its object gets the upload-missing
    // error, not a raw S3 failure.
    it("an upload whose file is gone fails as FILE_UPLOAD_S3_NOT_PRESENT", async () => {
      const [uploadId] = await uploadAndConfirm([
        { fileName: "gone.csv", bytes: Buffer.from("h\nv\n") },
      ]);
      const row = await DbService.repository.fileUploads.findById(uploadId!);
      s3Bucket.delete(row!.s3Key);
      const err = await runParseInline([uploadId!]).catch((e: unknown) => e);
      expect(err).toMatchObject({
        status: 409,
        code: ApiCode.FILE_UPLOAD_S3_NOT_PRESENT,
      });
    });

    // #1458: a file with no data used to parse into a 0x0 sheet, leaving the
    // region step blank. The parse refuses it, naming the file.
    describe("#1458: a file with no data", () => {
      const XLSX_TYPE =
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

      async function refusal(uploadIds: string[]) {
        const uploadSessionId = generateId();
        const err = await runParseInline(uploadIds, uploadSessionId).catch(
          (e: unknown) => e
        );
        // The failed session's cache is deleted in the background.
        await new Promise((resolve) => setImmediate(resolve));
        const left = [...redisStore.keys()].filter((k) =>
          k.startsWith(`upload-session:${uploadSessionId}:`)
        );
        return { err, left };
      }

      it("refuses a zero-byte CSV by name and deletes the session's cache", async () => {
        const uploadIds = await uploadAndConfirm([
          { fileName: "template.csv", bytes: Buffer.alloc(0) },
        ]);
        const { err, left } = await refusal(uploadIds);
        expect(err).toMatchObject({
          status: 400,
          code: ApiCode.FILE_UPLOAD_PARSE_EMPTY,
          message:
            '"template.csv" has no data. Add rows to it, or upload a different file.',
        });
        expect(left).toEqual([]);
        const row = await DbService.repository.fileUploads.findById(
          uploadIds[0]!
        );
        expect(row?.status).toBe("uploaded");
      });

      it("refuses CSVs of blank lines, naming each", async () => {
        const uploadIds = await uploadAndConfirm([
          { fileName: "unix.csv", bytes: Buffer.from("\n\n\n") },
          { fileName: "windows.csv", bytes: Buffer.from("\r\n\r\n\r\n") },
        ]);
        const { err } = await refusal(uploadIds);
        expect(err).toMatchObject({
          code: ApiCode.FILE_UPLOAD_PARSE_EMPTY,
          message:
            '"unix.csv", "windows.csv" have no data. Add rows to them, or upload different files.',
        });
      });

      it("names the refused files in the error's details", async () => {
        const uploadIds = await uploadAndConfirm([
          { fileName: 'say "hi".csv', bytes: Buffer.alloc(0) },
          { fileName: "contacts.csv", bytes: Buffer.from("Name\nAlice\n") },
          { fileName: "blank.csv", bytes: Buffer.from("\n\n") },
        ]);
        const { err } = await refusal(uploadIds);
        expect(err).toMatchObject({
          code: ApiCode.FILE_UPLOAD_PARSE_EMPTY,
          details: { fileNames: ['say "hi".csv', "blank.csv"] },
        });
      });

      it("refuses a CSV holding only a byte-order mark", async () => {
        const uploadIds = await uploadAndConfirm([
          { fileName: "bom.csv", bytes: Buffer.from([0xef, 0xbb, 0xbf]) },
        ]);
        const { err } = await refusal(uploadIds);
        expect(err).toMatchObject({
          code: ApiCode.FILE_UPLOAD_PARSE_EMPTY,
          message:
            '"bom.csv" has no data. Add rows to it, or upload a different file.',
        });
      });

      it("refuses a CSV holding only a UTF-16 byte-order mark", async () => {
        const uploadIds = await uploadAndConfirm([
          { fileName: "utf16.csv", bytes: Buffer.from([0xff, 0xfe]) },
        ]);
        const { err } = await refusal(uploadIds);
        expect(err).toMatchObject({
          code: ApiCode.FILE_UPLOAD_PARSE_EMPTY,
          message:
            '"utf16.csv" has no data. Add rows to it, or upload a different file.',
        });
      });

      it("refuses a session with one empty file, naming only that file", async () => {
        const uploadIds = await uploadAndConfirm([
          { fileName: "contacts.csv", bytes: Buffer.from("Name\nAlice\n") },
          { fileName: "empty.csv", bytes: Buffer.alloc(0) },
        ]);
        const { err } = await refusal(uploadIds);
        expect(err).toMatchObject({
          code: ApiCode.FILE_UPLOAD_PARSE_EMPTY,
          message:
            '"empty.csv" has no data. Add rows to it, or upload a different file.',
        });
      });

      it("refuses an XLSX whose sheets are all empty", async () => {
        const uploadIds = await uploadAndConfirm([
          {
            fileName: "book.xlsx",
            bytes: await buildMultiSheetXlsx({ One: [], Two: [] }),
            contentType: XLSX_TYPE,
          },
        ]);
        const { err } = await refusal(uploadIds);
        expect(err).toMatchObject({
          code: ApiCode.FILE_UPLOAD_PARSE_EMPTY,
          message:
            '"book.xlsx" has no data. Add rows to it, or upload a different file.',
        });
      });

      it("parses an XLSX with one empty tab, keeping the tab", async () => {
        const uploadIds = await uploadAndConfirm([
          {
            fileName: "book.xlsx",
            bytes: await buildMultiSheetXlsx({
              Contacts: [["Name"], ["Alice"]],
              Notes: [],
            }),
            contentType: XLSX_TYPE,
          },
        ]);
        const result = await runParseInline(uploadIds);
        expect(result.sheets.map((s) => s.name)).toEqual(["Contacts", "Notes"]);
      });
    });

    it("returns 202 with { uploadSessionId, jobId, status: pending } and persists a pending job", async () => {
      const uploadIds = await uploadAndConfirm([
        { fileName: "a.csv", bytes: Buffer.from("h\nv\n") },
      ]);
      const res = await request(app)
        .post("/api/file-uploads/parse")
        .set("Authorization", "Bearer test-token")
        .send({ uploadIds });
      expect(res.status).toBe(202);
      expect(res.body.payload).toEqual({
        uploadSessionId: expect.any(String),
        jobId: expect.any(String),
        status: "pending",
      });

      const jobs = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.jobs)
        .where(eq(schema.jobs.id, res.body.payload.jobId));
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.type).toBe("file_upload_parse");
      expect(jobs[0]?.status).toBe("pending");
      expect(jobs[0]?.metadata).toMatchObject({
        organizationId,
        uploadSessionId: res.body.payload.uploadSessionId,
        uploadIds,
      });
    });

    it("merges multi-CSV uploads into one workbook with preview cells inline", async () => {
      const uploadIds = await uploadAndConfirm([
        {
          fileName: "contacts.csv",
          bytes: Buffer.from("Name,Email\nAlice,a@x.com\n"),
        },
        {
          fileName: "orders.csv",
          bytes: Buffer.from("OrderId,Total\no-1,42\n"),
        },
      ]);
      const result = await runParseInline(uploadIds);
      expect(result.uploadSessionId).toBeDefined();
      expect(result.sheets).toHaveLength(2);
      expect(result.sheets.map((s) => s.name)).toEqual(["contacts", "orders"]);
      expect(result.sliced).toBeUndefined();
      const contacts = result.sheets[0]!;
      expect(contacts.cells[0]).toEqual(["Name", "Email"]);
      expect(contacts.cells[1]).toEqual(["Alice", "a@x.com"]);
    });

    it("parses multi-sheet XLSX uploads", async () => {
      const xlsxBuf = await buildMultiSheetXlsx({
        Contacts: [
          ["Name", "Email"],
          ["Alice", "a@x.com"],
        ],
        Orders: [
          ["OrderId", "Total"],
          ["o-1", 42],
        ],
      });
      const uploadIds = await uploadAndConfirm([
        {
          fileName: "book.xlsx",
          bytes: xlsxBuf,
          contentType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        },
      ]);
      const result = await runParseInline(uploadIds);
      expect(result.sheets.map((s) => s.name)).toEqual(["Contacts", "Orders"]);
    });

    it("sets sliced=true for sheets over the inline cap", async () => {
      const originalMax = environment.FILE_UPLOAD_INLINE_CELLS_MAX;
      environment.FILE_UPLOAD_INLINE_CELLS_MAX = 10;
      try {
        const bytes = Buffer.from(
          "A,B,C,D,E\n1,2,3,4,5\n6,7,8,9,10\n11,12,13,14,15\n16,17,18,19,20\n"
        );
        const uploadIds = await uploadAndConfirm([
          { fileName: "big.csv", bytes },
        ]);
        const result = await runParseInline(uploadIds);
        expect(result.sliced).toBe(true);
        expect(result.sheets[0]!.cells).toEqual([]);
        expect(result.sheets[0]!.dimensions).toEqual({ rows: 5, cols: 5 });
      } finally {
        environment.FILE_UPLOAD_INLINE_CELLS_MAX = originalMax;
      }
    });

    it("rejects unconfirmed (pending) uploads with 409 (synchronous validation)", async () => {
      const { body: presignBody } = await presign([
        { fileName: "a.csv", sizeBytes: 50 },
      ]);
      const { uploadId } = presignBody.payload.uploads[0];
      const res = await request(app)
        .post("/api/file-uploads/parse")
        .set("Authorization", "Bearer test-token")
        .send({ uploadIds: [uploadId] });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_INVALID_STATE);
    });
  });

  describe("GET /api/file-uploads/sheet-slice", () => {
    /** Drive parse out-of-band the way the worker would, then return the result. */
    async function setupSession(
      bytes: Buffer,
      fileName: string
    ): Promise<{ uploadSessionId: string; sheetId: string }> {
      const { body: presignBody } = await presign([
        { fileName, sizeBytes: bytes.length },
      ]);
      const { uploadId, s3Key } = presignBody.payload.uploads[0];
      simulatePut(s3Key, bytes);
      await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId });
      const result = await FileUploadSessionService.runParseSession(
        organizationId,
        generateId(),
        [uploadId]
      );
      return {
        uploadSessionId: result.uploadSessionId,
        sheetId: result.sheets[0]!.id,
      };
    }

    it("returns a sliced rectangle from the cached workbook", async () => {
      const originalMax = environment.FILE_UPLOAD_INLINE_CELLS_MAX;
      environment.FILE_UPLOAD_INLINE_CELLS_MAX = 10;
      try {
        const { uploadSessionId, sheetId } = await setupSession(
          Buffer.from(
            "A,B,C,D,E\n1,2,3,4,5\n6,7,8,9,10\n11,12,13,14,15\n16,17,18,19,20\n"
          ),
          "big.csv"
        );

        const res = await request(app)
          .get("/api/file-uploads/sheet-slice")
          .query({
            uploadSessionId,
            sheetId,
            rowStart: 1,
            rowEnd: 3,
            colStart: 1,
            colEnd: 4,
          })
          .set("Authorization", "Bearer test-token");
        expect(res.status).toBe(200);
        expect(res.body.payload.cells).toEqual([
          ["2", "3", "4"],
          ["7", "8", "9"],
        ]);
      } finally {
        environment.FILE_UPLOAD_INLINE_CELLS_MAX = originalMax;
      }
    });

    it("#745: a malformed query names the field", async () => {
      const res = await request(app)
        .get("/api/file-uploads/sheet-slice")
        .query({
          uploadSessionId: "session-x",
          sheetId: "sheet-x",
          rowStart: -1,
          rowEnd: 3,
          colStart: 0,
          colEnd: 2,
        })
        .set("Authorization", "Bearer test-token");
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_PARSE_INVALID_QUERY);
      expect(res.body.message).toMatch(
        /^Invalid sheet-slice query: rowStart: /
      );
      expect(res.body.details.issues[0].path).toEqual(["rowStart"]);
    });

    it("rejects slices exceeding the per-request cell cap", async () => {
      const originalMax = environment.FILE_UPLOAD_SLICE_CELLS_MAX;
      environment.FILE_UPLOAD_SLICE_CELLS_MAX = 2;
      try {
        const { uploadSessionId, sheetId } = await setupSession(
          Buffer.from("A,B\n1,2\n3,4\n"),
          "tiny.csv"
        );
        const res = await request(app)
          .get("/api/file-uploads/sheet-slice")
          .query({
            uploadSessionId,
            sheetId,
            rowStart: 0,
            rowEnd: 3,
            colStart: 0,
            colEnd: 2,
          })
          .set("Authorization", "Bearer test-token");
        expect(res.status).toBe(400);
        expect(res.body.code).toBe(ApiCode.FILE_UPLOAD_SLICE_TOO_LARGE);
      } finally {
        environment.FILE_UPLOAD_SLICE_CELLS_MAX = originalMax;
      }
    });
  });

  describe("Layout plans /interpret + /commit with uploadSessionId", () => {
    it("interpret accepts uploadSessionId and resolves the workbook from the cache", async () => {
      const bytes = Buffer.from("Name,Email\nAlice,a@x.com\n");
      const { body: presignBody } = await presign([
        { fileName: "contacts.csv", sizeBytes: bytes.length },
      ]);
      const { uploadId, s3Key } = presignBody.payload.uploads[0];
      simulatePut(s3Key, bytes);
      await request(app)
        .post("/api/file-uploads/confirm")
        .set("Authorization", "Bearer test-token")
        .send({ uploadId });
      const parseResult = await FileUploadSessionService.runParseSession(
        organizationId,
        generateId(),
        [uploadId]
      );
      const { uploadSessionId } = parseResult;

      const interpretRes = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ uploadSessionId, regionHints: [] });
      // The body passed validation and the workbook resolved from the cache:
      // the real parser ran and refused the empty hints. Since #687 that
      // input error answers 400 with its explanation, not a scrubbed 500.
      expect(interpretRes.status).toBe(400);
      expect(interpretRes.body.code).toBe(ApiCode.LAYOUT_PLAN_INTERPRET_FAILED);
      expect(interpretRes.body.message).toMatch(/^UNSUPPORTED_LAYOUT_SHAPE: /);
    });

    it("rejects interpret when uploadSessionId is missing from the body", async () => {
      const res = await request(app)
        .post("/api/layout-plans/interpret")
        .set("Authorization", "Bearer test-token")
        .send({ regionHints: [] });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.LAYOUT_PLAN_INVALID_PAYLOAD);
    });
  });
});
