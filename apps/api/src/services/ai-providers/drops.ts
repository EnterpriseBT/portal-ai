/**
 * The boot warning for what a connection type drops (#1176): the role
 * settings its mapper can't send for an entry. One line per entry, or none.
 */
import type { AiCatalogEntry } from "../../config/ai-catalog.config.js";
import { AI_ROLE_SETTINGS } from "../../config/ai-models.config.js";
import type { ProviderOptionsMapper } from "./types.js";

export function droppedSettings(
  type: string,
  mapper: Pick<ProviderOptionsMapper, "reasoning" | "cacheMarker">,
  entry: AiCatalogEntry,
  extra: string[] = []
): string[] {
  const dropped: string[] = [];
  for (const role of entry.roles) {
    const settings = AI_ROLE_SETTINGS[role];
    if (
      settings.reasoning &&
      mapper.reasoning(settings.reasoning, entry) === null
    ) {
      dropped.push(`${role} reasoning (${settings.reasoning})`);
    }
    if (
      settings.cache &&
      mapper.cacheMarker(settings.cache.prefixTtl, entry) === null
    ) {
      dropped.push(`${role} prompt-cache markers`);
    }
  }
  dropped.push(...extra);
  return dropped.length === 0
    ? []
    : [
        `Model "${entry.id}" (${type} connection "${entry.connection}") drops: ${dropped.join(", ")}.`,
      ];
}
