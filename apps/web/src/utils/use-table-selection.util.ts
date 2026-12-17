import { useCallback, useMemo, useState } from "react";

import { BULK_ACTION_MAX_IDS, type BulkSelection } from "@portalai/core/models";
import type { DataTableSelection } from "@portalai/core/ui";

/** The list query a filter selection replays (#1304). */
export interface TableFilterQuery {
  search?: string;
  filters?: string;
  isValid?: boolean;
}

export interface TableSelectionState {
  selectedIds: ReadonlySet<string>;
  allMatching: boolean;
}

const EMPTY: TableSelectionState = {
  selectedIds: new Set(),
  allMatching: false,
};

export interface TableSelection {
  /** Pass to `DataTable`'s `selection`. */
  selection: DataTableSelection;
  allMatching: boolean;
  /** Rows selected: the ids, or `totalMatching` when all matching are. */
  count: (totalMatching?: number) => number;
  /** More ids than one start may send (#1304: 500), and not all matching. */
  overCap: boolean;
  selectAllMatching: () => void;
  clear: () => void;
  /** What a start sends: a filter when all matching are selected, else ids. */
  toBulkSelection: (filter?: TableFilterQuery) => BulkSelection;
}

/**
 * #1304: a table's row selection. It clears whenever `resetKey` changes (the
 * caller derives it from the list's search, filter and scope, so a selection
 * never outlives the rows it was made over) and when the caller clears it
 * after an action starts.
 */
export function useTableSelection(resetKey: string): TableSelection {
  const [state, setState] = useState<TableSelectionState>(EMPTY);
  // Adjust state during render, not in an effect (ClearEntityRecordsDialog
  // precedent): the stale selection never renders.
  const [prevKey, setPrevKey] = useState(resetKey);
  if (prevKey !== resetKey) {
    setPrevKey(resetKey);
    setState(EMPTY);
  }

  const clear = useCallback(() => setState(EMPTY), []);
  const selectAllMatching = useCallback(
    () => setState({ selectedIds: new Set(), allMatching: true }),
    []
  );

  return useMemo(
    () => ({
      selection: {
        selectedIds: state.selectedIds,
        allMatching: state.allMatching,
        onChange: setState,
      },
      allMatching: state.allMatching,
      count: (totalMatching?: number) =>
        state.allMatching ? (totalMatching ?? 0) : state.selectedIds.size,
      overCap:
        !state.allMatching && state.selectedIds.size > BULK_ACTION_MAX_IDS,
      selectAllMatching,
      clear,
      toBulkSelection: (filter?: TableFilterQuery): BulkSelection =>
        state.allMatching && filter
          ? {
              kind: "filter",
              ...(filter.search ? { search: filter.search } : {}),
              ...(filter.filters ? { filters: filter.filters } : {}),
              ...(filter.isValid !== undefined
                ? { isValid: filter.isValid }
                : {}),
            }
          : { kind: "ids", ids: [...state.selectedIds] },
    }),
    [state, clear, selectAllMatching]
  );
}

/** The bar's reason when a selection holds more ids than a start may send. */
export const OVER_CAP_REASON = `Select up to ${BULK_ACTION_MAX_IDS.toLocaleString()} rows at a time`;
