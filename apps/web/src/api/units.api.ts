import type {
  UnitCreateRequestBody,
  UnitListQuery,
  UnitListResponsePayload,
  UnitResponsePayload,
  UnitUpdateRequestBody,
} from "@portalai/core/contracts";

import { useAuthMutation, useAuthQuery } from "../utils/api.util";
import { buildUrl } from "../utils/url.util";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";

const UNITS_URL = "/api/units";
const unitUrl = (id: string) => `${UNITS_URL}/${encodeURIComponent(id)}`;

/** A refused write means the caller's access changed or the unit is gone
 *  (#688/#713): refetch the units so the gates and rows re-render. */
const onPermissionDenied = { invalidate: () => [queryKeys.units.root] };

/** The organization's own named units (#1349). Every member reads them;
 *  writes need `org.write`. */
export const units = {
  list: (
    params: UnitListQuery = {},
    options?: QueryOptions<UnitListResponsePayload>
  ) =>
    useAuthQuery<UnitListResponsePayload>(
      queryKeys.units.list(params),
      buildUrl(UNITS_URL, params),
      undefined,
      options
    ),

  create: () =>
    useAuthMutation<UnitResponsePayload, UnitCreateRequestBody>({
      url: UNITS_URL,
      method: "POST",
    }),

  /** Rename or re-suffix; the key never changes. */
  update: () =>
    useAuthMutation<
      UnitResponsePayload,
      { id: string; body: UnitUpdateRequestBody }
    >({
      url: (v) => unitUrl(v.id),
      method: "PATCH",
      body: (v) => v.body,
      onPermissionDenied,
    }),

  /** Refused with `409 UNIT_IN_USE` while a column definition uses it. */
  remove: () =>
    useAuthMutation<void, { id: string }>({
      url: (v) => unitUrl(v.id),
      method: "DELETE",
      body: () => undefined,
      onPermissionDenied,
    }),
};

/** What a unit write refreshes: the units, the column definitions that show
 *  a unit's label, and Settings → Activity, which records it. */
export const unitSaveKeys = () => [
  queryKeys.units.root,
  queryKeys.columnDefinitions.root,
  queryKeys.auditLog.root,
];
