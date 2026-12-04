import React, {
  Suspense,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box } from "@mui/material";

import { D3BlockContentSchema } from "@portalai/core/contracts";
import { visualSummary } from "@portalai/core/utils";
import { StatusMessage } from "@portalai/core/ui";

import { useInView } from "../../utils/use-in-view.util";
import { useLiveHeight } from "../../utils/use-live-height.util";
import { TileErrorBoundary } from "../../components/TileErrorBoundary.component";
import { useScrollRoot } from "../../utils/scroll-root.context";
import { toSummaryInput } from "../../utils/visual-summary-input.util";

import type { D3BlockContent } from "@portalai/core/contracts";
import type { BlockRef } from "@portalai/core";

/**
 * Lazy the widget (#1131): its sandbox frame inlines the whole d3 source
 * (`sandbox-srcdoc.util.ts`), so a static import put d3 in the main chunk for
 * every page. It now loads when a `d3` block first comes into view.
 */
const D3Widget = React.lazy(() =>
  import("./D3Widget.component").then((m) => ({ default: m.D3Widget }))
);

/** Seed height before a widget has ever rendered (matches the sandbox frame). */
const PLACEHOLDER_SEED_HEIGHT = 360;

// ── Placeholder (pure) ─────────────────────────────────────────────────

export interface D3WidgetPlaceholderUIProps {
  height: number;
  /** #796: an offscreen chart still reads as the figure it stands in for. */
  title?: string;
  summary?: string;
}

/** Height-preserving stand-in for a torn-down widget — keeps scroll stable
 *  (#271). No chrome: an offscreen widget isn't visible; the frame returns
 *  when it scrolls back into view and re-mounts. */
export const D3WidgetPlaceholderUI: React.FC<D3WidgetPlaceholderUIProps> = ({
  height,
  title,
  summary,
}) => {
  const summaryId = useId();
  const figure = summary != null;
  return (
    <Box
      data-testid="d3-widget-placeholder"
      role={figure ? "figure" : undefined}
      aria-label={figure ? title?.trim() || "Chart" : undefined}
      aria-describedby={figure ? summaryId : undefined}
      sx={{ width: "100%" }}
      style={{ height }}
    >
      {figure ? (
        // Hidden: the placeholder is offscreen by definition, and
        // aria-describedby still reads hidden text.
        <span id={summaryId} hidden>
          {summary}
        </span>
      ) : null}
    </Box>
  );
};

// ── Gate (container) ────────────────────────────────────────────────────

export interface D3WidgetGateProps {
  content: D3BlockContent | unknown;
  blockRef?: BlockRef;
  dataUpdatedAt?: number;
}

/**
 * Session render-load management (#271): mounts the live `D3Widget` (its data
 * paging + sandboxed iframe) only while near the viewport, and swaps a
 * height-preserving placeholder when far offscreen — bounding the number of
 * live iframes regardless of session length. Uses the chat scroll container
 * (`useScrollRoot`) as the observer root; falls back to the viewport.
 */
export const D3WidgetGate: React.FC<D3WidgetGateProps> = ({
  content,
  blockRef,
  dataUpdatedAt,
}) => {
  const frameRef = useRef<HTMLDivElement>(null);
  const root = useScrollRoot();
  const inView = useInView(frameRef, { root });
  // #1212: the whole live widget's height, measured while it's in view, so
  // the placeholder (and the Suspense fallback) keeps it when swapped in.
  // Measured only once the live widget has drawn, so a remount's short
  // loading state never overwrites the drawn height (#1212 code review).
  // Leaving view unmounts the widget, so its readiness resets with it
  // (adjusted during render, React's pattern for state derived from a prop).
  const [ready, setReady] = useState(false);
  const [wasInView, setWasInView] = useState(inView);
  if (wasInView !== inView) {
    setWasInView(inView);
    if (!inView) setReady(false);
  }
  const markReady = useCallback(() => setReady(true), []);
  const lastHeight = useLiveHeight(
    frameRef,
    inView && ready,
    PLACEHOLDER_SEED_HEIGHT
  );
  // #1131: the widget's chunk loads lazily and can fail (a network failure,
  // a pruned chunk). The boundary keeps that failure, or a render crash,
  // in this widget instead of the route's error view.
  const [failed, setFailed] = useState(false);

  // #796: what the placeholder announces, from the block alone.
  const named = useMemo(() => {
    const parsed = D3BlockContentSchema.safeParse(content);
    if (!parsed.success) return null;
    const block = parsed.data;
    // #640 / #1038: a persisted block (a pin, or a stored message block)
    // draws only its live read, so its placeholder describes no carried data.
    const liveOnly = blockRef != null;
    return {
      title: block.title,
      summary: visualSummary(
        block.summary,
        toSummaryInput({
          kind: "chart",
          title: block.title,
          rows: !liveOnly && "rows" in block ? block.rows : null,
          handle: !liveOnly && "queryHandle" in block ? block : null,
        })
      ),
    };
  }, [content, blockRef]);

  return (
    <div ref={frameRef}>
      {failed ? (
        <StatusMessage
          variant="error"
          message="This chart couldn't load. Reload the page to try again."
        />
      ) : inView ? (
        <TileErrorBoundary
          resetKey={0}
          logMessage="A chart failed to load"
          onError={() => setFailed(true)}
        >
          <Suspense
            fallback={
              <D3WidgetPlaceholderUI
                height={lastHeight}
                title={named?.title}
                summary={named?.summary}
              />
            }
          >
            <D3Widget
              content={content}
              blockRef={blockRef}
              dataUpdatedAt={dataUpdatedAt}
              onReady={markReady}
            />
          </Suspense>
        </TileErrorBoundary>
      ) : (
        <D3WidgetPlaceholderUI
          height={lastHeight}
          title={named?.title}
          summary={named?.summary}
        />
      )}
    </div>
  );
};
