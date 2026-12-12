/**
 * Scrubs a credential's secrets out of an error before anything logs,
 * classifies or returns it (#1181). Provider SDKs echo request details in
 * their errors (the URL, request body values, response headers and body),
 * and a provider may echo a truncated key, so every piece of a secret of
 * at least 8 characters is replaced, not only the whole value.
 *
 * Redacts in place, so every holder of the error sees the scrubbed copy,
 * and returns the same object.
 */

import type { AiCredentialSecrets } from "./ai-credential-fields.util.js";

export const REDACTED = "[redacted]";
const MIN_PIECE = 8;
const MAX_DEPTH = 8;

/** The strings to scrub for a credential: each secret field, plus a
 *  Vertex key file's private key as it appears once parsed. */
export function secretValues(secrets: AiCredentialSecrets): string[] {
  if ("apiKey" in secrets) return [secrets.apiKey];
  if ("accessKeyId" in secrets) {
    return [secrets.accessKeyId, secrets.secretAccessKey];
  }
  const values = [secrets.serviceAccountJson];
  try {
    const file = JSON.parse(secrets.serviceAccountJson) as {
      private_key?: unknown;
      private_key_id?: unknown;
    };
    for (const v of [file.private_key, file.private_key_id]) {
      if (typeof v === "string" && v.length > 0) values.push(v);
    }
  } catch {
    // An unparseable file has no private key to add.
  }
  return values;
}

function redactText(
  text: string,
  windows: Set<string>,
  exact: string[]
): string {
  let out = text;
  for (const value of exact) out = out.split(value).join(REDACTED);
  if (windows.size === 0 || out.length < MIN_PIECE) return out;
  // Mark every position covered by an 8-character window of a secret, then
  // collapse each covered run: any piece of 8+ characters is all windows.
  const covered = new Uint8Array(out.length);
  let any = false;
  for (let i = 0; i + MIN_PIECE <= out.length; i++) {
    if (windows.has(out.slice(i, i + MIN_PIECE))) {
      covered.fill(1, i, i + MIN_PIECE);
      any = true;
    }
  }
  if (!any) return out;
  let result = "";
  for (let i = 0; i < out.length; ) {
    if (covered[i]) {
      while (i < out.length && covered[i]) i++;
      result += REDACTED;
    } else {
      result += out[i];
      i++;
    }
  }
  return result;
}

export function redactSecrets<T>(err: T, secrets: readonly string[]): T {
  const values = secrets.filter((s) => s.length > 0);
  if (values.length === 0) return err;
  const windows = new Set<string>();
  for (const value of values) {
    for (let i = 0; i + MIN_PIECE <= value.length; i++) {
      windows.add(value.slice(i, i + MIN_PIECE));
    }
  }
  // A secret shorter than a window is replaced where it appears whole.
  const exact = values.filter((v) => v.length < MIN_PIECE);
  const seen = new WeakSet<object>();

  const scrub = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") return redactText(value, windows, exact);
    if (!value || typeof value !== "object" || depth > MAX_DEPTH) return value;
    if (seen.has(value)) return value;
    seen.add(value);
    const target = value as Record<string, unknown>;
    // message, stack and cause aren't enumerable on an Error.
    const keys = new Set<string>(Object.keys(target));
    if (value instanceof Error) {
      for (const k of ["message", "stack", "cause"]) keys.add(k);
    }
    for (const key of keys) {
      const current = target[key];
      const next = scrub(current, depth + 1);
      if (next !== current) {
        try {
          target[key] = next;
        } catch {
          Object.defineProperty(target, key, {
            value: next,
            writable: true,
            configurable: true,
          });
        }
      }
    }
    return value;
  };

  // An object is scrubbed in place and comes back as itself; a string
  // comes back redacted, so return what scrub gives.
  return scrub(err, 0) as T;
}
