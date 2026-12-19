import type {
  PeriodSetCreateRequest,
  PeriodSetGetResponse,
  PeriodSetListResponse,
  PeriodSetPeriodsQuery,
  PeriodSetPeriodsResponse,
  PeriodSetUpdateRequest,
} from "@portalai/core/contracts";

import { useAuthMutation, useAuthQuery } from "../utils/api.util";
import { buildUrl } from "../utils/url.util";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";

const PERIOD_SETS_URL = "/api/organization/period-sets";
const setUrl = (id: string) => `${PERIOD_SETS_URL}/${encodeURIComponent(id)}`;

/** A refused write means the caller's access changed or the set is gone
 *  (#688/#713): refetch the calendar so the gates and rows re-render. */
const onPermissionDenied = { invalidate: () => [queryKeys.periodSets.root] };

/** The organization's fiscal calendar and period sets (#1350). Every member
 *  reads them; writes need `org.write`. */
export const periodSets = {
  /** The org's own sets with their spans, the built-ins, and the marked
   *  fiscal year's key. */
  list: (options?: QueryOptions<PeriodSetListResponse>) =>
    useAuthQuery<PeriodSetListResponse>(
      queryKeys.periodSets.list(),
      PERIOD_SETS_URL,
      undefined,
      options
    ),

  /** A stored set's periods overlapping `[from, to]`, at most 500. */
  periods: (
    id: string,
    params: PeriodSetPeriodsQuery,
    options?: QueryOptions<PeriodSetPeriodsResponse>
  ) =>
    useAuthQuery<PeriodSetPeriodsResponse>(
      queryKeys.periodSets.periods(id, params),
      buildUrl(`${setUrl(id)}/periods`, params),
      undefined,
      options
    ),

  create: () =>
    useAuthMutation<PeriodSetGetResponse, PeriodSetCreateRequest>({
      url: PERIOD_SETS_URL,
      method: "POST",
      onPermissionDenied,
    }),

  /** Rename, redefine, or mark or unmark as the fiscal year. */
  update: () =>
    useAuthMutation<
      PeriodSetGetResponse,
      { id: string; body: PeriodSetUpdateRequest }
    >({
      url: (v) => setUrl(v.id),
      method: "PATCH",
      body: (v) => v.body,
      onPermissionDenied,
    }),

  /** Refused with `409 PERIOD_SET_IN_USE` while anything uses the set. */
  remove: () =>
    useAuthMutation<void, { id: string }>({
      url: (v) => setUrl(v.id),
      method: "DELETE",
      body: () => undefined,
      onPermissionDenied,
    }),
};

/** What a period-set write refreshes: the calendar, and Settings → Activity,
 *  which records it. */
export const periodSetSaveKeys = () => [
  queryKeys.periodSets.root,
  queryKeys.auditLog.root,
];
