/**
 * Routes without the app's chrome hold back the update banner (#1296).
 *
 * The banner lives in the root route, so it renders on every route. A route
 * that renders `PublicLayout` (sign-in, not-invited, invitation accept) is a
 * user's first step, before the app: a "new release notes" notice there links
 * into pages they can't use yet. Each such route opts out with
 * `staticData: { hideUpdateNotice: true }`, which the root route reports to
 * `UpdateNoticeProvider`. This fails when a new one forgets to.
 */

import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const routesDir = join(here, "..", "routes");

const publicLayoutRoutes = readdirSync(routesDir)
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => ({
    file,
    source: readFileSync(join(routesDir, file), "utf8"),
  }))
  .filter(({ source }) => /<PublicLayout\b/.test(source));

describe("PublicLayout routes hide the update notice (#1296)", () => {
  it("finds the PublicLayout routes", () => {
    expect(publicLayoutRoutes.map(({ file }) => file)).toEqual(
      expect.arrayContaining(["login.tsx"])
    );
  });

  it.each(publicLayoutRoutes.map(({ file, source }) => [file, source]))(
    "%s declares staticData.hideUpdateNotice",
    (_file, source) => {
      expect(source).toMatch(
        /staticData:\s*\{[^}]*\bhideUpdateNotice:\s*true\b/
      );
    }
  );
});
