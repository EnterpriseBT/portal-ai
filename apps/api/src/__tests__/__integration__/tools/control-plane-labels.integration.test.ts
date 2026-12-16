/**
 * #1156: the label lookup behind the control-plane change cards. It reads
 * names after the service has authorized the write, so it must never name a
 * row from another organization: a miss falls back to the id.
 */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { ControlPlaneLabels } from "../../../tools/control-plane-labels.util.js";
import type { PermissionContext } from "../../../services/permission.service.js";
import {
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";

describe("ControlPlaneLabels (#1156)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
    fx = await seedTenancyFixture(db, {
      owner: `auth0|${generateId()}`,
      member: `auth0|${generateId()}`,
      otherOwner: `auth0|${generateId()}`,
    });
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("names users by email", async () => {
    const names = await ControlPlaneLabels.users([fx.ownerId, fx.memberId]);
    expect(names.size).toBe(2);
    expect(names.get(fx.ownerId)).toMatch(/@/);
  });

  it("resolves role slugs within the caller's org only", async () => {
    const mine = await ControlPlaneLabels.rolesBySlug(fx.orgId, ["member"]);
    const theirs = await ControlPlaneLabels.rolesBySlug(fx.otherOrgId, [
      "member",
    ]);
    expect(mine.get("member")?.id).toBeDefined();
    expect(theirs.get("member")?.id).toBeDefined();
    expect(mine.get("member")?.id).not.toBe(theirs.get("member")?.id);
  });

  it("names the base member role principal 'the team'", async () => {
    // #845: other roles are named; PrincipalLabelService's tests cover them.
    expect(
      await ControlPlaneLabels.principal(
        { userId: fx.ownerId, organizationId: fx.orgId, roles: ["owner"] },
        "role",
        `sysrole:${fx.orgId}:member`
      )
    ).toEqual({ entity: "the team" });
  });

  it("falls back to the id for a resource it can't find", async () => {
    expect(
      await ControlPlaneLabels.resource(fx.orgId, "station", "missing")
    ).toEqual({ label: "missing", ref: { type: "station", id: "missing" } });
    expect(
      await ControlPlaneLabels.resource(fx.orgId, "pin", "missing")
    ).toEqual({ label: "missing" });
    const owner: PermissionContext = {
      userId: fx.ownerId,
      organizationId: fx.orgId,
      roles: ["owner"],
    };
    expect((await ControlPlaneLabels.views(owner, ["missing"])).size).toBe(0);
  });

  it("names no tag or object it can't find in the org, and links no pin", async () => {
    expect((await ControlPlaneLabels.tags(fx.orgId, ["missing"])).size).toBe(0);
    const objects = await ControlPlaneLabels.objects(fx.orgId, [
      { type: "station", id: "s-x" },
      { type: "pin", id: "p-x" },
      { type: "entity", id: "e-x" },
    ]);
    expect(objects.get("station:s-x")).toEqual({
      label: "s-x",
      ref: { type: "station", id: "s-x" },
    });
    expect(objects.get("pin:p-x")).toEqual({ label: "p-x" });
    expect(objects.get("entity:e-x")?.ref).toEqual({
      type: "connector_entity",
      id: "e-x",
    });
  });

  it("returns no grant and no invitation email for ids outside the org", async () => {
    expect(await ControlPlaneLabels.grant(fx.orgId, "missing")).toBeNull();
    expect(
      await ControlPlaneLabels.invitationEmail(fx.orgId, "missing")
    ).toBeNull();
  });
});
