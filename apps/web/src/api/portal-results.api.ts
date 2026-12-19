import type {
  PinDefinerChangeBody,
  PinDefinerChangeResponsePayload,
  PinDefinerPreviewResponsePayload,
  PinExposureResponsePayload,
  PinViewerSourceChoiceBody,
  PinViewerSourcesResponsePayload,
  PinResultBody,
  PinSourceBody,
  PortalResultGetResponsePayload,
  PortalResultListResponsePayload,
  PinDataResponse,
  UpdatePortalResultBody,
} from "@portalai/core/contracts";
import { VIZ_REFRESH_FRESHNESS_MS } from "@portalai/core/constants";
import type { PortalResult } from "@portalai/core/models";

import { useAuthQuery, useAuthMutation } from "../utils/api.util";
import { buildUrl } from "../utils/url.util";
import { isPinDataRefusal } from "../utils/pin-data.util";
import { queryKeys } from "./keys";
import type { QueryOptions } from "./types";

export type PortalResultsListParams = {
  stationId?: string;
  portalId?: string;
  search?: string;
  limit?: number;
  offset?: number;
  include?: string;
  /** #1070: comma-separated tag ids; pins carrying any of them. */
  tagIds?: string;
  /** #1072: only the caller's favorites. */
  favorite?: "true";
  /** The list sorts only by creation (#1081: the dashboard asks newest first). */
  sortBy?: "created";
  sortOrder?: "asc" | "desc";
};

/** #688: the list and GET are typed by the core contracts; each pin carries
 *  the caller's `capabilities` (share/write/delete) on it. */
export type PortalResultsListPayload = PortalResultListResponsePayload;
export type PortalResultPayload = PortalResultGetResponsePayload;

/** #1248: a viewer's choice of view for one source of a pin. */
export type ChooseViewerSourceVariables = PinViewerSourceChoiceBody & {
  key: string;
};

/** What pin/rename return: the row, without capabilities. */
export interface PortalResultMutationPayload {
  portalResult: PortalResult;
}

export const portalResults = {
  list: (
    params?: PortalResultsListParams,
    options?: QueryOptions<PortalResultsListPayload>
  ) =>
    useAuthQuery<PortalResultsListPayload>(
      queryKeys.portalResults.list(params),
      buildUrl("/api/portal-results", params),
      undefined,
      options
    ),

  get: (id: string, options?: QueryOptions<PortalResultPayload>) =>
    useAuthQuery<PortalResultPayload>(
      queryKeys.portalResults.get(id),
      buildUrl(`/api/portal-results/${encodeURIComponent(id)}`),
      undefined,
      options
    ),

  /**
   * #640: a pin's data, live, as its definer sees it (the pin stores none).
   * Cached for the widget freshness window, so revisiting a pin within it
   * doesn't re-run its query. A refusal the pin's state explains (no stored
   * query, a definer who lost access) isn't retried.
   */
  data: (id: string, options?: QueryOptions<PinDataResponse>) =>
    useAuthQuery<PinDataResponse>(
      queryKeys.portalResults.data(id),
      buildUrl(`/api/portal-results/${encodeURIComponent(id)}/data`),
      undefined,
      {
        staleTime: VIZ_REFRESH_FRESHNESS_MS,
        retry: (failureCount, error) =>
          !isPinDataRefusal(error) && failureCount < 3,
        ...options,
      }
    ),

  /**
   * #1248: whose access a pin's data runs with: the caller, a group, or each
   * viewer. Every change and choice below invalidates `portalResults.root`
   * at the call site, which refetches `data` too: a reader's execution only
   * changes through these mutations, so no per-execution cache key is needed.
   */
  setDefiner: (id: string) =>
    useAuthMutation<PinDefinerChangeResponsePayload, PinDefinerChangeBody>({
      url: `/api/portal-results/${encodeURIComponent(id)}/definer`,
      method: "PUT",
      onPermissionDenied: { invalidate: () => [queryKeys.portalResults.root] },
    }),

  /** #1248: a sample of the pin's data before and after a definer change. */
  previewDefiner: (id: string) =>
    useAuthMutation<PinDefinerPreviewResponsePayload, PinDefinerChangeBody>({
      url: `/api/portal-results/${encodeURIComponent(id)}/definer/preview`,
      onPermissionDenied: { invalidate: () => [queryKeys.portalResults.root] },
    }),

  /** #1248: the caller's sources for a pin that runs as each viewer. */
  viewerSources: (
    id: string,
    options?: QueryOptions<PinViewerSourcesResponsePayload>
  ) =>
    useAuthQuery<PinViewerSourcesResponsePayload>(
      queryKeys.portalResults.viewerSources(id),
      buildUrl(`/api/portal-results/${encodeURIComponent(id)}/viewer-sources`),
      undefined,
      options
    ),

  /** #1248: the caller's own choice of view for one source. */
  chooseViewerSource: (id: string) =>
    useAuthMutation<
      PinViewerSourcesResponsePayload,
      ChooseViewerSourceVariables
    >({
      url: ({ key }) =>
        `/api/portal-results/${encodeURIComponent(id)}/viewer-sources/${encodeURIComponent(key)}`,
      method: "PUT",
      body: ({ curatedViewId }) => ({ curatedViewId }),
      onPermissionDenied: { invalidate: () => [queryKeys.portalResults.root] },
    }),

  /** #1248: what the pin shows as its definer or group, per view. */
  exposure: (id: string, options?: QueryOptions<PinExposureResponsePayload>) =>
    useAuthQuery<PinExposureResponsePayload>(
      queryKeys.portalResults.exposure(id),
      buildUrl(`/api/portal-results/${encodeURIComponent(id)}/exposure`),
      undefined,
      options
    ),

  pin: () =>
    useAuthMutation<PortalResultMutationPayload, PinResultBody>({
      url: "/api/portal-results",
    }),

  /** #1389: pin a saved view or an entity, without a portal. */
  pinSource: () =>
    useAuthMutation<PortalResultMutationPayload, PinSourceBody>({
      url: "/api/portal-results/sources",
    }),

  rename: (id: string) =>
    useAuthMutation<PortalResultMutationPayload, UpdatePortalResultBody>({
      url: `/api/portal-results/${encodeURIComponent(id)}`,
      method: "PATCH",
      onPermissionDenied: { invalidate: () => [queryKeys.portalResults.root] },
    }),

  /**
   * Unpin (delete) a portal result. The id travels in the mutation
   * variables rather than being bound at hook-creation time: `PortalMessage`
   * renders many blocks whose pinned ids differ, so the id is only known at
   * click time. `rename` keeps the bound-id shape — its caller has a single
   * known id.
   */
  remove: () =>
    useAuthMutation<{ id: string }, { id: string }>({
      url: ({ id }) => `/api/portal-results/${encodeURIComponent(id)}`,
      method: "DELETE",
      body: () => undefined,
      onPermissionDenied: { invalidate: () => [queryKeys.portalResults.root] },
    }),
};
