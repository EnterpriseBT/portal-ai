import { jest, describe, it, expect, beforeEach } from "@jest/globals";

import { MutationToolResultSchema } from "@portalai/core/contracts";

import type { PermissionContext } from "../../services/permission.service.js";

/**
 * #1156: tag_assign and tag_unassign return the standard mutation result.
 * Items are the objects that changed, the tag is the target when there is
 * one, and pairs that were already so are listed as no change.
 */

type Fn = (...args: unknown[]) => Promise<unknown>;
const assignMany = jest.fn<Fn>();
const unassignMany = jest.fn<Fn>();
jest.unstable_mockModule("../../services/tag-assignment.service.js", () => ({
  TagAssignmentService: { assignMany, unassignMany },
}));
const objects = jest.fn<Fn>();
const tags = jest.fn<Fn>();
jest.unstable_mockModule("../../tools/control-plane-labels.util.js", () => ({
  ControlPlaneLabels: { objects, tags },
}));

const { TagAssignTool } = await import("../../tools/tags/tag-assign.tool.js");
const { TagUnassignTool } =
  await import("../../tools/tags/tag-unassign.tool.js");

const ctx: PermissionContext = {
  userId: "u-1",
  organizationId: "org-1",
  roles: [],
};

type Executable = { execute: (i: unknown, o: unknown) => Promise<unknown> };
const exec = (built: unknown, input: unknown) =>
  (built as Executable).execute(input, { toolCallId: "t", messages: [] });

const station = (id: string) => ({ type: "station", id });
const view = (id: string) => ({ type: "curated_view", id });
const pin = (id: string) => ({ type: "pin", id });

beforeEach(() => {
  jest.clearAllMocks();
  objects.mockImplementation(async (_org, targets) => {
    const refType: Record<string, string | null> = {
      station: "station",
      curated_view: "curated_view",
      pin: null,
    };
    return new Map(
      (targets as { type: string; id: string }[]).map((t) => [
        `${t.type}:${t.id}`,
        {
          label: `Name ${t.id}`,
          ...(refType[t.type]
            ? { ref: { type: refType[t.type], id: t.id } }
            : {}),
        },
      ])
    );
  });
  tags.mockResolvedValue(
    new Map([
      ["tag-1", "Finance"],
      ["tag-2", "Q4"],
    ])
  );
});

describe("tag_assign / tag_unassign change cards (#1156)", () => {
  it("assigns one tag to stations, linking each, the tag as target", async () => {
    assignMany.mockResolvedValue([
      { target: station("s-1"), entityTagId: "tag-1", created: true },
      { target: station("s-2"), entityTagId: "tag-1", created: true },
    ]);
    const r = await exec(new TagAssignTool().build(ctx), {
      tagIds: ["tag-1"],
      targets: [station("s-1"), station("s-2")],
    });
    expect(MutationToolResultSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({
      success: true,
      operation: "assigned",
      entity: "station",
      items: [
        { entityId: "s-1", label: "Name s-1", ref: station("s-1") },
        { entityId: "s-2", label: "Name s-2", ref: station("s-2") },
      ],
      target: { entity: "tag", label: "Finance" },
    });
    expect((r as { unchanged?: unknown }).unchanged).toBeUndefined();
  });

  it("names mixed object types 'object' and leaves a pin unlinked", async () => {
    assignMany.mockResolvedValue([
      { target: view("v-1"), entityTagId: "tag-1", created: true },
      { target: pin("p-1"), entityTagId: "tag-1", created: true },
    ]);
    const r = (await exec(new TagAssignTool().build(ctx), {
      tagIds: ["tag-1"],
      targets: [view("v-1"), pin("p-1")],
    })) as { entity: string; items: { ref?: unknown }[] };
    expect(r.entity).toBe("object");
    expect(r.items[0].ref).toEqual(view("v-1"));
    expect(r.items[1].ref).toBeUndefined();
  });

  it("with several tags, names each object's tags and sets no target", async () => {
    assignMany.mockResolvedValue([
      { target: station("s-1"), entityTagId: "tag-1", created: true },
      { target: station("s-1"), entityTagId: "tag-2", created: true },
    ]);
    const r = await exec(new TagAssignTool().build(ctx), {
      tagIds: ["tag-1", "tag-2"],
      targets: [station("s-1")],
    });
    expect(MutationToolResultSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({
      items: [
        {
          entityId: "s-1",
          summary: { tags: ["Finance", "Q4"] },
        },
      ],
    });
    expect((r as { target?: unknown }).target).toBeUndefined();
  });

  it("lists an already-tagged object as no change", async () => {
    assignMany.mockResolvedValue([
      { target: station("s-1"), entityTagId: "tag-1", created: true },
      { target: station("s-2"), entityTagId: "tag-1", created: false },
    ]);
    const r = await exec(new TagAssignTool().build(ctx), {
      tagIds: ["tag-1"],
      targets: [station("s-1"), station("s-2")],
    });
    expect(r).toMatchObject({
      items: [{ entityId: "s-1" }],
      unchanged: [
        { label: "Name s-2", ref: station("s-2"), reason: "already tagged" },
      ],
    });
  });

  it("when everything was already tagged, returns no card", async () => {
    assignMany.mockResolvedValue([
      { target: station("s-1"), entityTagId: "tag-1", created: false },
    ]);
    const r = await exec(new TagAssignTool().build(ctx), {
      tagIds: ["tag-1"],
      targets: [station("s-1")],
    });
    expect(r).toMatchObject({ success: true, items: [] });
    expect(MutationToolResultSchema.safeParse(r).success).toBe(false);
    // The per-pair results the agent reads are still there.
    expect(r).toMatchObject({
      results: [{ id: "s-1", status: "already_assigned" }],
    });
  });

  it("unassigns, with an untagged object as no change", async () => {
    unassignMany.mockResolvedValue([
      { target: view("v-1"), entityTagId: "tag-1", removed: true },
      { target: view("v-2"), entityTagId: "tag-1", removed: false },
    ]);
    const r = await exec(new TagUnassignTool().build(ctx), {
      tagIds: ["tag-1"],
      targets: [view("v-1"), view("v-2")],
    });
    expect(MutationToolResultSchema.safeParse(r).success).toBe(true);
    expect(r).toMatchObject({
      operation: "unassigned",
      entity: "curated view",
      items: [{ entityId: "v-1", label: "Name v-1", ref: view("v-1") }],
      target: { entity: "tag", label: "Finance" },
      unchanged: [{ label: "Name v-2", reason: "wasn't tagged" }],
    });
  });
});
