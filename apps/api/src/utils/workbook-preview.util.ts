/**
 * Shared workbook preview helpers used by both the file-upload and
 * google-sheets pipelines. The two pipelines hand a `WorkbookData` to
 * the same RegionEditor, so the preview shape (inline-or-sliced sheets,
 * rectangle slicing) lives here as one source of truth.
 *
 * `inflateSheetPreviewFromChunks` and `sliceSheetRectangleFromChunks` read
 * the chunked Redis cache (see workbook-cache.service.ts and
 * docs/LARGE_FILE_PARSE_STREAMING.plan.md), so memory stays bounded
 * regardless of total workbook size.
 */

import type { MergedRange, WorkbookData } from "@portalai/spreadsheet-parsing";

import { ApiCode } from "../constants/api-codes.constants.js";
import { environment } from "../environment.js";
import { ApiError } from "../services/http.service.js";
import type {
  ChunkCell,
  ChunkRow,
  SessionMeta,
  SessionWriter,
  SheetChunkMeta,
} from "../services/workbook-cache.service.js";
import { WorkbookCacheService } from "../services/workbook-cache.service.js";
import { stripNul } from "./nul-character.util.js";

/** A preview-shape sheet — what the parse-session / select-sheet routes return. */
export interface PreviewSheet {
  id: string;
  name: string;
  dimensions: { rows: number; cols: number };
  cells: (string | number | null)[][];
}

/** Stable sheet id the client uses to address a tab. */
export function sheetId(index: number, name: string): string {
  // #805: the id lands in layout plans (jsonb), which can't hold U+0000.
  const slug = stripNul(name).replace(/\s+/g, "_").toLowerCase();
  return `sheet_${index}_${slug}`;
}

export interface SliceQuery {
  rowStart: number;
  rowEnd: number;
  colStart: number;
  colEnd: number;
}

export interface SliceResult {
  cells: (string | number | null)[][];
  rowStart: number;
  colStart: number;
}

// ── Chunked-cache readers (file-upload pipeline) ───────────────────────────

/** Coerce a chunk cell to the preview-shape JSON union. */
function chunkCellToPreviewCell(cell: ChunkCell): string | number | null {
  if (cell === null) return null;
  if (typeof cell === "string") return cell;
  if (typeof cell === "number") return cell;
  if (typeof cell === "boolean") return cell ? "TRUE" : "FALSE";
  return String(cell);
}

/**
 * Look up a sheet in the session meta by its minted `sheetId`.
 */
export function findSheetMetaById(
  meta: SessionMeta,
  id: string
): SheetChunkMeta | undefined {
  return meta.sheets.find((s) => s.sheetId === id);
}

/**
 * Build a dense preview grid for one sheet by reading every row chunk
 * back from the cache. Sheets over `inlineCellsMax` short-circuit with
 * `cells: []` so the caller never pulls them from Redis.
 */
export async function inflateSheetPreviewFromChunks(
  prefix: string,
  sheetMeta: SheetChunkMeta,
  inlineCellsMax: number
): Promise<{ sheet: PreviewSheet; sliced: boolean }> {
  const { sheetId: id, name, rowCount, colCount } = sheetMeta;
  const totalCells = rowCount * colCount;
  const sliced = totalCells > inlineCellsMax;

  if (sliced) {
    return {
      sheet: {
        id,
        name,
        dimensions: { rows: rowCount, cols: colCount },
        cells: [],
      },
      sliced: true,
    };
  }

  const cells: (string | number | null)[][] = [];
  for await (const row of WorkbookCacheService.readRows(
    prefix,
    id,
    0,
    rowCount
  )) {
    const dense: (string | number | null)[] = new Array(colCount);
    for (let c = 0; c < colCount; c++) {
      dense[c] = chunkCellToPreviewCell(row[c] ?? null);
    }
    cells.push(dense);
  }

  return {
    sheet: { id, name, dimensions: { rows: rowCount, cols: colCount }, cells },
    sliced: false,
  };
}

/**
 * Slice a rectangle out of a chunked sheet. Reads only the row chunks
 * that intersect the requested range — no full-sheet load.
 */
export async function sliceSheetRectangleFromChunks(
  prefix: string,
  sheetMeta: SheetChunkMeta,
  query: SliceQuery
): Promise<SliceResult> {
  const { sheetId: id, rowCount, colCount } = sheetMeta;

  const rowStart = Math.max(0, Math.min(query.rowStart, rowCount));
  const rowEnd = Math.max(0, Math.min(query.rowEnd, rowCount));
  const colStart = Math.max(0, Math.min(query.colStart, colCount));
  const colEnd = Math.max(0, Math.min(query.colEnd, colCount));

  if (rowEnd <= rowStart || colEnd <= colStart) {
    return { cells: [], rowStart, colStart };
  }

  const rows = rowEnd - rowStart;
  const cols = colEnd - colStart;
  if (rows * cols > environment.FILE_UPLOAD_SLICE_CELLS_MAX) {
    throw new ApiError(
      400,
      ApiCode.FILE_UPLOAD_SLICE_TOO_LARGE,
      `Slice of ${rows * cols} cells exceeds ${environment.FILE_UPLOAD_SLICE_CELLS_MAX}`
    );
  }

  const out: (string | number | null)[][] = [];
  for await (const row of WorkbookCacheService.readRows(
    prefix,
    id,
    rowStart,
    rowEnd
  )) {
    const projected: (string | number | null)[] = new Array(cols);
    for (let c = 0; c < cols; c++) {
      projected[c] = chunkCellToPreviewCell(row[colStart + c] ?? null);
    }
    out.push(projected);
  }

  return { cells: out, rowStart, colStart };
}

/**
 * Bridge from a sparse `SheetData` (legacy shape) to dense row chunks on a
 * `SessionWriter`. Used by connectors whose source produces a fully-resolved
 * `WorkbookData` (e.g. google-sheets — the API response is already JSON, so
 * the per-cell mapping has to land in memory before we can transcribe). The
 * caller is responsible for `writer.finishSheet(sheetId, ...)` — this
 * function only emits row chunks and reports stats.
 *
 * Memory cost during transcription is O(maxCol × STAGE_SIZE) — bounded
 * regardless of sheet size — plus the O(populated cells) the source
 * `SheetData` already holds.
 */
export async function writeSheetDataToChunks(
  sheet: WorkbookData["sheets"][number],
  sheetId: string,
  writer: SessionWriter
): Promise<{
  rowCount: number;
  colCount: number;
  merges: MergedRange[];
}> {
  const { rows, cols } = sheet.dimensions;
  const sortedCells = [...sheet.cells].sort(
    (a, b) => a.row - b.row || a.col - b.col
  );

  const STAGE = 256;
  let stage: ChunkRow[] = [];
  let cellIdx = 0;

  for (let r = 1; r <= rows; r++) {
    const denseRow: ChunkCell[] = new Array(cols).fill(null);
    while (cellIdx < sortedCells.length && sortedCells[cellIdx]!.row === r) {
      const c = sortedCells[cellIdx]!;
      if (c.col >= 1 && c.col <= cols) {
        const v = c.value;
        if (v === null || v === undefined) {
          denseRow[c.col - 1] = null;
        } else if (v instanceof Date) {
          denseRow[c.col - 1] = v.toISOString();
        } else if (
          typeof v === "string" ||
          typeof v === "number" ||
          typeof v === "boolean"
        ) {
          denseRow[c.col - 1] = v;
        } else {
          denseRow[c.col - 1] = String(v);
        }
      }
      cellIdx++;
    }
    stage.push(denseRow);
    if (stage.length >= STAGE) {
      await writer.appendRows(sheetId, stage);
      stage = [];
    }
  }
  if (stage.length > 0) {
    await writer.appendRows(sheetId, stage);
  }

  const merges: MergedRange[] = [];
  for (const cell of sheet.cells) {
    if (cell.merged) merges.push(cell.merged);
  }
  return { rowCount: rows, colCount: cols, merges };
}
