import React from "react";
import { useIsFetching } from "@tanstack/react-query";
import Box from "@mui/material/Box";
import TextField from "@mui/material/TextField";
import InputAdornment from "@mui/material/InputAdornment";
import Popover from "@mui/material/Popover";
import FormControlLabel from "@mui/material/FormControlLabel";
import Chip from "@mui/material/Chip";
import Badge from "@mui/material/Badge";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import Switch from "@mui/material/Switch";
import Divider from "@mui/material/Divider";
import SearchIcon from "@mui/icons-material/Search";
import FilterListIcon from "@mui/icons-material/FilterList";
import TuneIcon from "@mui/icons-material/Tune";
import SortIcon from "@mui/icons-material/Sort";
import ArrowUpwardIcon from "@mui/icons-material/ArrowUpward";
import ArrowDownwardIcon from "@mui/icons-material/ArrowDownward";
import CloseIcon from "@mui/icons-material/Close";
import FirstPageIcon from "@mui/icons-material/FirstPage";
import LastPageIcon from "@mui/icons-material/LastPage";
import ChevronLeftIcon from "@mui/icons-material/ChevronLeft";
import ChevronRightIcon from "@mui/icons-material/ChevronRight";
import IconButton from "@mui/material/IconButton";
import Select from "@mui/material/Select";
import MenuItem from "@mui/material/MenuItem";
import {
  Button,
  Typography,
  SearchableSelect,
  AsyncSearchableSelect,
  InfiniteScrollSelect,
  MultiSearchableSelect,
  MultiAsyncSearchableSelect,
  MultiInfiniteScrollSelect,
  StatusMessage,
} from "@portalai/core/ui";
import type {
  FetchPageParams,
  FetchPageResult,
  SelectOption,
} from "@portalai/core/ui";

import type {
  FilterExpression,
  ResolvedColumn,
} from "@portalai/core/contracts";
import {
  serializeFilterExpression,
  isFilterExpressionEmpty,
  countActiveConditions,
  createEmptyExpression,
  hasInvalidFilterValues,
  collectConditions,
  removeConditionByIndex,
  getOperatorLabel,
} from "../utils/advanced-filter-builder.util";
import { useResultsAnnouncer } from "../utils/results-announcer.util";
const AdvancedFilterBuilderLazy = React.lazy(() =>
  import("./AdvancedFilterBuilder.component").then((m) => ({
    default: m.AdvancedFilterBuilder,
  }))
);

// --- Configuration Types ---

export interface FilterOption {
  label: string;
  value: string;
}

interface BaseFilterConfig {
  field: string;
  label: string;
  defaultValue?: string[];
}

export interface SelectFilterConfig extends BaseFilterConfig {
  type: "select";
  options: FilterOption[];
}

export interface BooleanFilterConfig extends BaseFilterConfig {
  type: "boolean";
  /**
   * Where the filter renders. `"toolbar"` (#1072) is a one-click toggle beside
   * the Filter button instead of a switch in its popover: pressed sets
   * `["true"]`, unpressed clears the filter (never `"false"`). It's the same
   * filter state either way, so chips, `isFiltered`, persistence and the
   * results announcement treat it like any other filter. Default `"popover"`.
   */
  placement?: "popover" | "toolbar";
  /** #1072: an icon before a toolbar toggle's label. */
  icon?: React.ReactNode;
}

/** A boolean filter rendered as a toggle in the toolbar (#1072). */
export const isToolbarFilter = (
  config: FilterConfig | undefined
): config is BooleanFilterConfig =>
  config?.type === "boolean" && config.placement === "toolbar";

export interface NumberFilterConfig extends BaseFilterConfig {
  type: "number";
  min?: number;
  max?: number;
  placeholder?: string;
}

export interface TextFilterConfig extends BaseFilterConfig {
  type: "text";
  placeholder?: string;
}

export interface SearchableSelectFilterConfig extends BaseFilterConfig {
  type: "searchable-select";
  /** Static options for client-side filtering. */
  options?: FilterOption[];
  /** Async search callback. When provided, renders an AsyncSearchableSelect. */
  onSearch?: (query: string) => Promise<SelectOption[]>;
  /** Paginated fetch callback. When provided, renders an InfiniteScrollSelect. */
  fetchPage?: (params: FetchPageParams) => Promise<FetchPageResult>;
  /** Map of value → label for resolving display labels (used with async/paginated modes). */
  labelMap?: Record<string, string>;
}

export interface MultiSelectFilterConfig extends BaseFilterConfig {
  type: "multi-select";
  /** Static options for client-side filtering. Used when the full list is available upfront. */
  options?: FilterOption[];
  /** Async search callback. When provided, renders a MultiAsyncSearchableSelect. */
  onSearch?: (query: string) => Promise<SelectOption[]>;
  /** Paginated fetch callback for large option sets. When provided, renders a MultiInfiniteScrollSelect. */
  fetchPage?: (params: FetchPageParams) => Promise<FetchPageResult>;
  /** Map of value → label for resolving display labels of selected values (used with async/paginated modes). */
  labelMap?: Record<string, string>;
}

export type FilterConfig =
  | SelectFilterConfig
  | BooleanFilterConfig
  | NumberFilterConfig
  | TextFilterConfig
  | SearchableSelectFilterConfig
  | MultiSelectFilterConfig;

export interface SortFieldConfig {
  field: string;
  label: string;
}

// --- Hook ---

export interface PaginationPersistedState {
  search: string;
  filters: Record<string, string[]>;
  sortBy: string;
  sortOrder: "asc" | "desc";
  limit: number;
  advancedFilters?: FilterExpression;
}

export interface UsePaginationConfig {
  filters?: FilterConfig[];
  sortFields?: SortFieldConfig[];
  defaultSortBy?: string;
  defaultSortOrder?: "asc" | "desc";
  limit?: number;
  limitOptions?: number[];
  /** Pre-loaded state (e.g. from storage). Takes precedence over defaults. */
  initialValue?: PaginationPersistedState;
  /** Called whenever persisted state changes — use to save to storage. */
  onPersist?: (state: PaginationPersistedState) => void;
  /** Column definitions for the advanced filter builder. When provided, the builder UI is shown. */
  columnDefinitions?: ResolvedColumn[];
  /**
   * Pagination strategy (#433). `"offset"` (the default) is unchanged for
   * every existing consumer. `"keyset"` walks by opaque cursor instead, so
   * page cost stays flat at depth — offset pagination cannot, because the
   * planner abandons the sort index once the offset is large.
   *
   * Opt in only where the list can actually get big; keyset cannot serve an
   * arbitrary page jump, and the toolbar's First/Prev/Next/Last is exactly
   * the control set a cursor can.
   */
  mode?: "offset" | "keyset";
  /**
   * Debounce for the search box, in ms. Applies in both modes. Set to 0 to
   * commit synchronously.
   */
  searchDebounceMs?: number;
}

const NO_COLUMNS: ResolvedColumn[] = [];

export interface UsePaginationReturn {
  search: string;
  filters: Record<string, string[]>;
  advancedFilters: FilterExpression;
  sortBy: string;
  sortOrder: "asc" | "desc";
  offset: number;
  limit: number;
  total: number;
  setSearch: (value: string) => void;
  setFilter: (field: string, values: string[]) => void;
  setFilterValue: (field: string, value: string) => void;
  setAdvancedFilters: (expr: FilterExpression) => void;
  clearAdvancedFilters: () => void;
  setSortBy: (field: string) => void;
  setSortOrder: (order: "asc" | "desc") => void;
  toggleSortOrder: () => void;
  setOffset: (offset: number) => void;
  setLimit: (limit: number) => void;
  setTotal: (total: number) => void;
  queryParams: Record<string, string | number | boolean | undefined>;
  /**
   * #1059: whether the caller has narrowed the list — search text, a filter
   * moved off its configured default, or an advanced filter. An empty list
   * shows "no results" when this holds and its explainer otherwise; a filter
   * still at its default (the Catalog's `isActive`) doesn't count.
   */
  isFiltered: boolean;
  /** #1072: see `isOnlyFilter` in the hook. */
  isOnlyFilter: (field: string) => boolean;
  toolbarProps: PaginationToolbarProps;
  /** Cursor driving the current request in keyset mode; null on page one. */
  cursor: string | null;
  /**
   * Hand back the `nextCursor` from the latest response so `Next` has a
   * position to seek to. No-op in offset mode.
   */
  setNextCursor: (cursor: string | null) => void;
  /**
   * Put a page of rows into display order. Identity in offset mode and on a
   * forward keyset walk; on the inverted last-page walk it un-reverses the
   * rows the server returned. Consumers render `transformPage(rows)`.
   */
  transformPage: <T>(rows: T[]) => T[];
}

export function usePagination(
  config: UsePaginationConfig = {}
): UsePaginationReturn {
  const {
    filters: filterConfigs = [],
    sortFields = [],
    defaultSortBy = "created",
    defaultSortOrder = "asc",
    limit: defaultLimit = 10,
    limitOptions = [5, 10, 20, 50, 100],
    initialValue,
    onPersist,
    // A stable default: callers run effects on setAdvancedFilters, which
    // depends on it.
    columnDefinitions = NO_COLUMNS,
    mode = "offset",
    searchDebounceMs = 300,
  } = config;

  const keyset = mode === "keyset";

  // `search` is what the input shows; `committedSearch` is what the query
  // uses. Splitting them is the debounce: the box stays responsive while the
  // request waits for typing to settle.
  const [search, setSearchRaw] = React.useState(initialValue?.search ?? "");
  const [committedSearch, setCommittedSearch] = React.useState(
    initialValue?.search ?? ""
  );
  const [filters, setFilters] = React.useState<Record<string, string[]>>(() => {
    if (initialValue) return initialValue.filters;
    const initial: Record<string, string[]> = {};
    for (const fc of filterConfigs) {
      if (fc.defaultValue && fc.defaultValue.length > 0) {
        initial[fc.field] = fc.defaultValue;
      }
    }
    return initial;
  });
  const [sortBy, setSortByRaw] = React.useState(
    initialValue?.sortBy ?? defaultSortBy
  );
  const [sortOrder, setSortOrderRaw] = React.useState<"asc" | "desc">(
    initialValue?.sortOrder ?? defaultSortOrder
  );
  const [offset, setOffset] = React.useState(0);
  // ── Keyset walk state (#433) ──────────────────────────────────────
  // `cursor` drives the current request; `cursorStack` holds the cursors of
  // the pages behind us so Prev is an exact return rather than a re-seek.
  // `nextCursorRef` is whatever the last response handed back.
  const [cursor, setCursor] = React.useState<string | null>(null);
  const [cursorStack, setCursorStack] = React.useState<(string | null)[]>([]);
  const [pageNumber, setPageNumber] = React.useState(1);
  // The Last button is one click to the deepest position in the table. Rather
  // than seek there, flip the sort and take page one — then reverse the rows
  // back into display order.
  const [inverted, setInverted] = React.useState(false);
  const nextCursorRef = React.useRef<string | null>(null);
  const [limit, setLimitRaw] = React.useState(
    initialValue?.limit ?? defaultLimit
  );
  const [total, setTotal] = React.useState(0);
  // What the builder shows, and what the list is filtered by: they differ
  // only while a date in the builder is incomplete (#1398), when the list
  // keeps its last valid filter rather than sending an incomplete one.
  const [advancedFilters, setAdvancedFiltersRaw] =
    React.useState<FilterExpression>(
      () => initialValue?.advancedFilters ?? createEmptyExpression()
    );
  const [appliedAdvancedFilters, setAppliedAdvancedFilters] =
    React.useState<FilterExpression>(advancedFilters);

  const persistRef = React.useRef({
    search,
    filters,
    sortBy,
    sortOrder,
    limit,
    advancedFilters,
  });

  const persist = React.useCallback(
    (patch: Partial<PaginationPersistedState>) => {
      const next = { ...persistRef.current, ...patch };
      persistRef.current = next;
      onPersist?.(next);
    },
    [onPersist]
  );

  /**
   * Return to the first page. In keyset mode that means abandoning the walk
   * entirely — a cursor names a position in one specific ordering, so any
   * change to the query invalidates it.
   */
  const resetOffset = React.useCallback(() => {
    setOffset(0);
    setCursor(null);
    setCursorStack([]);
    setPageNumber(1);
    setInverted(false);
    nextCursorRef.current = null;
  }, []);

  const searchTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const commitSearch = React.useCallback(
    (value: string) => {
      setCommittedSearch(value);
      persist({ search: value });
      resetOffset();
    },
    [persist, resetOffset]
  );

  const setSearch = React.useCallback(
    (value: string) => {
      // The input updates now; the query waits. Before this, every keystroke
      // fired a full-scan list request.
      setSearchRaw(value);
      if (searchTimer.current) clearTimeout(searchTimer.current);
      if (searchDebounceMs <= 0) {
        commitSearch(value);
        return;
      }
      searchTimer.current = setTimeout(
        () => commitSearch(value),
        searchDebounceMs
      );
    },
    [commitSearch, searchDebounceMs]
  );

  React.useEffect(
    () => () => {
      if (searchTimer.current) clearTimeout(searchTimer.current);
    },
    []
  );

  const setFilter = React.useCallback(
    (field: string, values: string[]) => {
      setFilters((prev) => {
        const next = { ...prev, [field]: values };
        persist({ filters: next });
        return next;
      });
      resetOffset();
    },
    [resetOffset, persist]
  );

  /**
   * A cursor names a position in one specific ordering, so a sort change
   * invalidates it — the server would fail open to page one and the page
   * counter would drift. Offset mode keeps its existing behaviour (the
   * offset survives a sort change) so the other consumers are unaffected.
   */
  const resetWalkIfKeyset = React.useCallback(() => {
    if (keyset) resetOffset();
  }, [keyset, resetOffset]);

  const setSortBy = React.useCallback(
    (field: string) => {
      setSortByRaw(field);
      persist({ sortBy: field });
      resetWalkIfKeyset();
    },
    [persist, resetWalkIfKeyset]
  );

  const setSortOrder = React.useCallback(
    (order: "asc" | "desc") => {
      setSortOrderRaw(order);
      persist({ sortOrder: order });
      resetWalkIfKeyset();
    },
    [persist, resetWalkIfKeyset]
  );

  const toggleSortOrder = React.useCallback(() => {
    setSortOrderRaw((prev) => {
      const next = prev === "asc" ? "desc" : "asc";
      persist({ sortOrder: next });
      return next;
    });
    resetWalkIfKeyset();
  }, [persist, resetWalkIfKeyset]);

  const setLimit = React.useCallback(
    (value: number) => {
      setLimitRaw(value);
      persist({ limit: value });
      resetOffset();
    },
    [resetOffset, persist]
  );

  const currentPage = keyset ? pageNumber : Math.floor(offset / limit) + 1;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  /** Rows on the final page — a partial page when `total` isn't a multiple. */
  const lastPageSize = total % limit === 0 ? limit : total % limit;
  /** True while the inverted walk is still on the last page itself. */
  const atInvertedStart = inverted && cursorStack.length === 0;

  const setNextCursor = React.useCallback((next: string | null) => {
    nextCursorRef.current = next;
  }, []);

  /**
   * Follow the response's cursor. Page numbers move *against* the walk while
   * inverted, because that walk runs from the end of the list backwards.
   */
  const advanceCursor = React.useCallback(() => {
    const next = nextCursorRef.current;
    if (!next) return;
    setCursorStack((prev) => [...prev, cursor]);
    setCursor(next);
    setPageNumber((p) => p + (inverted ? -1 : 1));
    nextCursorRef.current = null;
  }, [cursor, inverted]);

  /** Return to the previous page by popping the stack — an exact return. */
  const retreatCursor = React.useCallback(() => {
    setCursorStack((prev) => {
      if (prev.length === 0) return prev;
      setCursor(prev[prev.length - 1]);
      setPageNumber((p) => p + (inverted ? 1 : -1));
      nextCursorRef.current = null;
      return prev.slice(0, -1);
    });
  }, [inverted]);

  const goToFirst = React.useCallback(() => {
    if (keyset) {
      resetOffset();
      return;
    }
    setOffset(0);
  }, [keyset, resetOffset]);

  const goToPrev = React.useCallback(() => {
    if (keyset) {
      // While inverted the cursor walks toward the start, so "previous page"
      // is the direction the cursor already travels.
      if (inverted) advanceCursor();
      else retreatCursor();
      return;
    }
    setOffset((prev) => Math.max(0, prev - limit));
  }, [keyset, inverted, advanceCursor, retreatCursor, limit]);

  const goToNext = React.useCallback(() => {
    if (keyset) {
      if (inverted) retreatCursor();
      else advanceCursor();
      return;
    }
    setOffset((prev) => Math.min((totalPages - 1) * limit, prev + limit));
  }, [keyset, inverted, advanceCursor, retreatCursor, limit, totalPages]);

  const goToLast = React.useCallback(() => {
    if (keyset) {
      // Don't seek to the deepest position — invert the sort and take page
      // one of the reversed list, which is the cheapest page there is.
      setInverted(true);
      setCursor(null);
      setCursorStack([]);
      setPageNumber(totalPages);
      nextCursorRef.current = null;
      return;
    }
    setOffset((totalPages - 1) * limit);
  }, [keyset, limit, totalPages]);

  const transformPage = React.useCallback(
    <T,>(rows: T[]): T[] => (inverted ? [...rows].reverse() : rows),
    [inverted]
  );

  // Build flat query params for the API
  const queryParams = React.useMemo(() => {
    const params: Record<string, string | number | boolean | undefined> = keyset
      ? {
          // Asking for exactly the final page's row count keeps the server's
          // `nextCursor` anchored on the right row; a full-width request
          // would anchor it past the page boundary and skip rows on the way
          // back.
          limit: atInvertedStart ? lastPageSize : limit,
          sortBy,
          sortOrder,
          // Walking the mirror ordering is what turns "last page" into "page
          // one". The server mirrors it (#649): flipping sortOrder here kept
          // NULLs last, so a nullable sort's last page showed the wrong rows.
          reverse: inverted ? "true" : undefined,
          cursor: cursor ?? undefined,
        }
      : {
          limit,
          offset,
          sortBy,
          sortOrder,
        };
    if (committedSearch) params.search = committedSearch;
    for (const [field, values] of Object.entries(filters)) {
      if (values.length === 0) continue;
      const config = filterConfigs.find((c) => c.field === field);
      if (config?.type === "boolean") {
        params[field] =
          values[0] === "true"
            ? true
            : values[0] === "false"
              ? false
              : undefined;
      } else if (config?.type === "number") {
        params[field] = Number(values[0]);
      } else if (config?.type === "multi-select") {
        params[field] = values.join(",");
      } else {
        params[field] = values[0];
      }
    }
    if (!isFilterExpressionEmpty(appliedAdvancedFilters)) {
      params.filters = serializeFilterExpression(appliedAdvancedFilters);
    }
    return params;
  }, [
    committedSearch,
    filters,
    filterConfigs,
    appliedAdvancedFilters,
    sortBy,
    sortOrder,
    offset,
    limit,
    keyset,
    cursor,
    inverted,
    atInvertedStart,
    lastPageSize,
  ]);

  /** The filters moved off their configured default, by field. */
  const changedFilterFields = React.useMemo(() => {
    const fields = new Set([
      ...Object.keys(filters),
      ...filterConfigs.map((c) => c.field),
    ]);
    const changed: string[] = [];
    for (const field of fields) {
      const current = [...(filters[field] ?? [])].sort();
      const config = filterConfigs.find((c) => c.field === field);
      const initial = [...(config?.defaultValue ?? [])].sort();
      if (JSON.stringify(current) !== JSON.stringify(initial)) {
        changed.push(field);
      }
    }
    return changed;
  }, [filters, filterConfigs]);

  const hasSearchOrAdvanced =
    search.trim() !== "" || !isFilterExpressionEmpty(appliedAdvancedFilters);

  const isFiltered = hasSearchOrAdvanced || changedFilterFields.length > 0;

  /**
   * #1072: whether `field` is the list's one active narrowing: moved off its
   * default, with no search, advanced filter or other filter changed. A list
   * uses it to give an empty page a filter-specific explanation.
   */
  const isOnlyFilter = React.useCallback(
    (field: string) =>
      !hasSearchOrAdvanced &&
      changedFilterFields.length === 1 &&
      changedFilterFields[0] === field,
    [hasSearchOrAdvanced, changedFilterFields]
  );

  const activeFilterCount = Object.values(filters).reduce(
    (count, values) => count + values.length,
    0
  );

  const setFilterValue = React.useCallback(
    (field: string, value: string) => {
      setFilters((prev) => {
        const next = { ...prev, [field]: value ? [value] : [] };
        persist({ filters: next });
        return next;
      });
      resetOffset();
    },
    [resetOffset, persist]
  );

  const setAdvancedFilters = React.useCallback(
    (expr: FilterExpression) => {
      setAdvancedFiltersRaw(expr);
      if (hasInvalidFilterValues(expr, columnDefinitions)) return;
      setAppliedAdvancedFilters(expr);
      persist({ advancedFilters: expr });
      resetOffset();
    },
    [resetOffset, persist, columnDefinitions]
  );

  const clearAdvancedFilters = React.useCallback(() => {
    const empty = createEmptyExpression();
    setAdvancedFiltersRaw(empty);
    setAppliedAdvancedFilters(empty);
    persist({ advancedFilters: empty });
    resetOffset();
  }, [resetOffset, persist]);

  const advancedFilterConditionCount = countActiveConditions(advancedFilters);

  const toolbarProps: PaginationToolbarProps = {
    search,
    onSearchChange: setSearch,
    filterConfigs,
    filters,
    onFilterValueChange: setFilterValue,
    onFilterChange: setFilter,
    activeFilterCount,
    sortFields,
    sortBy,
    onSortByChange: setSortBy,
    sortOrder,
    onSortOrderChange: setSortOrder,
    offset,
    limit,
    limitOptions,
    onLimitChange: setLimit,
    total,
    currentPage,
    totalPages,
    onFirst: goToFirst,
    onPrev: goToPrev,
    onNext: goToNext,
    onLast: goToLast,
    advancedFilters,
    appliedAdvancedFilters,
    onAdvancedFiltersChange: setAdvancedFilters,
    onAdvancedFiltersClear: clearAdvancedFilters,
    advancedFilterConditionCount,
    columnDefinitions,
  };

  return {
    search,
    filters,
    advancedFilters,
    sortBy,
    sortOrder,
    offset,
    limit,
    total,
    setSearch,
    setFilter,
    setFilterValue,
    setAdvancedFilters,
    clearAdvancedFilters,
    setSortBy,
    setSortOrder,
    toggleSortOrder,
    setOffset,
    setLimit,
    setTotal,
    queryParams,
    isFiltered,
    isOnlyFilter,
    toolbarProps,
    cursor,
    setNextCursor,
    transformPage,
  };
}

// --- Component ---

export interface PaginationToolbarProps {
  search: string;
  onSearchChange: (value: string) => void;
  filterConfigs: FilterConfig[];
  filters: Record<string, string[]>;
  onFilterValueChange: (field: string, value: string) => void;
  /** Set the full values array for a filter field (used by multi-select). */
  onFilterChange: (field: string, values: string[]) => void;
  activeFilterCount: number;
  sortFields: SortFieldConfig[];
  sortBy: string;
  onSortByChange: (field: string) => void;
  sortOrder: "asc" | "desc";
  onSortOrderChange: (order: "asc" | "desc") => void;
  offset: number;
  limit: number;
  limitOptions: number[];
  onLimitChange: (limit: number) => void;
  total: number;
  currentPage: number;
  totalPages: number;
  onFirst: () => void;
  onPrev: () => void;
  onNext: () => void;
  onLast: () => void;
  /** Advanced filter expression state. */
  advancedFilters?: FilterExpression;
  /**
   * The filter the list applies, when it differs from what the builder shows
   * (an incomplete date is held back, #1398). The chips show it, so they name
   * what the list is filtered by. Defaults to `advancedFilters`.
   */
  appliedAdvancedFilters?: FilterExpression;
  /** Called when advanced filters change. */
  onAdvancedFiltersChange?: (expr: FilterExpression) => void;
  /** Clear all advanced filters. */
  onAdvancedFiltersClear?: () => void;
  /** Number of active advanced filter conditions. */
  advancedFilterConditionCount?: number;
  /** Column definitions for the advanced filter builder. */
  columnDefinitions?: ResolvedColumn[];
  /** The search box's placeholder (#649). Default "Search...". */
  searchPlaceholder?: string;
  /** A ref to the search input, for a dialog that focuses it on open
   *  (`useDialogAutoFocus`). The toolbar never focuses itself (#988). */
  searchInputRef?: React.Ref<HTMLInputElement>;
  /**
   * The list's request is in flight (#794). After a user change, a load that
   * outlasts half a second is announced as "Loading results…". Defaults to
   * whether any query is fetching, since most lists' queries live in a
   * render-prop list below the toolbar.
   */
  loading?: boolean;
}

/** The search field's accessible name (#988): its placeholder, read as a
 *  label, without the trailing ellipsis a screen reader would speak. */
const searchName = (placeholder: string) =>
  placeholder.replace(/(\.\.\.|…)\s*$/, "").trim() || "Search";

export const PaginationToolbar = React.forwardRef<
  HTMLDivElement,
  PaginationToolbarProps
>(
  (
    {
      search,
      onSearchChange: onSearchChangeProp,
      searchPlaceholder = "Search...",
      searchInputRef,
      filterConfigs,
      filters,
      onFilterValueChange: onFilterValueChangeProp,
      onFilterChange: onFilterChangeProp,
      activeFilterCount,
      sortFields,
      sortBy,
      onSortByChange: onSortByChangeProp,
      sortOrder,
      onSortOrderChange: onSortOrderChangeProp,
      limit,
      limitOptions,
      onLimitChange: onLimitChangeProp,
      total,
      currentPage,
      totalPages,
      onFirst: onFirstProp,
      onPrev: onPrevProp,
      onNext: onNextProp,
      onLast: onLastProp,
      advancedFilters,
      appliedAdvancedFilters,
      onAdvancedFiltersChange: onAdvancedFiltersChangeProp,
      onAdvancedFiltersClear: onAdvancedFiltersClearProp,
      advancedFilterConditionCount = 0,
      columnDefinitions,
      loading: loadingProp,
    },
    ref
  ) => {
    // The chips name the filter the list applies (#1398 adversarial: they
    // showed a held-back incomplete date as "invalid").
    const chipFilters = appliedAdvancedFilters ?? advancedFilters;
    // #794: a change made through the toolbar is announced once its
    // results settle ("12 results, page 1 of 2"); arrival says nothing.
    const fetching = useIsFetching() > 0;
    const { announcement, markChange } = useResultsAnnouncer({
      loading: loadingProp ?? fetching,
      total,
      currentPage,
      totalPages,
    });
    const changed =
      <A extends unknown[]>(fn: ((...args: A) => void) | undefined) =>
      (...args: A) => {
        markChange();
        fn?.(...args);
      };
    const onSearchChange = changed(onSearchChangeProp);
    const onFilterValueChange = changed(onFilterValueChangeProp);
    const onFilterChange = changed(onFilterChangeProp);
    const onSortByChange = changed(onSortByChangeProp);
    const onSortOrderChange = changed(onSortOrderChangeProp);
    const onLimitChange = changed(onLimitChangeProp);
    const onFirst = changed(onFirstProp);
    const onPrev = changed(onPrevProp);
    const onNext = changed(onNextProp);
    const onLast = changed(onLastProp);
    const onAdvancedFiltersChange = onAdvancedFiltersChangeProp
      ? changed(onAdvancedFiltersChangeProp)
      : undefined;
    const onAdvancedFiltersClear = onAdvancedFiltersClearProp
      ? changed(onAdvancedFiltersClearProp)
      : undefined;

    // #1072: toolbar toggles render beside the Filter button; the rest stay
    // in its popover, whose badge counts only them.
    const toolbarFilters = filterConfigs.filter(isToolbarFilter);
    // `: boolean` stops TS inferring a predicate that would drop every
    // boolean filter (popover ones included) from the type.
    const popoverFilters = filterConfigs.filter(
      (c): boolean => !isToolbarFilter(c)
    );
    const popoverFilterCount =
      activeFilterCount -
      toolbarFilters.reduce(
        (count, c) => count + (filters[c.field]?.length ?? 0),
        0
      );

    const [filterAnchor, setFilterAnchor] = React.useState<HTMLElement | null>(
      null
    );
    const [sortAnchor, setSortAnchor] = React.useState<HTMLElement | null>(
      null
    );
    const [advFilterAnchor, setAdvFilterAnchor] =
      React.useState<HTMLElement | null>(null);

    // #794: each popover is a named dialog its button controls.
    const idBase = React.useId();
    const filtersId = `${idBase}-filters`;
    const sortId = `${idBase}-sort`;
    const advFiltersId = `${idBase}-advanced-filters`;
    const sortByLabelId = `${idBase}-sort-by`;
    const filterLabelId = (field: string) => `${idBase}-filter-${field}`;

    const filterOpen = Boolean(filterAnchor);
    const sortOpen = Boolean(sortAnchor);
    const advFilterOpen = Boolean(advFilterAnchor);

    const showAdvancedFilters =
      columnDefinitions && columnDefinitions.length > 0;

    return (
      <Box ref={ref} sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        <StatusMessage visuallyHidden message={announcement} />
        <Box
          sx={{
            display: "flex",
            alignItems: "center",
            gap: 1,
            flexWrap: "wrap",
          }}
        >
          {/* Search. No autoFocus (#988): on arrival focus goes to the page
              heading, which the route announcer focuses (#797). */}
          <TextField
            size="small"
            inputRef={searchInputRef}
            placeholder={searchPlaceholder}
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            slotProps={{
              // The name is the placeholder without its ellipsis, so a
              // scoped placeholder ("Search text columns") scopes it too.
              htmlInput: { "aria-label": searchName(searchPlaceholder) },
              input: {
                startAdornment: (
                  <InputAdornment position="start">
                    <SearchIcon fontSize="small" />
                  </InputAdornment>
                ),
                endAdornment: search ? (
                  <InputAdornment position="end">
                    <IconButton
                      size="small"
                      onClick={() => onSearchChange("")}
                      edge="end"
                      aria-label="Clear search"
                    >
                      <CloseIcon fontSize="small" />
                    </IconButton>
                  </InputAdornment>
                ) : undefined,
              },
            }}
            sx={{
              minWidth: { xs: 120, sm: 200 },
              flex: { xs: 1, sm: "unset" },
            }}
          />

          {/* #1072: quick toggles, one click each, outside the popover */}
          {toolbarFilters.map((config) => {
            const pressed = (filters[config.field] ?? [])[0] === "true";
            return (
              <Button
                key={config.field}
                variant={pressed ? "contained" : "outlined"}
                size="small"
                startIcon={config.icon}
                aria-pressed={pressed}
                onClick={() =>
                  onFilterValueChange(config.field, pressed ? "" : "true")
                }
              >
                {config.label}
              </Button>
            );
          })}

          {/* Filter Button */}
          {popoverFilters.length > 0 && (
            <>
              <Badge badgeContent={popoverFilterCount} color="primary">
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<FilterListIcon />}
                  onClick={(e) => setFilterAnchor(e.currentTarget)}
                  aria-haspopup="dialog"
                  aria-expanded={filterOpen}
                  aria-controls={filterOpen ? filtersId : undefined}
                  // The badge's count is part of the name (it starts with the
                  // visible label, WCAG 2.5.3).
                  aria-label={
                    popoverFilterCount > 0
                      ? `Filter, ${popoverFilterCount} active`
                      : undefined
                  }
                >
                  Filter
                </Button>
              </Badge>

              <Popover
                open={filterOpen}
                anchorEl={filterAnchor}
                onClose={() => setFilterAnchor(null)}
                anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
                transformOrigin={{ vertical: "top", horizontal: "left" }}
                slotProps={{
                  paper: {
                    id: filtersId,
                    role: "dialog",
                    "aria-label": "Filters",
                  } as React.HTMLAttributes<HTMLDivElement>,
                }}
              >
                <Box sx={{ p: 2, minWidth: 220 }}>
                  {popoverFilters.map((config, idx) => (
                    <Box key={config.field}>
                      {idx > 0 && <Divider sx={{ my: 1 }} />}
                      <Typography
                        variant="subtitle2"
                        sx={{ mb: 0.5 }}
                        id={filterLabelId(config.field)}
                      >
                        {config.label}
                      </Typography>

                      {config.type === "select" && (
                        <RadioGroup
                          aria-labelledby={filterLabelId(config.field)}
                          value={(filters[config.field] ?? [])[0] ?? ""}
                          onChange={(e) =>
                            onFilterValueChange(config.field, e.target.value)
                          }
                        >
                          {config.options.map((option) => (
                            <FormControlLabel
                              key={option.value}
                              value={option.value}
                              control={<Radio size="small" />}
                              label={option.label}
                            />
                          ))}
                        </RadioGroup>
                      )}

                      {config.type === "boolean" && (
                        <FormControlLabel
                          control={
                            <Switch
                              size="small"
                              // Named by the filter, not its Yes/No state.
                              slotProps={{
                                input: { "aria-label": config.label },
                              }}
                              checked={
                                (filters[config.field] ?? [])[0] === "true"
                              }
                              onChange={(e) =>
                                onFilterValueChange(
                                  config.field,
                                  e.target.checked ? "true" : "false"
                                )
                              }
                            />
                          }
                          label={
                            (filters[config.field] ?? [])[0] === "true"
                              ? "Yes"
                              : "No"
                          }
                        />
                      )}

                      {config.type === "number" && (
                        <TextField
                          size="small"
                          type="number"
                          fullWidth
                          placeholder={config.placeholder ?? "Enter a number"}
                          aria-label={config.label}
                          value={(filters[config.field] ?? [])[0] ?? ""}
                          onChange={(e) =>
                            onFilterValueChange(config.field, e.target.value)
                          }
                          slotProps={{
                            htmlInput: {
                              min: config.min,
                              max: config.max,
                            },
                          }}
                        />
                      )}

                      {config.type === "text" && (
                        <TextField
                          size="small"
                          fullWidth
                          placeholder={config.placeholder ?? "Enter a value"}
                          aria-label={config.label}
                          value={(filters[config.field] ?? [])[0] ?? ""}
                          onChange={(e) =>
                            onFilterValueChange(config.field, e.target.value)
                          }
                        />
                      )}

                      {config.type === "searchable-select" &&
                        (() => {
                          const singleProps = {
                            value: (filters[config.field] ?? [])[0] ?? null,
                            onChange: (val: string | null) =>
                              onFilterValueChange(config.field, val ?? ""),
                            placeholder: `Select ${config.label.toLowerCase()}...`,
                            size: "small" as const,
                          };
                          if (config.fetchPage) {
                            return (
                              <InfiniteScrollSelect
                                fetchPage={config.fetchPage}
                                {...singleProps}
                              />
                            );
                          }
                          if (config.onSearch) {
                            return (
                              <AsyncSearchableSelect
                                onSearch={config.onSearch}
                                {...singleProps}
                              />
                            );
                          }
                          return (
                            <SearchableSelect
                              options={config.options ?? []}
                              {...singleProps}
                            />
                          );
                        })()}

                      {config.type === "multi-select" &&
                        (() => {
                          const multiProps = {
                            value: filters[config.field] ?? [],
                            onChange: (values: string[]) =>
                              onFilterChange(config.field, values),
                            placeholder: `Select ${config.label.toLowerCase()}...`,
                            size: "small" as const,
                          };
                          if (config.fetchPage) {
                            return (
                              <MultiInfiniteScrollSelect
                                fetchPage={config.fetchPage}
                                {...multiProps}
                              />
                            );
                          }
                          if (config.onSearch) {
                            return (
                              <MultiAsyncSearchableSelect
                                onSearch={config.onSearch}
                                {...multiProps}
                              />
                            );
                          }
                          return (
                            <MultiSearchableSelect
                              options={config.options ?? []}
                              {...multiProps}
                            />
                          );
                        })()}
                    </Box>
                  ))}
                </Box>
              </Popover>
            </>
          )}

          {/* Sort Button */}
          {sortFields.length > 0 && (
            <>
              <Button
                variant="outlined"
                size="small"
                startIcon={<SortIcon />}
                onClick={(e) => setSortAnchor(e.currentTarget)}
                aria-haspopup="dialog"
                aria-expanded={sortOpen}
                aria-controls={sortOpen ? sortId : undefined}
              >
                Sort
              </Button>

              <Popover
                open={sortOpen}
                anchorEl={sortAnchor}
                onClose={() => setSortAnchor(null)}
                anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
                transformOrigin={{ vertical: "top", horizontal: "left" }}
                slotProps={{
                  paper: {
                    id: sortId,
                    role: "dialog",
                    "aria-label": "Sort",
                  } as React.HTMLAttributes<HTMLDivElement>,
                }}
              >
                <Box sx={{ p: 2, minWidth: 200 }}>
                  <Typography
                    variant="subtitle2"
                    sx={{ mb: 0.5 }}
                    id={sortByLabelId}
                  >
                    Sort by
                  </Typography>
                  <RadioGroup
                    aria-labelledby={sortByLabelId}
                    value={sortBy}
                    onChange={(e) => onSortByChange(e.target.value)}
                  >
                    {sortFields.map((field) => (
                      <FormControlLabel
                        key={field.field}
                        value={field.field}
                        control={<Radio size="small" />}
                        label={field.label}
                      />
                    ))}
                  </RadioGroup>

                  <Divider sx={{ my: 1 }} />

                  <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                    Direction
                  </Typography>
                  {/* #794: the direction's state is pressed, not only a
                      colour. */}
                  <ToggleButtonGroup
                    exclusive
                    size="small"
                    color="primary"
                    value={sortOrder}
                    onChange={(_e, value: "asc" | "desc" | null) => {
                      if (value) onSortOrderChange(value);
                    }}
                    aria-label="Sort direction"
                  >
                    <ToggleButton value="asc" aria-label="Ascending">
                      <ArrowUpwardIcon fontSize="small" />
                      Asc
                    </ToggleButton>
                    <ToggleButton value="desc" aria-label="Descending">
                      <ArrowDownwardIcon fontSize="small" />
                      Desc
                    </ToggleButton>
                  </ToggleButtonGroup>
                </Box>
              </Popover>
            </>
          )}

          {/* Advanced Filters Button */}
          {showAdvancedFilters && (
            <>
              <Badge
                badgeContent={advancedFilterConditionCount}
                color="secondary"
              >
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<TuneIcon />}
                  onClick={(e) => setAdvFilterAnchor(e.currentTarget)}
                  aria-haspopup="dialog"
                  aria-expanded={advFilterOpen}
                  aria-controls={advFilterOpen ? advFiltersId : undefined}
                  aria-label={
                    advancedFilterConditionCount > 0
                      ? `Advanced Filters, ${advancedFilterConditionCount} conditions`
                      : undefined
                  }
                >
                  Advanced Filters
                </Button>
              </Badge>

              <Popover
                open={advFilterOpen}
                anchorEl={advFilterAnchor}
                onClose={() => setAdvFilterAnchor(null)}
                anchorOrigin={{ vertical: "bottom", horizontal: "left" }}
                transformOrigin={{ vertical: "top", horizontal: "left" }}
                slotProps={{
                  paper: {
                    id: advFiltersId,
                    role: "dialog",
                    "aria-label": "Advanced filters",
                    sx: { maxHeight: "70vh", overflow: "auto" },
                  } as React.HTMLAttributes<HTMLDivElement>,
                }}
              >
                {advancedFilters && onAdvancedFiltersChange && (
                  <React.Suspense
                    fallback={
                      <Box sx={{ p: 2 }}>
                        <Typography variant="body2">Loading...</Typography>
                      </Box>
                    }
                  >
                    <AdvancedFilterBuilderLazy
                      expression={advancedFilters}
                      onChange={onAdvancedFiltersChange}
                      columnDefinitions={columnDefinitions!}
                    />
                  </React.Suspense>
                )}
              </Popover>
            </>
          )}

          {/* Spacer */}
          <Box sx={{ flex: 1, display: { xs: "none", sm: "block" } }} />

          {/* Pagination */}
          <Box
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 0.5,
              flexWrap: "wrap",
              ml: { xs: 0, sm: "auto" },
            }}
          >
            <Select
              size="small"
              value={limit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
              // Its only visible context is the page count beside it (#793).
              inputProps={{ "aria-label": "Rows per page" }}
              sx={{ minWidth: 70, "& .MuiSelect-select": { py: 0.5 } }}
            >
              {limitOptions.map((opt) => (
                <MenuItem key={opt} value={opt}>
                  {opt}
                </MenuItem>
              ))}
            </Select>

            <Typography variant="body2" sx={{ mx: 1, whiteSpace: "nowrap" }}>
              {currentPage} of {totalPages} ({total})
            </Typography>

            <IconButton
              size="small"
              onClick={onFirst}
              disabled={currentPage <= 1}
              aria-label="First page"
            >
              <FirstPageIcon fontSize="small" />
            </IconButton>
            <IconButton
              size="small"
              onClick={onPrev}
              disabled={currentPage <= 1}
              aria-label="Previous page"
            >
              <ChevronLeftIcon fontSize="small" />
            </IconButton>
            <IconButton
              size="small"
              onClick={onNext}
              disabled={currentPage >= totalPages}
              aria-label="Next page"
            >
              <ChevronRightIcon fontSize="small" />
            </IconButton>
            <IconButton
              size="small"
              onClick={onLast}
              disabled={currentPage >= totalPages}
              aria-label="Last page"
            >
              <LastPageIcon fontSize="small" />
            </IconButton>
          </Box>
        </Box>

        {/* Active filter chips */}
        {Object.entries(filters).some(([, values]) => values.length > 0) && (
          <Box sx={{ display: "flex", gap: 1, flexWrap: "wrap" }}>
            {Object.entries(filters).map(([field, values]) => {
              if (values.length === 0) return null;
              const config = filterConfigs.find((c) => c.field === field);
              const label = config?.label ?? field;
              const on = values[0] === "true" ? "Yes" : "No";

              if (config?.type === "boolean") {
                return (
                  <Chip
                    key={field}
                    // A toolbar toggle is only ever on, so its label says it all.
                    label={isToolbarFilter(config) ? label : `${label}: ${on}`}
                    size="small"
                    onDelete={() => onFilterValueChange(field, "")}
                  />
                );
              }

              if (config?.type === "multi-select") {
                return values.map((val) => {
                  const optLabel = config.options
                    ? config.options.find((o) => o.value === val)?.label
                    : config.labelMap?.[val];
                  return (
                    <Chip
                      key={`${field}-${val}`}
                      label={`${label}: ${optLabel ?? val}`}
                      size="small"
                      onDelete={() =>
                        onFilterChange(
                          field,
                          values.filter((v) => v !== val)
                        )
                      }
                    />
                  );
                });
              }

              if (config?.type === "searchable-select") {
                const optLabel = config.options
                  ? config.options.find((o) => o.value === values[0])?.label
                  : config.labelMap?.[values[0]];
                return (
                  <Chip
                    key={field}
                    label={`${label}: ${optLabel ?? values[0]}`}
                    size="small"
                    onDelete={() => onFilterValueChange(field, "")}
                  />
                );
              }

              if (config?.type === "number" || config?.type === "text") {
                return (
                  <Chip
                    key={field}
                    label={`${label}: ${values[0]}`}
                    size="small"
                    onDelete={() => onFilterValueChange(field, "")}
                  />
                );
              }

              const option =
                config?.type === "select"
                  ? config.options.find((o) => o.value === values[0])
                  : undefined;
              return (
                <Chip
                  key={field}
                  label={`${label}: ${option?.label ?? values[0]}`}
                  size="small"
                  onDelete={() => onFilterValueChange(field, "")}
                />
              );
            })}
          </Box>
        )}

        {/* Advanced filter chips */}
        {chipFilters &&
          countActiveConditions(chipFilters) > 0 &&
          onAdvancedFiltersChange && (
            <Box
              sx={{
                display: "flex",
                gap: 1,
                flexWrap: "wrap",
                alignItems: "center",
              }}
            >
              {collectConditions(chipFilters).map((cond, idx) => {
                const colDef = columnDefinitions?.find(
                  (c) => c.normalizedKey === cond.field
                );
                const label = colDef?.normalizedKey ?? cond.field;
                const opLabel = getOperatorLabel(cond.operator);
                const valueStr =
                  cond.value == null
                    ? ""
                    : Array.isArray(cond.value)
                      ? cond.value.join(", ")
                      : String(cond.value);
                const chipLabel = valueStr
                  ? `${label} ${opLabel} ${valueStr}`
                  : `${label} ${opLabel}`;

                return (
                  <Chip
                    key={`adv-${idx}`}
                    label={chipLabel}
                    size="small"
                    color="secondary"
                    variant="outlined"
                    onDelete={() => {
                      const updated = removeConditionByIndex(chipFilters, idx);
                      onAdvancedFiltersChange(updated);
                    }}
                  />
                );
              })}
              {onAdvancedFiltersClear && (
                <Chip
                  label="Clear all"
                  size="small"
                  variant="outlined"
                  onClick={onAdvancedFiltersClear}
                  onDelete={onAdvancedFiltersClear}
                  deleteIcon={<CloseIcon />}
                />
              )}
            </Box>
          )}
      </Box>
    );
  }
);
