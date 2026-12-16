import type { QueryKey } from "@tanstack/react-query";

import { queryKeys } from "../api/keys";

/**
 * What a change to who holds a group or role makes stale (#845): a member's
 * groups or roles, a group's members, or deleting a group or role. Shares
 * reach people through groups and roles, so the shareable objects (and their
 * `capabilities`) can change for anyone, the editor included; share lists
 * relabel or lose rows; and the caller's own capability map may change.
 * `extra` adds the call site's own keys. Pass the result as the call's
 * `invalidate` option (#985).
 */
export function accessChangeKeys(...extra: QueryKey[]): QueryKey[] {
  const keys: QueryKey[] = [
    ...extra,
    queryKeys.stations.root,
    queryKeys.portalResults.root,
    queryKeys.curatedViews.root,
    queryKeys.grants.root,
    queryKeys.organizations.current(),
  ];
  const seen = new Set<string>();
  return keys.filter((k) => {
    const id = JSON.stringify(k);
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
