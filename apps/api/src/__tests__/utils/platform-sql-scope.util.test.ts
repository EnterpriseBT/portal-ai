import { describe, it, expect } from "@jest/globals";

import {
  PERIOD_VIEW,
  periodViewSql,
  platformScopeStatements,
} from "../../utils/platform-sql-scope.util.js";

// #1417: a whole-source transform runs the platform scope on a reserved
// connection, so the scope is also available as plain statements.
describe("platformScopeStatements (#1417)", () => {
  it("sets the search path, drops a stale period view, then builds the org's", () => {
    expect(platformScopeStatements("org-1")).toEqual([
      "SET LOCAL search_path = platform, public",
      `DROP VIEW IF EXISTS pg_temp.${PERIOD_VIEW}`,
      periodViewSql("org-1"),
    ]);
  });

  it("embeds the organization id as an escaped literal", () => {
    const [, , view] = platformScopeStatements("o'1");
    expect(view).toContain("p.organization_id = 'o''1'");
  });
});
