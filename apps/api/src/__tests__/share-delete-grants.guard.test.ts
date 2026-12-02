import { describe, it, expect } from "@jest/globals";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ShareResourceTypeSchema } from "@portalai/core/contracts";

/**
 * #1171: every path that deletes a shareable object removes its share grants.
 * A station or pin delete used to leave them in permission_grants, naming a
 * deleted object, while a curated view's delete removed them (#802); an org
 * reset swept only the views'.
 *
 * The rule names each delete path and the share types whose grants it must
 * remove, and every shareable type must have one. A new shareable type, or a
 * new path that deletes one, joins DELETE_PATHS; without it this fails. Where
 * the call sits (inside the delete's transaction) is the integration tests'
 * job.
 */
const SRC = "src";

/** One object's delete: it removes that type's grants by resource id. */
const DELETE_PATHS: Record<string, string[]> = {
  "routes/station.router.ts": ["station"],
  "routes/portal-results.router.ts": ["pin"],
  "services/curated-view-delete.service.ts": ["curated_view"],
};

/** Org-wide deletes: every shareable object goes, and so must every grant. */
const ORG_PATHS = {
  // Sweeps the grants of every ShareResourceType by name.
  "services/reset.service.ts":
    /\.delete\(permissionGrants\)[\s\S]{0,400}?ShareResourceTypeSchema\.options/,
  // Deletes every grant in the org.
  "services/organization-delete.service.ts":
    /\.delete\(permissionGrants\)\s*\.where\(eq\(permissionGrants\.organizationId,/,
};

/** The share types whose grants a source deletes by resource id. */
function typesWithGrantDelete(src: string): Set<string> {
  const found = new Set<string>();
  for (const m of src.matchAll(
    /hardDeleteByResources?\(\s*[^,()]+,\s*"([a-z_]+)"/g
  )) {
    found.add(m[1]);
  }
  return found;
}

const read = (file: string) => readFileSync(join(SRC, file), "utf8");

describe("shareable deletes remove their grants (#1171)", () => {
  it("reads the call however it is wrapped, singular or batched", () => {
    const src = [
      'repo.permissionGrants.hardDeleteByResources(\n  organizationId,\n  "station",\n  [id],\n  tx\n);',
      'hardDeleteByResource(org, "pin", id)',
    ].join("\n");
    expect([...typesWithGrantDelete(src)].sort()).toEqual(["pin", "station"]);
    expect(typesWithGrantDelete(src).has("curated_view")).toBe(false);
  });

  it("every shareable type has a delete path that removes its grants", () => {
    const covered = new Set(Object.values(DELETE_PATHS).flat());
    expect(
      ShareResourceTypeSchema.options.filter((type) => !covered.has(type))
    ).toEqual([]);
  });

  it.each(Object.entries(DELETE_PATHS))(
    "%s removes the grants of what it deletes",
    (file, types) => {
      const found = typesWithGrantDelete(read(file));
      expect(types.filter((type) => !found.has(type))).toEqual([]);
    }
  );

  it.each(Object.entries(ORG_PATHS))(
    "%s removes every shareable type's grants",
    (file, rule) => {
      expect(read(file)).toMatch(rule);
    }
  );
});
