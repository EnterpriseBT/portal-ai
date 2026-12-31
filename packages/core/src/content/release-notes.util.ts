/**
 * Release notes (#1128): what changed in each prod release, in the user's
 * terms. Help → Version history lists them, `UpdateBanner` announces the
 * newest once per user, and the API validates a "seen" acknowledgement
 * against them.
 *
 * The records are compiled at release from per-PR entries
 * (`release-notes/unreleased/`, `npm run release-notes:compile`) into
 * `release-notes.data.ts`. Bundling them here is what makes a residency
 * install show notes up to its own version and nothing newer.
 */

export interface ReleaseNoteRecord {
  /** "1.4.0": the release tag without its leading "v". */
  version: string;
  /** "YYYY-MM-DD", the UTC date the release was compiled. */
  date: string;
  features: string[];
  updates: string[];
  fixes: string[];
}

/** A release's version and date, without its notes. */
export type ReleaseNoteSummary = Pick<ReleaseNoteRecord, "version" | "date">;

export { RELEASE_NOTES } from "./release-notes.data.js";
/**
 * The newest release with notes, version and date only (#1502). Read this,
 * not `RELEASE_NOTES[0]`, where the notes' text isn't needed: it keeps the
 * text out of the web entry chunk.
 */
export { LATEST_RELEASE_NOTE } from "./release-notes-latest.data.js";

import { RELEASE_NOTES } from "./release-notes.data.js";

/** "v1.4.0" or "1.4.0" → [1, 4, 0]; anything else → null. */
export function parseReleaseVersion(
  version: string
): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/**
 * Numeric semver order (`1.10.0` is after `1.9.0`); negative when `a` is
 * older. Throws on a string that isn't a version.
 */
export function compareReleaseVersions(a: string, b: string): number {
  const pa = parseReleaseVersion(a);
  const pb = parseReleaseVersion(b);
  if (!pa || !pb) throw new Error(`Not a release version: ${pa ? b : a}`);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

/** The record for `version` ("v1.4.0" or "1.4.0"), if it has notes. */
export function findReleaseNote(
  version: string,
  records: readonly ReleaseNoteRecord[] = RELEASE_NOTES
): ReleaseNoteRecord | undefined {
  if (!parseReleaseVersion(version)) return undefined;
  return records.find((r) => compareReleaseVersions(r.version, version) === 0);
}

/** "1.4.0" → "1-4-0", the slug in `#version-history-entry-<slug>`. */
export function releaseVersionSlug(version: string): string {
  return version.replace(/^v/, "").replace(/\./g, "-");
}
