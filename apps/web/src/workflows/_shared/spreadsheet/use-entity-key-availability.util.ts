import { useCallback, useRef, useState } from "react";

import { CONNECTOR_ENTITY_KEYS_IN_USE_MAX } from "@portalai/core/contracts";

import { sdk } from "../../../api/sdk";
import { sheetEntityKeyCandidates } from "../../FileUploadConnector/utils/layout-plan-mapping.util";
import type { Workbook } from "../../../modules/RegionEditor";

export type EntityKeyCheck = { ok: true } | { ok: false; ownedBy?: string };

/**
 * What a workbook's sheet options' keys are derived against: the name the
 * connector commits with, and the organization's keys in use.
 */
export interface SheetKeyContext {
  workbookName?: string;
  takenKeys?: ReadonlySet<string>;
}

type ApplySheetKeyPick = (
  workbook: Workbook,
  workbookName: string,
  options?: {
    /** The pick is dropped once this aborts (a cancelled upload). */
    signal?: AbortSignal;
    /** Editing a connector's plan: its own entities' keys aren't taken. */
    ownConnectorInstanceId?: string;
  }
) => Promise<void>;

/**
 * #1480: whether entity keys are free in the organization, through
 * `POST /api/connector-entities/keys-in-use`. Entity keys are unique per
 * organization, so the spreadsheet workflows ask before proposing a key or
 * staging a new entity.
 *
 * - `validateEntityKey` backs "+ Create new entity": a taken key names the
 *   connector whose entity holds it.
 * - `startSheetKeyPick` claims a pick before its workbook is fetched, and
 *   returns the function that looks up the keys the workbook's sheets could
 *   take. That replaces `sheetKeyContext` only if no later pick has started
 *   and its `signal` isn't aborted, so a slow first pick can't overwrite a
 *   second. Until then the current context stays: a pick whose workbook
 *   never loads changes nothing, and a failed lookup for the same workbook
 *   keeps its context. `resetSheetKeyContext` clears it when the workflow
 *   resets.
 * - `loadTakenKeys` gets every key in use among the candidates, and their
 *   numbered variants (`<key>_<n>`), so a sheet's key can step to a free
 *   suffix. A failed lookup counts as nothing taken: the commit is still
 *   refused, naming the connector, if a key turns out to be in use.
 */
export function useEntityKeyAvailability(): {
  validateEntityKey: (key: string) => Promise<EntityKeyCheck>;
  loadTakenKeys: (
    candidates: string[],
    ownConnectorInstanceId?: string
  ) => Promise<ReadonlySet<string>>;
  sheetKeyContext: SheetKeyContext;
  startSheetKeyPick: () => ApplySheetKeyPick;
  resetSheetKeyContext: () => void;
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

  // Throws when the lookup fails; `loadTakenKeys` and the picks decide
  // what a failure means for them.
  const fetchTakenKeys = useCallback(
    async (
      candidates: string[],
      ownConnectorInstanceId?: string
    ): Promise<ReadonlySet<string>> => {
      const keys = [...new Set(candidates)];
      const taken = new Set<string>();
      for (let i = 0; i < keys.length; i += CONNECTOR_ENTITY_KEYS_IN_USE_MAX) {
        const { inUse } = await keysInUse({
          keys: keys.slice(i, i + CONNECTOR_ENTITY_KEYS_IN_USE_MAX),
          includeNumbered: true,
        });
        for (const r of inUse) {
          if (r.connectorInstanceId !== ownConnectorInstanceId) {
            taken.add(r.key);
          }
        }
      }
      return taken;
    },
    [keysInUse]
  );

  const loadTakenKeys = useCallback(
    async (
      candidates: string[],
      ownConnectorInstanceId?: string
    ): Promise<ReadonlySet<string>> => {
      try {
        return await fetchTakenKeys(candidates, ownConnectorInstanceId);
      } catch {
        return new Set();
      }
    },
    [fetchTakenKeys]
  );

  const [sheetKeyContext, setSheetKeyContext] = useState<SheetKeyContext>({});
  // Bumped by every pick and reset; a lookup applies only if it's current.
  const pickRef = useRef(0);

  const startSheetKeyPick = useCallback((): ApplySheetKeyPick => {
    // Claiming only bumps the pick: the current context stays until this
    // pick's lookup lands, so a re-pick whose workbook fails to load leaves
    // the live workbook's options (and the regions bound to them) as they were.
    const pick = ++pickRef.current;
    const current = (signal?: AbortSignal) =>
      pick === pickRef.current && !signal?.aborted;
    return async (workbook, workbookName, options = {}) => {
      if (!current(options.signal)) return;
      let takenKeys: ReadonlySet<string> | null;
      try {
        takenKeys = await fetchTakenKeys(
          sheetEntityKeyCandidates(workbook, workbookName),
          options.ownConnectorInstanceId
        );
      } catch {
        takenKeys = null;
      }
      if (!current(options.signal)) return;
      setSheetKeyContext((prev) => {
        if (takenKeys) return { workbookName, takenKeys };
        // A failed lookup keeps the same workbook's context; another
        // workbook's keys derive against its own name, nothing taken.
        if (prev.workbookName === workbookName) return prev;
        return { workbookName, takenKeys: new Set() };
      });
    };
  }, [fetchTakenKeys]);

  const resetSheetKeyContext = useCallback(() => {
    pickRef.current++;
    setSheetKeyContext({});
  }, []);

  return {
    validateEntityKey,
    loadTakenKeys,
    sheetKeyContext,
    startSheetKeyPick,
    resetSheetKeyContext,
  };
}
