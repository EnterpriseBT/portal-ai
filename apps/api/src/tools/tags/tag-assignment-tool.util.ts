import { z } from "zod";

import type { MutationRef, MutationToolResult } from "@portalai/core/contracts";
import type { TagTarget } from "@portalai/core/models";

import type { PermissionContext } from "../../services/permission.service.js";
import { ControlPlaneLabels } from "../control-plane-labels.util.js";

import { TagTargetInputSchema } from "./tag-tool.util.js";

/** #1071: at most this many tags and objects in one assign or unassign. */
export const MAX_TAGS_PER_CALL = 10;
export const MAX_TARGETS_PER_CALL = 50;

/** `tag_assign` / `tag_unassign` input: tags by id, objects by type and id. */
export const TagAssignmentInputSchema = z
  .object({
    tagIds: z
      .array(z.string().min(1))
      .min(1)
      .max(MAX_TAGS_PER_CALL)
      .describe("Ids of the tags, from tag_list (1-10)"),
    targets: z
      .array(TagTargetInputSchema)
      .min(1)
      .max(MAX_TARGETS_PER_CALL)
      .describe("The objects, each { type, id } (1-50)"),
  })
  .strict();

export type TagAssignmentInput = z.infer<typeof TagAssignmentInputSchema>;

/** The input with repeated tags and objects removed, order kept. */
export function dedupeAssignment(input: TagAssignmentInput): {
  tagIds: string[];
  targets: TagTarget[];
} {
  const seen = new Set<string>();
  const targets = input.targets.filter((t) => {
    const key = `${t.type}:${t.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { tagIds: [...new Set(input.tagIds)], targets };
}

/** How a tag card names the objects: their one type, or "object" when mixed. */
const OBJECT_ENTITY: Record<TagTarget["type"], string> = {
  entity: "entity",
  station: "station",
  pin: "pin",
  connector_instance: "connector",
  curated_view: "curated view",
};

/**
 * #1156: the change card for `tag_assign` / `tag_unassign`. Items are the
 * objects that changed; the tag is the target when there is one, and with
 * several each item's `summary.tags` names the ones it gained or lost. Pairs
 * that were already so are "No change", one row per object.
 */
export async function tagAssignmentCard(
  ctx: PermissionContext,
  operation: "assigned" | "unassigned",
  tagIds: string[],
  pairs: { target: TagTarget; tagId: string; changed: boolean }[],
  unchangedReason: string
): Promise<
  Pick<MutationToolResult, "operation" | "entity" | "items"> & {
    target?: { entity: string; label: string };
    unchanged?: { label: string; ref?: MutationRef; reason: string }[];
  }
> {
  const targets = [
    ...new Map(
      pairs.map((p) => [`${p.target.type}:${p.target.id}`, p.target])
    ).values(),
  ];
  const [objects, tags] = await Promise.all([
    ControlPlaneLabels.objects(ctx.organizationId, targets),
    ControlPlaneLabels.tags(ctx.organizationId, tagIds),
  ]);
  const tagName = (id: string) => tags.get(id) ?? id;
  const group = (changed: boolean) => {
    const byObject = new Map<string, { target: TagTarget; tags: string[] }>();
    for (const p of pairs.filter((x) => x.changed === changed)) {
      const key = `${p.target.type}:${p.target.id}`;
      const entry = byObject.get(key) ?? { target: p.target, tags: [] };
      entry.tags.push(tagName(p.tagId));
      byObject.set(key, entry);
    }
    return [...byObject.entries()].map(([key, { target, tags: names }]) => ({
      target,
      names,
      ...objects.get(key)!,
    }));
  };
  const changed = group(true);
  const same = group(false);
  const several = tagIds.length > 1;
  const types = new Set(changed.map((c) => c.target.type));
  const entity = types.size === 1 ? OBJECT_ENTITY[[...types][0]] : "object";
  return {
    operation,
    entity,
    items: changed.map(({ target, label, ref, names }) => ({
      entityId: target.id,
      label,
      ...(ref ? { ref } : {}),
      ...(several ? { summary: { tags: names } } : {}),
    })),
    ...(several
      ? {}
      : { target: { entity: "tag", label: tagName(tagIds[0]) } }),
    ...(same.length > 0
      ? {
          unchanged: same.map(({ label, ref }) => ({
            label,
            ...(ref ? { ref } : {}),
            reason: unchangedReason,
          })),
        }
      : {}),
  };
}
