import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { PrincipalLabelService } from "../../../services/principal-label.service.js";
import { PermissionService } from "../../../services/permission.service.js";
import { ControlPlaneLabels } from "../../../tools/control-plane-labels.util.js";
import { SystemUtilities } from "../../../utils/system.util.js";
import {
  createUser,
  createOrganization,
  generateId,
  teardownOrg,
  seedRbacForOrg,
} from "../utils/application.util.js";

/**
 * #845: every surface names a share's principal by one rule: a member by
 * email, "The team", a group or role by name, "Hidden …" when the caller
 * can't read it, and "Removed …" when it no longer exists.
 */
describe("PrincipalLabelService (#845)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  const SYSTEM = SystemUtilities.id.system;
  const base = (createdBy: string, deleted: number | null = null) => ({
    created: Date.now(),
    createdBy,
    updated: null,
    updatedBy: null,
    deleted,
    deletedBy: deleted ? createdBy : null,
  });

  async function seed() {
    const owner = createUser(`auth0|pl-${generateId()}`);
    (owner as { email?: string }).email = "owner@example.com";
    await db.insert(schema.users).values(owner as never);
    const org = createOrganization(owner.id);
    await db.insert(schema.organizations).values(org as never);
    await seedRbacForOrg(db as never, org.id);

    const group = (name: string, deleted: number | null = null) => {
      const id = generateId();
      return db
        .insert(schema.groups)
        .values({
          id,
          organizationId: org.id,
          name,
          description: null,
          sourcePortalId: null,
          ...base(owner.id, deleted),
        } as never)
        .then(() => id);
    };
    const role = (name: string, deleted: number | null = null) => {
      const id = generateId();
      return db
        .insert(schema.roles)
        .values({
          id,
          organizationId: org.id,
          name,
          slug: `${name.toLowerCase()}-${id.slice(0, 4)}`,
          kind: "custom",
          sourcePortalId: null,
          ...base(owner.id, deleted),
        } as never)
        .then(() => id);
    };
    return { orgId: org.id, ownerId: owner.id, group, role };
  }

  /** Members may not read `type:id`, through an attached deny policy. */
  async function denyForMembers(
    orgId: string,
    resourceType: "group" | "role",
    resourceId: string
  ) {
    const policyId = generateId();
    await db.insert(schema.permissionPolicies).values({
      id: policyId,
      organizationId: orgId,
      name: `Hide ${resourceId}`,
      kind: "custom",
      description: null,
      sourcePortalId: null,
      ...base(SYSTEM),
    } as never);
    await db.insert(schema.permissionStatements).values({
      id: generateId(),
      organizationId: orgId,
      policyId,
      effect: "deny",
      verb: "read",
      resourceType,
      resourceId,
      condition: null,
      ...base(SYSTEM),
    } as never);
    await db.insert(schema.policyAttachments).values({
      id: generateId(),
      organizationId: orgId,
      policyId,
      principalType: "role",
      principalId: `sysrole:${orgId}:member`,
      ...base(SYSTEM),
    } as never);
  }

  it("names members, the team, groups and roles; hidden and removed ones say so", async () => {
    const fx = await seed();
    const finance = await fx.group("Finance analysts");
    const secret = await fx.group("Layoff planning");
    const gone = await fx.group("Old team", Date.now());
    const lead = await fx.role("Finance lead");
    const goneRole = await fx.role("Retired", Date.now());
    await denyForMembers(fx.orgId, "group", secret);

    const member = {
      userId: "someone",
      organizationId: fx.orgId,
      roles: ["member" as const],
    };
    const principals = [
      { principalType: "user" as const, principalId: fx.ownerId },
      {
        principalType: "role" as const,
        principalId: `sysrole:${fx.orgId}:member`,
      },
      { principalType: "group" as const, principalId: finance },
      { principalType: "group" as const, principalId: secret },
      { principalType: "group" as const, principalId: gone },
      { principalType: "group" as const, principalId: "never-existed" },
      { principalType: "role" as const, principalId: lead },
      { principalType: "role" as const, principalId: goneRole },
    ];
    const labels = await PrincipalLabelService.labels(member, principals);
    const label = (t: string, id: string) =>
      labels.get(PrincipalLabelService.key(t, id));

    expect(label("user", fx.ownerId)).toBe("owner@example.com");
    expect(label("role", `sysrole:${fx.orgId}:member`)).toBe("The team");
    expect(label("group", finance)).toBe("Finance analysts");
    expect(label("group", secret)).toBe("Hidden group");
    expect(label("group", gone)).toBe("Removed group");
    expect(label("group", "never-existed")).toBe("Removed group");
    expect(label("role", lead)).toBe("Finance lead");
    expect(label("role", goneRole)).toBe("Removed role");

    // An owner reads what members can't.
    const owner = { ...member, userId: fx.ownerId, roles: ["owner" as const] };
    const ownerLabels = await PrincipalLabelService.labels(owner, principals);
    expect(ownerLabels.get(PrincipalLabelService.key("group", secret))).toBe(
      "Layoff planning"
    );
  });

  it("reuses a permission set it is given", async () => {
    const fx = await seed();
    const finance = await fx.group("Finance analysts");
    const ctx = {
      userId: fx.ownerId,
      organizationId: fx.orgId,
      roles: ["owner" as const],
    };
    const set = await PermissionService.loadSet(ctx);
    const labels = await PrincipalLabelService.labels(
      ctx,
      [{ principalType: "group", principalId: finance }],
      set
    );
    expect(labels.get(PrincipalLabelService.key("group", finance))).toBe(
      "Finance analysts"
    );
  });

  it("ControlPlaneLabels.principal names a group, a role, a member and the team for a card", async () => {
    const fx = await seed();
    const finance = await fx.group("Finance analysts");
    const lead = await fx.role("Finance lead");
    const ctx = {
      userId: fx.ownerId,
      organizationId: fx.orgId,
      roles: ["owner" as const],
    };
    expect(await ControlPlaneLabels.principal(ctx, "group", finance)).toEqual({
      entity: "group",
      label: "Finance analysts",
    });
    expect(await ControlPlaneLabels.principal(ctx, "role", lead)).toEqual({
      entity: "role",
      label: "Finance lead",
    });
    expect(
      await ControlPlaneLabels.principal(
        ctx,
        "role",
        `sysrole:${fx.orgId}:member`
      )
    ).toEqual({ entity: "the team" });
    expect(await ControlPlaneLabels.principal(ctx, "user", fx.ownerId)).toEqual(
      { entity: "member", label: "owner@example.com" }
    );
  });
});
