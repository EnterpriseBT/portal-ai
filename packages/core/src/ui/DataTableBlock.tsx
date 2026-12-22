import React, { useState, useMemo } from "react";

import Box from "@mui/material/Box";
import InputAdornment from "@mui/material/InputAdornment";
import Table from "@mui/material/Table";
import TableBody from "@mui/material/TableBody";
import TableCell from "@mui/material/TableCell";
import TableContainer from "@mui/material/TableContainer";
import TableHead from "@mui/material/TableHead";
import TablePagination from "@mui/material/TablePagination";
import TableRow from "@mui/material/TableRow";
import TableSortLabel from "@mui/material/TableSortLabel";
import TextField from "@mui/material/TextField";
import SearchIcon from "@mui/icons-material/Search";
import { visuallyHidden } from "./visually-hidden.js";
import { DateTimeText } from "./DateTimeText.js";
import { NumberText } from "./NumberText.js";
import type { NumberDisplay } from "../utils/number-display.util.js";
import {
  isOffsetInstantString,
  columnZoneLabel,
  type DisplayZone,
} from "../utils/date-display.util.js";
import { compareDecimals, parseDecimal } from "../utils/decimal.util.js";

const DEFAULT_ROWS_PER_PAGE = 10;
const ROWS_PER_PAGE_OPTIONS = [5, 10, 25, 50, 100];

type SortDirection = "asc" | "desc";

function compareValues(a: unknown, b: unknown): number {
  if (a == null && b == null) return 0;
  if (a == null) return -1;
  if (b == null) return 1;

  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "boolean" && typeof b === "boolean")
    return Number(a) - Number(b);
  // #1349: a number column's value is a decimal string. localeCompare's
  // numeric mode reads "1.5" < "1.25" and "-10" > "-5", so order by value.
  // Numbers sort before other text, so a column mixing both still has one
  // consistent order (a numeric pair by value, a text pair by collation).
  const x =
    typeof a === "number" || typeof a === "string" ? parseDecimal(a) : null;
  const y =
    typeof b === "number" || typeof b === "string" ? parseDecimal(b) : null;
  if (x !== null && y !== null) return compareDecimals(x, y);
  if (x !== null) return -1;
  if (y !== null) return 1;

  return String(a).localeCompare(String(b), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

/** Server paging (#796): `rows` is the current page and the parent owns it. */
export interface DataTableBlockPaging {
  /** Total rows across all pages. */
  total: number;
  page: number;
  rowsPerPage: number;
  onPageChange: (page: number) => void;
  onRowsPerPageChange: (rowsPerPage: number) => void;
  /** A page is loading: the table reports `aria-busy`. */
  loading?: boolean;
  /** #1267: `total` is a lower bound; the label reads "of at least N". */
  totalIsLowerBound?: boolean;
  /** #1267: pages from this index on are reached only by Next (they lie past
   *  the saved rows). When the final page is among them, Last becomes "Go to
   *  last saved page" (the page before this index). Absent ⇒ every page can
   *  be jumped to. */
  sequentialFrom?: number;
  /** #1267: whether a next page exists, overriding the count (false at the
   *  end of a result whose total is a lower bound). */
  hasNext?: boolean;
  /** #1305: search over the whole result, on the server. Present ⇒ the
   *  search box shows beside the pager; the page is shown as given. */
  search?: DataTableBlockSearch;
  /** #1305: sort over the whole result, on the server. Present ⇒ headers
   *  sort; a click cycles ascending → descending → off (`column` null). */
  sort?: DataTableBlockSort;
}

/** #1305: a paged table's search, held by the parent. */
export interface DataTableBlockSearch {
  /** The text in the box. */
  value: string;
  /** The search the page shown answers, once typing has paused and it was
   *  asked for. What the table announces and says "no rows" for. Absent ⇒
   *  `value`. */
  applied?: string;
  onChange: (value: string) => void;
}

/** The search a paged table's rows answer. */
const appliedSearch = (paging: DataTableBlockPaging | undefined): string =>
  (paging?.search?.applied ?? paging?.search?.value ?? "").trim();

/** #1305: a paged table's sort, held by the parent. `column` null: the
 *  result's own order. */
export interface DataTableBlockSort {
  column: string | null;
  direction: SortDirection;
  onChange: (column: string | null, direction: SortDirection) => void;
}

const formatCount = (n: number): string => n.toLocaleString("en-US");

/** #1305: what a paged table announces once a search or sort's first page
 *  arrives. */
function viewAnnouncement(paging: DataTableBlockPaging): string {
  if (appliedSearch(paging)) {
    const n = formatCount(paging.total);
    if (paging.totalIsLowerBound) return `At least ${n} rows match`;
    return paging.total === 1 ? "1 row matches" : `${n} rows match`;
  }
  if (paging.sort?.column) {
    const direction =
      paging.sort.direction === "asc" ? "ascending" : "descending";
    return `Sorted by ${paging.sort.column}, ${direction}`;
  }
  return `Showing all ${formatCount(paging.total)} rows`;
}

export interface DataTableBlockProps {
  /** The table's accessible name (#794), also naming its search. */
  label: string;
  columns: string[];
  rows: Record<string, unknown>[];
  /** Server-paged mode (#796). Without `paging.search` / `paging.sort`
   *  (#1305), a partial result renders neither search nor sort. Absent ⇒
   *  client-side search, sort and paging over `rows`. */
  paging?: DataTableBlockPaging;
  /** The viewer's zone (#1407). Given, a column whose values are all
   *  instants with an offset shows them in it, its header naming the zone.
   *  Any other cell shows as returned. */
  zone?: DisplayZone;
  /** #1349: the displays of columns read from an entity's number column
   *  (`resultNumberDisplays`). A cell in one shows its value with the
   *  column's unit and decimal places; any other cell shows as returned. */
  numberDisplays?: Readonly<Record<string, NumberDisplay>>;
}

export const DataTableBlock: React.FC<DataTableBlockProps> = ({
  label,
  columns,
  rows,
  paging,
  zone,
  numberDisplays,
}) => {
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(DEFAULT_ROWS_PER_PAGE);
  const [sortColumn, setSortColumn] = useState<string | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("asc");
  const [search, setSearch] = useState("");

  // #1305: a server search or sort is announced once its first page arrives,
  // not on later page changes. The view's key is what was last announced.
  const serverView = paging && (paging.search || paging.sort);
  const viewKey = serverView
    ? JSON.stringify([
        appliedSearch(paging),
        paging.sort?.column ?? null,
        paging.sort?.direction ?? null,
      ])
    : "";
  const [announcedKey, setAnnouncedKey] = useState(viewKey);
  const [announcement, setAnnouncement] = useState("");
  if (serverView && !paging.loading && viewKey !== announcedKey) {
    setAnnouncedKey(viewKey);
    setAnnouncement(viewAnnouncement(paging));
  }
  const noMatches =
    !!appliedSearch(paging) && paging?.total === 0 && !paging.loading;

  const filteredRows = useMemo(() => {
    const term = search.trim().toLowerCase();
    // A server page is shown as given (#796): no client search over it.
    if (paging || !term) return rows;
    return rows.filter((row) =>
      columns.some((col) => {
        const val = row[col];
        if (val == null) return false;
        return String(val).toLowerCase().includes(term);
      })
    );
  }, [rows, columns, search, paging]);

  // #1407: columns of instants with an offset, read in the viewer's zone.
  // A column with any other value (free text, a zoneless date) is left as
  // returned, so a value is never reinterpreted.
  const instantColumns = useMemo(() => {
    if (!zone) return new Set<string>();
    return new Set(
      columns.filter((col) => {
        const values = rows
          .map((r) => r[col])
          .filter((v) => v != null && v !== "");
        return values.length > 0 && values.every(isOffsetInstantString);
      })
    );
  }, [zone, columns, rows]);
  const header = (col: string) =>
    zone && instantColumns.has(col) ? `${col} (${columnZoneLabel(zone)})` : col;

  const sortedRows = useMemo(() => {
    if (paging || !sortColumn) return filteredRows;
    const sorted = [...filteredRows].sort((a, b) =>
      compareValues(a[sortColumn], b[sortColumn])
    );
    return sortDirection === "desc" ? sorted.reverse() : sorted;
  }, [filteredRows, sortColumn, sortDirection, paging]);

  const displayRows = paging
    ? rows
    : sortedRows.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage);

  const handleSort = (col: string) => {
    if (sortColumn === col) {
      setSortDirection((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortColumn(col);
      setSortDirection("asc");
    }
    setPage(0);
  };

  const handleChangePage = (_event: unknown, newPage: number) => {
    if (paging) paging.onPageChange(newPage);
    else setPage(newPage);
  };

  const handleChangeRowsPerPage = (
    event: React.ChangeEvent<HTMLInputElement>
  ) => {
    const next = parseInt(event.target.value, 10);
    if (paging) {
      paging.onRowsPerPageChange(next);
      return;
    }
    setRowsPerPage(next);
    setPage(0);
  };

  const lastPage = paging
    ? Math.max(Math.ceil(paging.total / paging.rowsPerPage) - 1, 0)
    : 0;
  // A lower-bound total may be passed by the pages Next reaches. An exact
  // one is the count (#1305: a search can match fewer rows than a page).
  const pagingCount = !paging
    ? 0
    : !paging.totalIsLowerBound
      ? paging.total
      : Math.max(
          paging.total,
          (paging.page + 1) * paging.rowsPerPage + (paging.hasNext ? 1 : 0)
        );
  // When the final page lies past the saved rows, the furthest a jump can go
  // is the last saved page; Next goes on from there (#1267).
  const lastSavedPage =
    paging?.sequentialFrom !== undefined && lastPage >= paging.sequentialFrom
      ? Math.max(paging.sequentialFrom - 1, 0)
      : null;
  const actionSlots = paging
    ? {
        ...(paging.hasNext !== undefined
          ? { nextButton: { disabled: !paging.hasNext } }
          : {}),
        ...(lastSavedPage !== null
          ? {
              lastButton: {
                onClick: () => paging.onPageChange(lastSavedPage),
                disabled: paging.page >= lastSavedPage,
                "aria-label": "Go to last saved page",
                title: "Go to last saved page",
              },
            }
          : {}),
      }
    : {};
  const lowerBound = paging?.totalIsLowerBound ? "at least " : "";

  const pagination = (
    <TablePagination
      component="div"
      count={paging ? pagingCount : sortedRows.length}
      page={paging ? paging.page : page}
      onPageChange={handleChangePage}
      rowsPerPage={paging ? paging.rowsPerPage : rowsPerPage}
      onRowsPerPageChange={handleChangeRowsPerPage}
      rowsPerPageOptions={ROWS_PER_PAGE_OPTIONS}
      // A server-paged result can run to 100,000 rows: its ends are a click
      // away, not a thousand (#796).
      showFirstButton={paging != null}
      showLastButton={paging != null}
      slotProps={
        Object.keys(actionSlots).length ? { actions: actionSlots } : undefined
      }
      // A server total runs to six figures; group its digits.
      labelDisplayedRows={
        paging
          ? ({ from, to }) =>
              `${from.toLocaleString("en-US")}–${to.toLocaleString("en-US")} of ${lowerBound}${paging.total.toLocaleString("en-US")}`
          : undefined
      }
      data-testid="table-pagination"
    />
  );

  const handleSearchChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    if (paging?.search) {
      paging.search.onChange(event.target.value);
      return;
    }
    setSearch(event.target.value);
    setPage(0);
  };

  // #1305: a server sort cycles ascending → descending → off.
  const handleServerSort = (sort: DataTableBlockSort, col: string) => {
    if (sort.column !== col) sort.onChange(col, "asc");
    else if (sort.direction === "asc") sort.onChange(col, "desc");
    else sort.onChange(null, "asc");
  };

  const searchBox = (
    <TextField
      size="small"
      placeholder="Search..."
      value={paging?.search ? paging.search.value : search}
      onChange={handleSearchChange}
      slotProps={{
        htmlInput: { "aria-label": `Search ${label}` },
        input: {
          startAdornment: (
            <InputAdornment position="start">
              <SearchIcon fontSize="small" />
            </InputAdornment>
          ),
        },
      }}
      data-testid="table-search"
      sx={{ minWidth: 200 }}
    />
  );

  return (
    <Box sx={{ my: 1 }}>
      {serverView ? (
        // #1305: one polite status line for the whole lifetime of the table.
        <Box role="status" style={visuallyHidden}>
          {announcement}
        </Box>
      ) : null}
      {paging && !paging.search ? (
        pagination
      ) : (
        <Box
          sx={{
            display: rows.length || paging?.search ? "flex" : "none",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 1,
          }}
        >
          {searchBox}
          {paging
            ? !noMatches && pagination
            : sortedRows.length > ROWS_PER_PAGE_OPTIONS[0] && pagination}
        </Box>
      )}
      <TableContainer>
        <Table
          size="small"
          stickyHeader
          aria-busy={paging?.loading ? true : undefined}
        >
          <caption style={visuallyHidden}>{label}</caption>
          <TableHead>
            <TableRow>
              {columns.map((col) =>
                paging?.sort ? (
                  <TableCell
                    key={col}
                    sx={{ fontWeight: 600 }}
                    sortDirection={
                      paging.sort.column === col ? paging.sort.direction : false
                    }
                  >
                    <TableSortLabel
                      active={paging.sort.column === col}
                      direction={
                        paging.sort.column === col
                          ? paging.sort.direction
                          : "asc"
                      }
                      onClick={() => handleServerSort(paging.sort!, col)}
                    >
                      {header(col)}
                    </TableSortLabel>
                  </TableCell>
                ) : paging ? (
                  <TableCell key={col} sx={{ fontWeight: 600 }}>
                    {header(col)}
                  </TableCell>
                ) : (
                  <TableCell
                    key={col}
                    sx={{ fontWeight: 600 }}
                    // MUI renders this as aria-sort on the header (#794).
                    sortDirection={sortColumn === col ? sortDirection : false}
                  >
                    <TableSortLabel
                      active={sortColumn === col}
                      direction={sortColumn === col ? sortDirection : "asc"}
                      onClick={() => handleSort(col)}
                    >
                      {header(col)}
                    </TableSortLabel>
                  </TableCell>
                )
              )}
            </TableRow>
          </TableHead>
          <TableBody>
            {noMatches ? (
              <TableRow>
                <TableCell colSpan={columns.length}>
                  No rows match your search.
                </TableCell>
              </TableRow>
            ) : null}
            {displayRows.map((row, rowIdx) => (
              <TableRow key={rowIdx}>
                {columns.map((col) => (
                  <TableCell key={col}>
                    {zone &&
                    instantColumns.has(col) &&
                    isOffsetInstantString(row[col]) ? (
                      <DateTimeText
                        value={row[col] as string}
                        zone={zone}
                        variant="absolute-bare"
                      />
                    ) : row[col] == null ? (
                      ""
                    ) : numberDisplays?.[col] &&
                      (typeof row[col] === "string" ||
                        typeof row[col] === "number") ? (
                      <NumberText
                        value={row[col] as string | number}
                        display={numberDisplays[col]}
                      />
                    ) : (
                      String(row[col])
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
    </Box>
  );
};
