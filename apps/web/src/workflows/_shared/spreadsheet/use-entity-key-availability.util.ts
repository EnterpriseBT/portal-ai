import { useCallback } from "react";

import { CONNECTOR_ENTITY_KEYS_IN_USE_MAX } from "@portalai/core/contracts";

import { sdk } from "../../../api/sdk";

export type EntityKeyCheck = { ok: true } | { ok: false; ownedBy?: string };

/**
 * #1480: whether entity keys are free in the organization, through
 * `POST /api/connector-entities/keys-in-use`. Entity keys are unique per
 * organization, so the spreadsheet workflows ask before proposing a key or
 * staging a new entity.
 *
 * - `validateEntityKey` backs "+ Create new entity": a taken key names the
 *   connector whose entity holds it.
 * - `loadTakenKeys` gets every key in use among the candidates, and their
 *   numbered variants (`<key>_<n>`), so a sheet's key can step to a free
 *   suffix. A failed lookup counts as nothing taken: the commit is still
 *   refused, naming the connector, if a key turns out to be in use.
 */
export function useEntityKeyAvailability(): {
  validateEntityKey: (key: string) => Promise<EntityKeyCheck>;
  loadTakenKeys: (candidates: string[]) => Promise<ReadonlySet<string>>;
} {
  const { mutateAsync: keysInUse } = sdk.connectorEntities.keysInUse();

  const validateEntityKey = useCallback(
    async (key: string): Promise<EntityKeyCheck> => {
      const { inUse } = await keysInUse({ keys: [key] });
      const owner = inUse.find((r) => r.key === key);
      return owner ? { ok: false, ownedBy: owner.connectorName } : { ok: true };
    },
    [keysInUse]
  );

  const loadTakenKeys = useCallback(
    async (candidates: string[]): Promise<ReadonlySet<string>> => {
      const keys = [...new Set(candidates)];
      if (keys.length === 0) return new Set();
      try {
        const taken = new Set<string>();
        for (
          let i = 0;
          i < keys.length;
          i += CONNECTOR_ENTITY_KEYS_IN_USE_MAX
        ) {
          const { inUse } = await keysInUse({
            keys: keys.slice(i, i + CONNECTOR_ENTITY_KEYS_IN_USE_MAX),
            includeNumbered: true,
          });
          for (const r of inUse) taken.add(r.key);
        }
        return taken;
      } catch {
        return new Set();
      }
    },
    [keysInUse]
  );

  return { validateEntityKey, loadTakenKeys };
}
