import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
} from "@jest/globals";
import crypto from "crypto";
import { environment } from "../../environment.js";
import {
  assertKeyRing,
  CredentialDecryptError,
  encryptCredentials,
  decryptCredentials,
} from "../../utils/crypto.util.js";

// A valid base64-encoded 32-byte key for testing
const TEST_KEY = crypto.randomBytes(32).toString("base64");

let originalKey: string | undefined;

beforeAll(() => {
  originalKey = environment.ENCRYPTION_KEY;
  environment.ENCRYPTION_KEY = TEST_KEY;
});

afterAll(() => {
  environment.ENCRYPTION_KEY = originalKey;
});

// ── Round-trip ──────────────────────────────────────────────────────

describe("encryptCredentials / decryptCredentials", () => {
  it("round-trips a simple object", () => {
    const input = { username: "admin", password: "s3cret" };
    const blob = encryptCredentials(input);
    expect(decryptCredentials(blob)).toEqual(input);
  });

  it("round-trips an empty object", () => {
    const input = {};
    expect(decryptCredentials(encryptCredentials(input))).toEqual(input);
  });

  it("round-trips nested and mixed-type values", () => {
    const input = {
      token: "abc-123",
      nested: { a: 1, b: [true, null, "x"] },
      count: 42,
    };
    expect(decryptCredentials(encryptCredentials(input))).toEqual(input);
  });

  it("produces different ciphertexts for the same plaintext (unique IV)", () => {
    const input = { key: "value" };
    const a = encryptCredentials(input);
    const b = encryptCredentials(input);
    expect(a).not.toBe(b);
  });
});

// ── encryptCredentials ─────────────────────────────────────────────

describe("encryptCredentials", () => {
  it("returns a valid JSON string", () => {
    const blob = encryptCredentials({ a: 1 });
    expect(() => JSON.parse(blob)).not.toThrow();
  });

  it("payload contains iv, authTag, data, and v fields", () => {
    const blob = encryptCredentials({ a: 1 });
    const payload = JSON.parse(blob);
    expect(payload).toHaveProperty("iv");
    expect(payload).toHaveProperty("authTag");
    expect(payload).toHaveProperty("data");
    expect(payload).toHaveProperty("v", 1);
  });

  it("payload fields are base64-encoded strings", () => {
    const blob = encryptCredentials({ a: 1 });
    const { iv, authTag, data } = JSON.parse(blob);
    const b64 = /^[A-Za-z0-9+/]+=*$/;
    expect(iv).toMatch(b64);
    expect(authTag).toMatch(b64);
    expect(data).toMatch(b64);
  });

  it("does not contain plaintext credentials in the blob", () => {
    const secret = "super-secret-token-value";
    const blob = encryptCredentials({ token: secret });
    expect(blob).not.toContain(secret);
  });
});

// ── decryptCredentials ─────────────────────────────────────────────

describe("decryptCredentials", () => {
  it("throws on tampered ciphertext", () => {
    const blob = encryptCredentials({ a: 1 });
    const payload = JSON.parse(blob);
    // Flip a character in the encrypted data
    payload.data =
      payload.data.slice(0, -2) +
      (payload.data.at(-2) === "A" ? "B" : "A") +
      payload.data.at(-1);
    expect(() => decryptCredentials(JSON.stringify(payload))).toThrow();
  });

  it("throws on tampered authTag", () => {
    const blob = encryptCredentials({ a: 1 });
    const payload = JSON.parse(blob);
    payload.authTag = crypto.randomBytes(16).toString("base64");
    expect(() => decryptCredentials(JSON.stringify(payload))).toThrow();
  });

  it("throws on invalid JSON input", () => {
    expect(() => decryptCredentials("not-json")).toThrow();
  });
});

// ── Key validation ─────────────────────────────────────────────────

describe("key validation", () => {
  it("throws when ENCRYPTION_KEY is missing", () => {
    const saved = environment.ENCRYPTION_KEY;
    environment.ENCRYPTION_KEY = undefined;
    try {
      expect(() => encryptCredentials({ a: 1 })).toThrow(
        "ENCRYPTION_KEY is not configured"
      );
    } finally {
      environment.ENCRYPTION_KEY = saved;
    }
  });

  it("throws when ENCRYPTION_KEY decodes to wrong length", () => {
    const saved = environment.ENCRYPTION_KEY;
    environment.ENCRYPTION_KEY = crypto.randomBytes(16).toString("base64");
    try {
      expect(() => encryptCredentials({ a: 1 })).toThrow(
        "must decode to exactly 32 bytes"
      );
    } finally {
      environment.ENCRYPTION_KEY = saved;
    }
  });
});

// ── #1181: AAD and the key ring ────────────────────────────────────

describe("AAD binding (#1181)", () => {
  const AAD = "org:org-1|credential:cred-1";

  it("round-trips with the same AAD", () => {
    const blob = encryptCredentials({ apiKey: "k" }, { aad: AAD });
    expect(JSON.parse(blob).aad).toBe(true);
    expect(decryptCredentials(blob, { aad: AAD })).toEqual({ apiKey: "k" });
  });

  it("refuses a different AAD, as for a row copied to another org", () => {
    const blob = encryptCredentials({ apiKey: "k" }, { aad: AAD });
    expect(() =>
      decryptCredentials(blob, { aad: "org:org-2|credential:cred-1" })
    ).toThrow(expect.objectContaining({ reason: "aad_mismatch" }));
    // Without the AAD at all.
    expect(() => decryptCredentials(blob)).toThrow(
      expect.objectContaining({ reason: "aad_mismatch" })
    );
  });

  it("refuses a blob without AAD when the caller requires one", () => {
    const blob = encryptCredentials({ apiKey: "k" });
    expect(() => decryptCredentials(blob, { aad: AAD })).toThrow(
      CredentialDecryptError
    );
  });

  it("still decrypts a v1 blob written before #1181 (no AAD field)", () => {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv(
      "aes-256-gcm",
      Buffer.from(TEST_KEY, "base64"),
      iv,
      { authTagLength: 16 }
    );
    let data = cipher.update(JSON.stringify({ a: 1 }), "utf8", "base64");
    data += cipher.final("base64");
    const legacy = JSON.stringify({
      iv: iv.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"),
      data,
      v: 1,
    });
    expect(decryptCredentials(legacy)).toEqual({ a: 1 });
  });
});

describe("key ring (#1181)", () => {
  const NEW_KEY = crypto.randomBytes(32).toString("base64");
  let saved: {
    key: string | undefined;
    version: string | undefined;
    previous: string | undefined;
  };

  beforeEach(() => {
    saved = {
      key: environment.ENCRYPTION_KEY,
      version: environment.ENCRYPTION_KEY_VERSION,
      previous: environment.ENCRYPTION_KEYS_PREVIOUS,
    };
  });
  afterEach(() => {
    environment.ENCRYPTION_KEY = saved.key;
    environment.ENCRYPTION_KEY_VERSION = saved.version;
    environment.ENCRYPTION_KEYS_PREVIOUS = saved.previous;
  });

  it("decrypts a blob written under a previous key by its version", () => {
    const old = encryptCredentials({ apiKey: "old" });
    expect(JSON.parse(old).v).toBe(1);
    // Rotate: the new key is current at v2; v1 moves to the previous keys.
    environment.ENCRYPTION_KEY = NEW_KEY;
    environment.ENCRYPTION_KEY_VERSION = "2";
    environment.ENCRYPTION_KEYS_PREVIOUS = JSON.stringify({ "1": TEST_KEY });
    expect(decryptCredentials(old)).toEqual({ apiKey: "old" });
    const fresh = encryptCredentials({ apiKey: "new" });
    expect(JSON.parse(fresh).v).toBe(2);
    expect(decryptCredentials(fresh)).toEqual({ apiKey: "new" });
  });

  it("refuses a blob whose version the ring doesn't hold", () => {
    const old = encryptCredentials({ apiKey: "old" });
    environment.ENCRYPTION_KEY = NEW_KEY;
    environment.ENCRYPTION_KEY_VERSION = "2";
    environment.ENCRYPTION_KEYS_PREVIOUS = undefined;
    expect(() => decryptCredentials(old)).toThrow(
      expect.objectContaining({ reason: "unknown_key_version" })
    );
  });

  it("refuses a short previous key and a version the ring names twice", () => {
    environment.ENCRYPTION_KEY_VERSION = "2";
    environment.ENCRYPTION_KEYS_PREVIOUS = JSON.stringify({
      "1": Buffer.alloc(8).toString("base64"),
    });
    expect(() => assertKeyRing()).toThrow(/32 bytes/);
    environment.ENCRYPTION_KEYS_PREVIOUS = JSON.stringify({ "2": NEW_KEY });
    expect(() => assertKeyRing()).toThrow(/version 2/);
    environment.ENCRYPTION_KEYS_PREVIOUS = "not json";
    expect(() => assertKeyRing()).toThrow(/ENCRYPTION_KEYS_PREVIOUS/);
    environment.ENCRYPTION_KEYS_PREVIOUS = JSON.stringify({ "1": TEST_KEY });
    environment.ENCRYPTION_KEY_VERSION = "zero";
    expect(() => assertKeyRing()).toThrow(/ENCRYPTION_KEY_VERSION/);
  });
});
