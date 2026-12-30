import { useCallback, useEffect, useRef, useState } from "react";

import { labelToKey } from "@portalai/core/utils";

/**
 * @keep forms adopt it in #1481 slice 3
 *
 * The key field's helper text while its key follows the label (#1481). Once
 * the user edits the key, the form shows its own hint instead.
 */
export const KEY_FOLLOWS_LABEL_HELPER =
  "Filled in as you type; edit to choose your own.";

export type LabelKeyEvent =
  | { type: "keyEdited"; key: string }
  | { type: "reset"; locked: boolean };

/**
 * @keep forms adopt it in #1481 slice 3
 *
 * Whether the key follows the label after `event`: a typed key stops it, a
 * cleared key starts it again, and a reset follows unless the form edits an
 * existing object.
 */
export function nextFollowing(
  _following: boolean,
  event: LabelKeyEvent
): boolean {
  if (event.type === "reset") return !event.locked;
  return event.key === "";
}

export interface UseLabelKeyOptions {
  /** A change (the dialog opening, a new edit target) starts following again. */
  resetToken: unknown;
  /** An existing object's key never follows its label. */
  locked?: boolean;
  /** The form's derivation. Defaults to core's `labelToKey`. */
  derive?: (label: string) => string;
}

export interface LabelKeyBinding {
  following: boolean;
  /** The key to set after a label change, or `undefined` when not following. */
  keyForLabel: (label: string) => string | undefined;
  /** Record the user's edit to the key field. */
  keyEdited: (key: string) => void;
}

/**
 * @keep forms adopt it in #1481 slice 3
 *
 * The key follows the label as the user types it, until they edit the key
 * (#1481). The form keeps its own label and key state: on a label change it
 * sets the key to `keyForLabel(label)` when that's defined, and on a key
 * change it calls `keyEdited(key)`.
 */
export function useLabelKey({
  resetToken,
  locked = false,
  derive = labelToKey,
}: UseLabelKeyOptions): LabelKeyBinding {
  const followingRef = useRef(!locked);
  const [following, setFollowing] = useState(!locked);

  const apply = useCallback((event: LabelKeyEvent) => {
    followingRef.current = nextFollowing(followingRef.current, event);
    setFollowing(followingRef.current);
  }, []);

  useEffect(() => {
    apply({ type: "reset", locked });
  }, [apply, resetToken, locked]);

  const keyForLabel = useCallback(
    (label: string) =>
      followingRef.current && !locked ? derive(label) : undefined,
    [derive, locked]
  );

  const keyEdited = useCallback(
    (key: string) => {
      if (locked) return;
      apply({ type: "keyEdited", key });
    },
    [apply, locked]
  );

  return { following: following && !locked, keyForLabel, keyEdited };
}
