/**
 * #845: a membership or role change, or deleting a group or role, changes
 * what people can reach: a share to a group now reaches its new member, a
 * removed role's shares are gone, and share lists relabel. One util holds
 * what that makes stale, and every call site uses it.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import { queryKeys } from "../api/keys";
import { accessChangeKeys } from "../utils/access-change-invalidation.util";

const here = dirname(fileURLToPath(import.meta.url));

describe("accessChangeKeys", () => {
  it("refreshes shareable objects, share lists and the caller's capabilities", () => {
    expect(accessChangeKeys()).toEqual(
      expect.arrayContaining([
        queryKeys.stations.root,
        queryKeys.portalResults.root,
        queryKeys.curatedViews.root,
        queryKeys.grants.root,
        queryKeys.organizations.current(),
      ])
    );
  });

  it("adds the keys a call site already refreshes, without repeats", () => {
    const keys = accessChangeKeys(
      queryKeys.members.root,
      queryKeys.grants.root
    );
    expect(keys).toContainEqual(queryKeys.members.root);
    expect(
      keys.filter(
        (k) => JSON.stringify(k) === JSON.stringify(queryKeys.grants.root)
      )
    ).toHaveLength(1);
  });
});

describe("every access change refreshes through accessChangeKeys", () => {
  it.each([
    ["components/MembersTab.component.tsx", 2],
    ["modules/AccessAuthoring/GroupEditorDialog.component.tsx", 1],
    ["modules/AccessAuthoring/AccessAuthoring.component.tsx", 1],
  ])("%s", (file, atLeast) => {
    const source = readFileSync(join(here, "..", file), "utf8");
    expect(source.split("accessChangeKeys(").length - 1).toBeGreaterThanOrEqual(
      atLeast
    );
  });
});
