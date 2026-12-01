import { MutationResultBlock, registerBlockRenderer } from "@portalai/core";
import {
  MutationResultContentBlockSchema,
  capMutationResultContent,
  type MutationRef,
} from "@portalai/core/contracts";

import { RouterLink } from "../components/RouterLink.component";

/**
 * The page a `mutation-result` item or target links to (#1156), or null when
 * its type has no detail page (roles, policies, groups, tags, members, pins:
 * those render as plain text). Stored blocks carry only `{ type, id }`, so a
 * route change here never strands an old transcript.
 */
export function mutationRefHref(ref: MutationRef): string | null {
  const id = encodeURIComponent(ref.id);
  switch (ref.type) {
    case "curated_view":
      return `/views/${id}`;
    case "station":
      return `/stations/${id}`;
    case "connector_entity":
      return `/entities/${id}`;
    case "connector_instance":
      return `/connectors/${id}`;
    default:
      return null;
  }
}

/**
 * Registers the web's renderer for `mutation-result` blocks (#1156), so their
 * items and targets link through the router (core can't import it). Content
 * that isn't a valid mutation result renders nothing; a card saved before
 * the item cap is trimmed to it first. Idempotent.
 */
export function registerMutationResultRenderer(): void {
  registerBlockRenderer("mutation-result", (block) => {
    // A card saved before the item cap is trimmed, not dropped.
    const parsed = MutationResultContentBlockSchema.safeParse(
      capMutationResultContent(block.content)
    );
    if (!parsed.success) return null;
    return (
      <MutationResultBlock
        content={parsed.data}
        linkComponent={RouterLink}
        hrefFor={mutationRefHref}
      />
    );
  });
}
