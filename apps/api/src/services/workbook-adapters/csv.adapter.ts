import type { Readable } from "node:stream";

import chardet from "chardet";
import { parse } from "csv-parse";

import type { ChunkRow, SessionWriter } from "../workbook-cache.service.js";

const DETECTION_CHUNK_SIZE = 4096;
const CANDIDATE_DELIMITERS = [",", "\t", ";", "|"];

function detectDelimiter(sample: string): string {
  let best = ",";
  let bestCount = 0;
  for (const d of CANDIDATE_DELIMITERS) {
    const count = sample.split(d).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = d;
    }
  }
  return best;
}

const UTF16_LE_MARK = Buffer.from([0xff, 0xfe]);
const UTF16_BE_MARK = Buffer.from([0xfe, 0xff]);
const BYTE_ORDER_MARKS = [
  Buffer.from([0xef, 0xbb, 0xbf]), // UTF-8
  UTF16_LE_MARK,
  UTF16_BE_MARK,
];

/**
 * #1458: csv-parse reads UTF-8 and UTF-16 LE by their byte-order marks, but
 * not UTF-16 BE. A BE source is byte-swapped into LE on the way in (its mark
 * becomes the LE one), carrying an odd trailing byte into the next chunk.
 */
function utf16BeToLe(): (chunk: Buffer) => Buffer {
  let carry: Buffer | null = null;
  return (chunk) => {
    const buf = carry ? Buffer.concat([carry, chunk]) : chunk;
    const even = buf.length - (buf.length % 2);
    carry = even < buf.length ? Buffer.from(buf.subarray(even)) : null;
    return Buffer.from(buf.subarray(0, even)).swap16();
  };
}

function startsWith(buf: Buffer, mark: Buffer): boolean {
  return buf.subarray(0, mark.length).equals(mark);
}

/**
 * #1458: the detection sample as the parser will read it, so delimiter
 * detection counts characters, not bytes: a UTF-16 code unit such as 'л'
 * (3B 04) would otherwise count as a ';'. The mark is dropped.
 */
function decodeSample(sample: Buffer): string {
  const utf16 = (buf: Buffer) => buf.subarray(0, buf.length - (buf.length % 2));
  if (startsWith(sample, UTF16_LE_MARK)) {
    return utf16(sample.subarray(UTF16_LE_MARK.length)).toString("utf16le");
  }
  if (startsWith(sample, UTF16_BE_MARK)) {
    return Buffer.from(utf16(sample.subarray(UTF16_BE_MARK.length)))
      .swap16()
      .toString("utf16le");
  }
  return sample.toString("utf-8");
}

export interface ConfiguredCsvStream {
  parser: AsyncIterable<string[]>;
  delimiter: string;
  encoding: string;
  empty: boolean;
}

/**
 * Read a detection sample to pick encoding + delimiter, then wire the rest of
 * the source into a csv-parse stream. Memory bounded by DETECTION_CHUNK_SIZE
 * plus csv-parse's internal buffer.
 */
export async function configureCsvStream(
  source: Readable,
  explicitDelimiter?: string
): Promise<ConfiguredCsvStream> {
  const iter = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;

  const sampleChunks: Buffer[] = [];
  let sampleSize = 0;
  let sourceEnded = false;

  while (sampleSize < DETECTION_CHUNK_SIZE) {
    const next = await iter.next();
    if (next.done) {
      sourceEnded = true;
      break;
    }
    sampleChunks.push(next.value);
    sampleSize += next.value.length;
  }

  const sampleBuf = Buffer.concat(sampleChunks);
  // #1458: a byte-order mark is an encoding marker, not data, so a file
  // holding only one is empty.
  const onlyAMark =
    sourceEnded && BYTE_ORDER_MARKS.some((bom) => sampleBuf.equals(bom));

  if (sampleBuf.length === 0 || onlyAMark) {
    const parser = parse({
      delimiter: ",",
      relax_column_count: true,
      skip_empty_lines: true,
    });
    parser.end();
    return {
      parser: parser as unknown as AsyncIterable<string[]>,
      delimiter: ",",
      encoding: "utf-8",
      empty: true,
    };
  }

  const encoding = chardet.detect(sampleBuf) ?? "utf-8";
  const sampleText = decodeSample(sampleBuf.subarray(0, DETECTION_CHUNK_SIZE));
  const delimiter = explicitDelimiter ?? detectDelimiter(sampleText);

  // #1458: `bom` drops a leading byte-order mark and, for UTF-16 LE, decodes
  // the rest as UTF-16.
  const parser = parse({
    bom: true,
    delimiter,
    relax_column_count: true,
    skip_empty_lines: true,
  });
  const toParser = startsWith(sampleBuf, UTF16_BE_MARK)
    ? utf16BeToLe()
    : (chunk: Buffer) => chunk;

  parser.write(toParser(sampleBuf));

  if (sourceEnded) {
    parser.end();
  } else {
    void (async () => {
      try {
        while (true) {
          const next = await iter.next();
          if (next.done) break;
          const ok = parser.write(toParser(next.value));
          if (!ok) {
            await new Promise<void>((resolve) => parser.once("drain", resolve));
          }
        }
        parser.end();
      } catch (err) {
        parser.destroy(err instanceof Error ? err : new Error(String(err)));
      }
    })();
  }

  return {
    parser: parser as unknown as AsyncIterable<string[]>,
    delimiter,
    encoding,
    empty: false,
  };
}

export interface CsvToCacheOptions {
  delimiter?: string;
  /**
   * Optional per-flush row-count callback — fires after each chunk
   * write so the file_upload_parse processor can emit incremental
   * Bull progress. Mirrors `XlsxToCacheContext.onRowsFlushed`.
   */
  onRowsFlushed?: (rowsThisFlush: number) => void;
}

export interface CsvSheetStats {
  rowCount: number;
  colCount: number;
}

/**
 * Stream a CSV byte source into the chunked workbook cache via `writer`.
 * Returns the sheet's final dimensions; never holds more than one chunk's
 * worth of rows in process memory at once. The caller is responsible for
 * calling `writer.finishSheet(sheetId, { name, ...stats })` once this
 * resolves.
 *
 * Empty cells inside a row stay as `""` (csv-parse already yields empty
 * strings for omitted fields). The dense row layout matches what the slice
 * and preview readers expect.
 */
export async function csvToCache(
  source: Readable,
  sheetId: string,
  writer: SessionWriter,
  options: CsvToCacheOptions = {}
): Promise<CsvSheetStats> {
  const { parser, empty } = await configureCsvStream(source, options.delimiter);

  if (empty) {
    return { rowCount: 0, colCount: 0 };
  }

  let rowCount = 0;
  let colCount = 0;
  // Tiny in-process buffer just so we don't hammer the writer with 1-row
  // appends; the writer itself is what flushes to Redis at chunk size. 64
  // is a token amount — keeps GC pressure down without growing memory.
  const STAGE_SIZE = 64;
  let stage: ChunkRow[] = [];

  for await (const record of parser) {
    rowCount++;
    const values = record as string[];
    if (values.length > colCount) colCount = values.length;
    stage.push(values as ChunkRow);
    if (stage.length >= STAGE_SIZE) {
      const count = stage.length;
      await writer.appendRows(sheetId, stage);
      stage = [];
      options.onRowsFlushed?.(count);
    }
  }
  if (stage.length > 0) {
    const count = stage.length;
    await writer.appendRows(sheetId, stage);
    options.onRowsFlushed?.(count);
  }

  return { rowCount, colCount };
}
