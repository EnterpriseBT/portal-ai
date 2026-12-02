import { describe, it, expect } from "@jest/globals";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { ShareResourceTypeSchema } from "@portalai/core/contracts";

/**
 * #1171: every shareable object's delete removes its share grants. A station
 * or pin delete used to leave them in permission_grants, naming a deleted
 * object, while a curated view's delete removed them (#802).
 *
 * The rule: for each value of ShareResourceTypeSchema, some API source file
 * calls `hardDeleteByResources(<org>, "<type>", …)`. A new shareable type
 * fails here until its delete path does. Where the call sits (inside the
 * delete's transaction) is the route integration tests' job.
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" ? [] : sourceFiles(path);
    }
    return /\.ts$/.test(name) ? [path] : [];
  });
}

/** The share types whose grants some source deletes. */
function typesWithGrantDelete(sources: string[]): Set<string> {
  const found = new Set<string>();
  for (const src of sources) {
    for (const m of src.matchAll(
      /hardDeleteByResources\(\s*[^,()]+,\s*"([a-z_]+)"/g
    )) {
      found.add(m[1]);
    }
  }
  return found;
}

describe("shareable deletes remove their grants (#1171)", () => {
  it("reads the call however it is wrapped", () => {
    const src = [
      'repo.permissionGrants.hardDeleteByResources(\n  organizationId,\n  "station",\n  [id],\n  tx\n);',
      'hardDeleteByResources(org, "pin", ids)',
    ];
    expect([...typesWithGrantDelete(src)].sort()).toEqual(["pin", "station"]);
    // A type with no call is missing, which is what fails the rule below.
    expect(typesWithGrantDelete(src).has("curated_view")).toBe(false);
  });

  it("every shareable type's grants are deleted by some delete path", () => {
    const files = sourceFiles("src");
    // Not vacuous: the API tree is scanned.
    expect(files.length).toBeGreaterThan(300);
    const found = typesWithGrantDelete(
      files.map((f) => readFileSync(f, "utf8"))
    );
    const missing = ShareResourceTypeSchema.options.filter(
      (type) => !found.has(type)
    );
    expect(missing).toEqual([]);
  });
});
