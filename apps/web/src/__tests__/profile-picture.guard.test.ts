/**
 * The app never draws a profile picture (#1282).
 *
 * An identity provider's `picture` is a URL on someone else's host: Gravatar
 * (through WordPress.com's image proxy) for an Auth0 email sign-up, Google's
 * for a Google sign-in. Drawing it made every signed-in browser send that
 * host the user's IP address (and, for Gravatar, a hash of their email) on
 * every page. The host comes from the identity token, not the app's source,
 * so `subprocessor-browser-egress.guard.test.ts` can't see it. Avatars show
 * initials (`UserAvatarUI`) for every provider alike; a picture would come
 * back only as one the user uploads and the app serves.
 *
 * This fails on any read of a `picture` field in web source.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

const webSrc = join(dirname(fileURLToPath(import.meta.url)), "..");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" ? [] : sourceFiles(path);
    }
    return /\.(ts|tsx)$/.test(name) && !/\.(test|stories)\.tsx?$/.test(name)
      ? [path]
      : [];
  });
}

const PICTURE_READ =
  /(\.picture\b|\[\s*["'`]picture["'`]\s*\]|\{[^}]*\bpicture\b[^}]*\}\s*=)/;

describe("profile pictures (#1282)", () => {
  it("no web source reads a profile picture URL", () => {
    const offenders = sourceFiles(webSrc).flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .map((line, i) => ({ line, i }))
        .filter(({ line }) => PICTURE_READ.test(line))
        .map(
          ({ line, i }) => `${relative(webSrc, file)}:${i + 1}: ${line.trim()}`
        )
    );
    expect(offenders).toEqual([]);
  });

  it("catches the reads it is meant to", () => {
    expect(PICTURE_READ.test("<Avatar src={user?.picture} />")).toBe(true);
    expect(PICTURE_READ.test('const p = profile["picture"];')).toBe(true);
    expect(PICTURE_READ.test("const { picture } = profile;")).toBe(true);
    expect(PICTURE_READ.test('"picture",')).toBe(false);
  });
});
