/**
 * AES-256-GCM encryption utilities for securing sensitive data at rest.
 *
 * Used for connector instance credentials, toolpack secrets and, since
 * #1181, org AI provider credentials.
 *
 * #1181 adds two things, both backwards compatible:
 * - **AAD.** A caller may bind a blob to its context (an org and row id), so
 *   a ciphertext copied to another row fails to decrypt. Blobs written
 *   without it decrypt as before.
 * - **A key ring.** Each blob records the key version `v` it was written
 *   with. `ENCRYPTION_KEY` is the current key, at `ENCRYPTION_KEY_VERSION`
 *   (default 1); `ENCRYPTION_KEYS_PREVIOUS` holds older keys as JSON
 *   `{"<v>": "<base64 key>"}`, so `ENCRYPTION_KEY` can rotate while stored
 *   secrets stay readable.
 */

import crypto from "crypto";
import { environment } from "../environment.js";

const ALGORITHM = "aes-256-gcm";
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

/** Shape of the encrypted payload stored in the database. */
interface EncryptedPayload {
  /** Base64-encoded initialisation vector (unique per record). */
  iv: string;
  /** Base64-encoded GCM authentication tag. */
  authTag: string;
  /** Base64-encoded ciphertext. */
  data: string;
  /** The key version the blob was written with. */
  v: number;
  /** Set when the blob was bound to additional authenticated data. */
  aad?: true;
}

export interface CryptoOptions {
  /** Additional authenticated data the blob is bound to (#1181). */
  aad?: string;
}

/** Why a blob couldn't be decrypted. Never carries the blob or the key. */
export class CredentialDecryptError extends Error {
  override readonly name = "CredentialDecryptError" as const;
  constructor(
    readonly reason: "unknown_key_version" | "aad_mismatch" | "corrupt",
    options?: ErrorOptions
  ) {
    super(`Couldn't decrypt the stored secret (${reason}).`, options);
  }
}

function decodeKey(raw: string, label: string): Buffer {
  const key = Buffer.from(raw, "base64");
  if (key.length !== 32) {
    throw new Error(
      `${label} must decode to exactly 32 bytes (got ${key.length})`
    );
  }
  return key;
}

interface KeyRing {
  current: { v: number; key: Buffer };
  byVersion: Map<number, Buffer>;
}

/**
 * The key ring, read from the environment on each use (cheap, and tests can
 * change it). Throws on a missing or malformed configuration.
 */
function keyRing(): KeyRing {
  const raw = environment.ENCRYPTION_KEY;
  if (!raw) {
    throw new Error(
      "ENCRYPTION_KEY is not configured. Generate one with: openssl rand -base64 32"
    );
  }
  const versionRaw = environment.ENCRYPTION_KEY_VERSION?.trim() || "1";
  const v = Number(versionRaw);
  if (!Number.isInteger(v) || v < 1) {
    throw new Error(
      `ENCRYPTION_KEY_VERSION must be a whole number of 1 or more (got "${versionRaw}")`
    );
  }
  const current = { v, key: decodeKey(raw, "ENCRYPTION_KEY") };
  const byVersion = new Map<number, Buffer>([[v, current.key]]);

  const previousRaw = environment.ENCRYPTION_KEYS_PREVIOUS?.trim();
  if (previousRaw) {
    let previous: unknown;
    try {
      previous = JSON.parse(previousRaw);
    } catch {
      throw new Error(
        'ENCRYPTION_KEYS_PREVIOUS must be JSON like {"1": "<base64 key>"}'
      );
    }
    if (!previous || typeof previous !== "object" || Array.isArray(previous)) {
      throw new Error(
        'ENCRYPTION_KEYS_PREVIOUS must be JSON like {"1": "<base64 key>"}'
      );
    }
    for (const [name, value] of Object.entries(previous)) {
      const pv = Number(name);
      if (!Number.isInteger(pv) || pv < 1 || typeof value !== "string") {
        throw new Error(
          `ENCRYPTION_KEYS_PREVIOUS has an invalid entry "${name}"; use {"<version>": "<base64 key>"}`
        );
      }
      if (byVersion.has(pv)) {
        throw new Error(
          `ENCRYPTION_KEYS_PREVIOUS names key version ${pv}, which is already in use`
        );
      }
      byVersion.set(pv, decodeKey(value, `ENCRYPTION_KEYS_PREVIOUS["${pv}"]`));
    }
  }
  return { current, byVersion };
}

/**
 * Boot check (#1181): refuses a malformed key ring before the API serves,
 * rather than on the first secret it reads. Skipped when no key is set,
 * which existing installs without encrypted data rely on.
 */
export function assertKeyRing(): void {
  if (!environment.ENCRYPTION_KEY && !environment.ENCRYPTION_KEYS_PREVIOUS) {
    return;
  }
  keyRing();
}

/**
 * Encrypt a plain-text credentials object into an opaque string
 * suitable for storage in a `text` column.
 */
export function encryptCredentials(
  data: Record<string, unknown>,
  opts: CryptoOptions = {}
): string {
  const { current } = keyRing();
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(ALGORITHM, current.key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  if (opts.aad !== undefined) cipher.setAAD(Buffer.from(opts.aad, "utf8"));

  let encrypted = cipher.update(JSON.stringify(data), "utf8", "base64");
  encrypted += cipher.final("base64");
  const authTag = cipher.getAuthTag().toString("base64");

  const payload: EncryptedPayload = {
    iv: iv.toString("base64"),
    authTag,
    data: encrypted,
    v: current.v,
    ...(opts.aad !== undefined ? { aad: true as const } : {}),
  };

  return JSON.stringify(payload);
}

/**
 * Decrypt a string produced by {@link encryptCredentials} back into the
 * original credentials object. The key is chosen by the blob's version; a
 * blob bound to AAD needs the same AAD, and a caller passing AAD refuses a
 * blob that wasn't bound to it.
 */
export function decryptCredentials(
  blob: string,
  opts: CryptoOptions = {}
): Record<string, unknown> {
  const { byVersion } = keyRing();
  const { iv, authTag, data, v, aad } = JSON.parse(blob) as EncryptedPayload;

  // A blob with no recorded version predates the field: version 1.
  const key = byVersion.get(v ?? 1);
  if (!key) throw new CredentialDecryptError("unknown_key_version");
  if ((aad === true) !== (opts.aad !== undefined)) {
    throw new CredentialDecryptError("aad_mismatch");
  }

  const decipher = crypto.createDecipheriv(
    ALGORITHM,
    key,
    Buffer.from(iv, "base64"),
    { authTagLength: AUTH_TAG_LENGTH }
  );
  decipher.setAuthTag(Buffer.from(authTag, "base64"));
  if (opts.aad !== undefined) decipher.setAAD(Buffer.from(opts.aad, "utf8"));

  let decrypted: string;
  try {
    decrypted = decipher.update(data, "base64", "utf8");
    decrypted += decipher.final("utf8");
  } catch (err) {
    // GCM can't tell a wrong AAD from a tampered blob; with AAD in play the
    // likelier cause is a row read under another org or id.
    throw new CredentialDecryptError(
      opts.aad !== undefined ? "aad_mismatch" : "corrupt",
      { cause: err }
    );
  }

  return JSON.parse(decrypted) as Record<string, unknown>;
}
