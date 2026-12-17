import type {
  BulkActionStartRequest,
  BulkActionStartResponse,
} from "@portalai/core/contracts";

import { useAuthMutation } from "../utils/api.util";
import { queryKeys } from "./keys";

/**
 * #1304: bulk actions over a table's selection — the `sdk.bulkActions`
 * domain. `start` answers 202 with the `bulk_action` job; the caller follows
 * it to completion (`useStartBulkAction`).
 */
export const bulkActions = {
  start: () =>
    useAuthMutation<BulkActionStartResponse, BulkActionStartRequest>({
      url: "/api/bulk-actions",
      method: "POST",
      // A 403 or 404 means the caller's access to the rows changed: refetch
      // them so the bar's gates re-render.
      onPermissionDenied: {
        invalidate: (v) =>
          v.target.kind === "entity_record"
            ? [queryKeys.entityRecords.root, queryKeys.connectorEntities.root]
            : [queryKeys.members.root, queryKeys.invitations.root],
      },
    }),
};
