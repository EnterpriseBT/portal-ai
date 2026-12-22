import React, { useEffect, useMemo, useState } from "react";
import { Box, CircularProgress, Typography } from "@mui/material";
import { useTheme } from "@mui/material/styles";

import {
  D3BlockContentSchema,
  NotKeptContentSchema,
} from "@portalai/core/contracts";
import { PartialDataNotice, WidgetFreshnessBar } from "@portalai/core";
import { partialDataNote, deriveVisualSummary } from "@portalai/core/utils";

import { D3SandboxFrameUI } from "./D3SandboxFrame.component";
import { useProgressiveHandleRows } from "./utils/progressive-rows.util";
import { useWidgetRefresh } from "../../utils/use-widget-refresh.util";
import { useViewerTimeZone } from "../../utils/time-zone.util";
import { StoredResultNoticeUI } from "../../components/StoredResultNotice.component";
import { buildSandboxTheme } from "./utils/sandbox-theme.util";
import { sandboxNumbers } from "./utils/sandbox-numbers.util";
import { VisualFigureUI } from "../../components/VisualFigure.component";
import { VisualDataTable } from "../../components/VisualDataTable.component";
import { ModelAttributionLabel } from "../../components/ModelAttributionLabel.component";
import { toSummaryInput } from "../../utils/visual-summary-input.util";
import type { BlockRef } from "@portalai/core";

import type { D3BlockContent } from "@portalai/core/contracts";
import { type DisplayZone } from "@portalai/core/utils";
import type { ProgressiveBatch } from "./utils/progressive-rows.util";
import type { D3SandboxTheme } from "./utils/sandbox-theme.util";
import type { SandboxNumbers } from "./utils/bridge.util";

// Chart area bounded to the chat column, matching the core renderers'
// CHART_BOUNDS convention (#145).
//
// Horizontal scrolling is the ONLY overflow affordance (#278): the frame
// grows past this width when a visualization is intrinsically wider, and
// this scrolls to reach it.
//
// `overflowY` is deliberately NOT declared. CSS computes `visible` to `auto`
// whenever the other axis is `auto`, so declaring `overflowY: "visible"` here
// read back as a vertical scroll container — a claim this element cannot
// honor. The vertical invariant is upheld by construction instead: the frame
// is sized to its painted extent and this wrapper's height is content-driven,
// so there is never vertical overflow to scroll and no height to cap.
const CHART_BOUNDS: React.CSSProperties = {
  width: "100%",
  maxWidth: "100%",
  overflowX: "auto",
};

// ── UI (pure) ──────────────────────────────────────────────────────────

export interface D3WidgetUIProps {
  program: string;
  /** The viewer's zone, for the freshness cue's full time (#1407). */
  zone?: DisplayZone;
  title?: string;
  /** Text alternative (#796), resolved through `deriveVisualSummary`. */
  summary: string;
  /** The data alternative (#796), behind "Show data". The container builds
   *  it; it's offered in every state, a failed render included. */
  data?: React.ReactNode;
  /** #1180: "Written by <model> · <account>", under the summary. */
  attribution?: React.ReactNode;
  params?: Record<string, unknown>;
  /** #1349: numeric columns and unit displays for the frame. */
  numbers?: SandboxNumbers;
  theme: D3SandboxTheme;
  batches: ProgressiveBatch[];
  /** Envelope rowCount for handle blocks; rows.length for inline. */
  totalRows: number;
  /** `totalRows` is a lower bound (staging hit the cap) — render "N+". */
  truncated?: boolean;
  /** True total the query matched — the value to display (#340). Absent on
   *  pre-#340 blocks → fall back to `totalRows`. */
  matchedCount?: number;
  /** Whether `matchedCount` is exact (#340). */
  matchedCountExact?: boolean;
  receivedRows: number;
  complete: boolean;
  loading: boolean;
  /** Fetch or sandbox error — replaces the chart area. */
  error: string | null;
  onFrameError: (event: { message: string }) => void;
  /** #1212: the chart has drawn (or failed), so the gate may measure its
   *  height for the offscreen placeholder. Not while it's still loading. */
  onReady?: () => void;
  // ── refresh affordance (#270) ──
  /** Show the always-present manual refresh control (persisted widgets). */
  canRefresh?: boolean;
  isRefreshing?: boolean;
  onRefresh?: () => void;
  /** Epoch ms of the last hydration — drives the "Updated ⟨time⟩ ago" cue. */
  lastUpdatedAt?: number | null;
  /** The widget predates durable pipelines — show a re-run note, no button. */
  notRefreshable?: boolean;
  /** The last refresh failed or was rate-limited (#349) — the freshness cue
   *  flips to a degraded chip while the chart keeps its last-good data. */
  degraded?: boolean;
  /** Render/data status shown as a chip in the frame (#271). `ready` shows no
   *  chip (the chart speaks for itself); the rest surface attention states. */
  status?: "loading" | "rendering" | "ready" | "error" | "refreshing" | "stale";
  /** Identifies the data the frame renders. The sandbox accumulates rows, so
   *  a delivery that replaces them (a pin's live data, a refresh) needs a new
   *  frame rather than more batches on the old one. */
  frameKey?: string | number;
}

export const D3WidgetUI: React.FC<D3WidgetUIProps> = ({
  program,
  zone,
  title,
  summary,
  data,
  attribution,
  params,
  numbers,
  theme,
  batches,
  totalRows,
  truncated,
  matchedCount,
  matchedCountExact,
  receivedRows,
  complete,
  loading,
  error,
  onFrameError,
  onReady,
  canRefresh = false,
  isRefreshing = false,
  onRefresh,
  lastUpdatedAt = null,
  notRefreshable = false,
  degraded = false,
  status = "ready",
  frameKey,
}) => {
  // #1212: a failed chart never draws, but its error is what stays on screen.
  useEffect(() => {
    if (error) onReady?.();
  }, [error, onReady]);

  // #340: display the TRUE matched total (fallback to totalRows for pre-#340
  // blocks); "N+" only when it's a lower bound, not exact.
  const matched = matchedCount ?? totalRows;
  const matchedExact = matchedCountExact ?? !truncated;
  const totalLabel = `${matched.toLocaleString()}${matchedExact ? "" : "+"}`;
  // #349: the header is the shared WidgetFreshnessBar — map, table, and the
  // pin detail view render the identical chrome.
  const header = (
    <WidgetFreshnessBar
      title={title}
      zone={zone}
      lastUpdatedAt={lastUpdatedAt}
      isRefreshing={isRefreshing}
      canRefresh={canRefresh}
      notRefreshable={notRefreshable}
      degraded={degraded}
      status={status}
      refreshLabel="Refresh chart"
      onRefresh={onRefresh}
    />
  );

  const note = notRefreshable ? (
    <Typography
      variant="caption"
      color="text.secondary"
      data-testid="d3-widget-not-refreshable"
    >
      This chart can&rsquo;t auto-refresh — re-run the prompt for live data.
    </Typography>
  ) : null;

  let body: React.ReactNode;
  if (error) {
    body = (
      <Box
        data-testid="d3-widget-error"
        sx={{ p: 2, color: "error.main", fontFamily: "monospace" }}
      >
        <Typography variant="body2" component="span">
          Visualization failed to render: {error}
        </Typography>
      </Box>
    );
  } else if (loading) {
    body = (
      <Box
        data-testid="d3-widget-loading"
        sx={{ p: 2, display: "flex", alignItems: "center", gap: 1 }}
      >
        <CircularProgress size={16} />
        <Typography variant="caption" color="text.secondary">
          {/* A pin's count isn't known until its data arrives. */}
          Loading {matched > 0 ? `${totalLabel} ` : ""}rows…
        </Typography>
      </Box>
    );
  } else {
    body = (
      <>
        <div style={CHART_BOUNDS}>
          <D3SandboxFrameUI
            key={frameKey}
            program={program}
            title={title}
            params={params}
            numbers={numbers}
            theme={theme}
            batches={batches}
            onRendered={() => onReady?.()}
            onError={onFrameError}
          />
        </div>
        {!complete ? (
          <Typography variant="caption" color="text.secondary">
            Rendering {receivedRows.toLocaleString()} of {totalLabel} rows…
          </Typography>
        ) : null}
        {/* #1267: a chart of a capped result says how much it draws. Mounted
            with the chart and filled when drawing ends, so it's announced. */}
        {truncated ? (
          <PartialDataNotice
            message={
              complete
                ? partialDataNote({
                    shown: receivedRows,
                    matchedCount,
                    matchedCountExact,
                    truncated: true,
                    unit: "rows",
                    surface: "chart",
                  })
                : undefined
            }
            data-testid="d3-widget-partial-notice"
          />
        ) : null}
      </>
    );
  }

  return (
    <VisualFigureUI
      kind="chart"
      title={title}
      summary={summary}
      header={header}
      data={data}
      attribution={attribution}
      testId="d3-widget"
    >
      {note}
      {body}
    </VisualFigureUI>
  );
};

// ── Container ──────────────────────────────────────────────────────────

export interface D3WidgetProps {
  /** A `d3` block's content — validated against `D3BlockContentSchema`. */
  content: D3BlockContent | unknown;
  /** Persisted-block reference (#270) — enables refresh. Absent for
   *  streaming/unpersisted blocks. */
  blockRef?: BlockRef;
  /** Epoch ms the block was persisted (the message's `created`). Not shown:
   *  a persisted chart shows the time of the read that drew it (#1038). */
  dataUpdatedAt?: number;
  /** #1212: see `D3WidgetUIProps.onReady`. */
  onReady?: () => void;
}

export const D3Widget: React.FC<D3WidgetProps> = ({
  content,
  blockRef,
  onReady,
}) => {
  const zone = useViewerTimeZone();
  const muiTheme = useTheme();
  const sandboxTheme = useMemo(() => buildSandboxTheme(muiTheme), [muiTheme]);
  const [frameError, setFrameError] = useState<string | null>(null);

  const parsed = useMemo(
    () => D3BlockContentSchema.safeParse(content),
    [content]
  );
  const parsedContent = parsed.success ? parsed.data : null;

  const {
    fresh,
    isRefreshing,
    error: refreshError,
    notRefreshable,
    retired,
    allowed: refreshAllowed,
    lastUpdatedAt,
    unavailable,
    refresh,
  } = useWidgetRefresh(blockRef);

  // #640 / #1038: a persisted chart (a pin, or a stored message block) draws
  // only its live delivery — never rows or a handle the block carries, which
  // would outlive the reader's access. Only the in-turn delivery (no blockRef
  // yet) draws from its content.
  const liveOnly = blockRef != null;

  // A successful refresh's delivery overrides the persisted data binding;
  // program/title/params always come from the block itself.
  const freshHandle = fresh?.kind === "handle" ? fresh : null;
  const freshInlineRows = fresh?.kind === "inline" ? fresh.rows : null;

  const baseHandle =
    !liveOnly && parsedContent && "queryHandle" in parsedContent
      ? parsedContent
      : null;
  const baseInlineRows =
    !liveOnly && parsedContent && "rows" in parsedContent
      ? parsedContent.rows
      : null;

  const effectiveHandle = freshHandle
    ? freshHandle.queryHandle
    : freshInlineRows
      ? null
      : (baseHandle?.queryHandle ?? null);

  const progressive = useProgressiveHandleRows(effectiveHandle);

  const inlineRows = freshInlineRows ?? (fresh ? null : baseInlineRows);
  // #1349: the numbers of whichever delivery the frame draws.
  const numbers = useMemo(
    () =>
      sandboxNumbers(
        freshHandle
          ? { schema: freshHandle.schema }
          : fresh?.kind === "inline"
            ? { numberColumns: fresh.numberColumns }
            : baseHandle
              ? { schema: baseHandle.schema }
              : {
                  numberColumns:
                    !liveOnly &&
                    parsedContent &&
                    "numberColumns" in parsedContent
                      ? parsedContent.numberColumns
                      : undefined,
                }
      ),
    [freshHandle, fresh, baseHandle, liveOnly, parsedContent]
  );
  const inlineBatches = useMemo<ProgressiveBatch[]>(
    () => (inlineRows ? [{ rows: inlineRows, seq: 0, done: true }] : []),
    [inlineRows]
  );
  // Each delivery replaces the data, so it gets its own frame (see frameKey);
  // every delivery stamps its own hydration time.
  const frameKey = fresh ? `delivery-${lastUpdatedAt}` : "base";

  // #1038: nothing to draw — no recipe (not kept), or the reader lost access.
  if (
    NotKeptContentSchema.safeParse(content).success ||
    (blockRef?.kind === "message" && notRefreshable)
  ) {
    return (
      <StoredResultNoticeUI
        reason={retired ? "retired" : "not-kept"}
        title={parsedContent?.title}
      />
    );
  }
  if (unavailable) {
    return (
      <StoredResultNoticeUI reason="unavailable" title={parsedContent?.title} />
    );
  }

  if (!parsedContent) {
    return (
      <D3WidgetUI
        program=""
        summary="This chart couldn't be read."
        theme={sandboxTheme}
        batches={[]}
        totalRows={0}
        receivedRows={0}
        complete={false}
        loading={false}
        error="Invalid d3 block content."
        onFrameError={() => {}}
      />
    );
  }

  const isHandle = effectiveHandle !== null;
  const batches = isHandle ? progressive.batches : inlineBatches;
  const fetchError = isHandle ? progressive.error : null;
  const hasData = batches.length > 0;

  const totalRows = freshHandle
    ? freshHandle.rowCount
    : freshInlineRows
      ? freshInlineRows.length
      : baseHandle
        ? baseHandle.rowCount
        : (baseInlineRows?.length ?? 0);
  const truncated = freshHandle
    ? freshHandle.truncated
    : fresh
      ? false
      : (baseHandle?.truncated ?? false);
  // #340: the true matched total (undefined on pre-#340 handles → UI falls
  // back to totalRows). Inline results are their own exact total.
  const matchedCount = freshHandle
    ? freshHandle.matchedCount
    : freshInlineRows
      ? freshInlineRows.length
      : baseHandle
        ? baseHandle.matchedCount
        : (baseInlineRows?.length ?? 0);
  const matchedCountExact = freshHandle
    ? freshHandle.matchedCountExact
    : freshInlineRows
      ? true
      : baseHandle
        ? baseHandle.matchedCountExact
        : true;

  // While a refresh is in flight with nothing rendered yet, show loading (not
  // the possibly-expired original handle's error) — the fresh handle swaps in
  // when it arrives. A prior render is kept until the swap succeeds.
  const loading = !hasData && (isRefreshing || (!fetchError && !frameError));
  const error = hasData
    ? frameError
    : isRefreshing
      ? null
      : (refreshError?.message ?? fetchError ?? frameError);
  const complete = isHandle ? progressive.complete : true;

  // #796: the handle the frame reads (a refresh's, else the block's own; a pin
  // has none until its delivery). The summary and the table both read it.
  const liveHandle = freshHandle ?? (fresh ? null : baseHandle);

  // #796 / #1355: described from the data the frame draws, never a stored
  // agent summary.
  const summary = deriveVisualSummary(
    toSummaryInput({
      kind: "chart",
      title: parsedContent.title,
      rows: inlineRows,
      handle: liveHandle,
    })
  );

  // #796: the table reads the same data the frame draws — the live handle,
  // or the inline rows. A pin before its delivery has none yet.
  const tableLabel = `${parsedContent.title?.trim() || "Chart"} data`;
  const data = effectiveHandle ? (
    <VisualDataTable
      key={effectiveHandle}
      label={tableLabel}
      source={{
        kind: "handle",
        handleId: effectiveHandle,
        matchedCount: liveHandle?.matchedCount,
        matchedCountExact: liveHandle?.matchedCountExact,
        truncated: liveHandle?.truncated,
        columns: liveHandle?.schema.map((c) => c.name),
      }}
      onRefresh={refreshAllowed && !notRefreshable ? refresh : undefined}
    />
  ) : inlineRows ? (
    <VisualDataTable
      key={frameKey}
      label={tableLabel}
      source={{ kind: "inline", rows: inlineRows }}
    />
  ) : undefined;

  // Frame status (#271): refresh in flight > error > pre-first-batch load >
  // still-streaming rows > ready.
  const status: NonNullable<D3WidgetUIProps["status"]> = isRefreshing
    ? "refreshing"
    : error
      ? "error"
      : loading
        ? "loading"
        : !complete
          ? "rendering"
          : "ready";

  return (
    <D3WidgetUI
      zone={zone}
      attribution={
        <ModelAttributionLabel model={parsedContent.model} verb="Written by" />
      }
      program={parsedContent.program}
      title={parsedContent.title}
      summary={summary}
      data={data}
      params={parsedContent.params}
      numbers={numbers}
      theme={sandboxTheme}
      batches={batches}
      totalRows={totalRows}
      truncated={truncated}
      matchedCount={matchedCount}
      matchedCountExact={matchedCountExact}
      receivedRows={
        isHandle ? progressive.receivedRows : (batches[0]?.rows.length ?? 0)
      }
      complete={complete}
      loading={loading}
      error={error}
      onFrameError={(event) => setFrameError(event.message)}
      canRefresh={refreshAllowed && !notRefreshable}
      isRefreshing={isRefreshing}
      onRefresh={refresh}
      lastUpdatedAt={lastUpdatedAt}
      notRefreshable={notRefreshable}
      // #349: only when the chart still has data to show — otherwise the
      // failure already replaces the body above and the chip would be noise.
      degraded={refreshError != null && hasData}
      status={status}
      frameKey={frameKey}
      onReady={onReady}
    />
  );
};
