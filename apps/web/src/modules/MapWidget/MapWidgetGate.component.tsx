import React, {
  Suspense,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Box } from "@mui/material";

import { GeoBlockContentSchema } from "@portalai/core/contracts";
import { visualSummary } from "@portalai/core/utils";
import { StatusMessage } from "@portalai/core/ui";

import { useInView } from "../../utils/use-in-view.util";
import { useLiveHeight } from "../../utils/use-live-height.util";
import { TileErrorBoundary } from "../../components/TileErrorBoundary.component";
import { useScrollRoot } from "../../utils/scroll-root.context";
import { toSummaryInput } from "../../utils/visual-summary-input.util";

import type { GeoBlockContent } from "@portalai/core/contracts";
import type { BlockRef } from "@portalai/core";

/**
 * Lazy the whole widget so `maplibre-gl` (~200 KB gzip) lands in its own async
 * chunk (the `manualChunks` entry in `vite.config.ts`) and never in the main
 * bundle — it loads only when a `geo` block first renders (#314).
 */
const MapWidget = React.lazy(() =>
  import("./MapWidget.component").then((m) => ({ default: m.MapWidget }))
);

/** Seed height before a widget has ever rendered (matches the map area). */
const PLACEHOLDER_SEED_HEIGHT = 400;

// ── Placeholder (pure) ─────────────────────────────────────────────────

export interface MapWidgetPlaceholderUIProps {
  height: number;
  /** #796: an offscreen map still reads as the figure it stands in for. */
  title?: string;
  summary?: string;
}

/** Height-preserving stand-in for an offscreen / not-yet-loaded widget — keeps
 *  scroll stable, mirroring the D3 gate (#271). */
export const MapWidgetPlaceholderUI: React.FC<MapWidgetPlaceholderUIProps> = ({
  height,
  title,
  summary,
}) => {
  const summaryId = useId();
  const figure = summary != null;
  return (
    <Box
      data-testid="map-widget-placeholder"
      role={figure ? "figure" : undefined}
      aria-label={figure ? title?.trim() || "Map" : undefined}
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

export interface MapWidgetGateProps {
  content: GeoBlockContent | unknown;
  blockRef?: BlockRef;
  dataUpdatedAt?: number;
}

/**
 * Mounts the live `MapWidget` only while near the viewport (bounding live
 * WebGL contexts on a long dashboard) and swaps a height-preserving
 * placeholder when far offscreen — the same session render-load management as
 * `D3WidgetGate` (#271). The Suspense fallback covers the lazy chunk load.
 */
export const MapWidgetGate: React.FC<MapWidgetGateProps> = ({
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
    const parsed = GeoBlockContentSchema.safeParse(content);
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
          kind: "map",
          title: block.title,
          spec: block.spec,
          rows:
            !liveOnly && "rows" in block && !block.tiled ? block.rows : null,
          handle: !liveOnly && "queryHandle" in block ? block : null,
        })
      ),
    };
  }, [content, blockRef]);
  const placeholder = (
    <MapWidgetPlaceholderUI
      height={lastHeight}
      title={named?.title}
      summary={named?.summary}
    />
  );

  return (
    <div ref={frameRef}>
      {failed ? (
        <StatusMessage
          variant="error"
          message="This map couldn't load. Reload the page to try again."
        />
      ) : inView ? (
        <TileErrorBoundary
          resetKey={0}
          logMessage="A map failed to load"
          onError={() => setFailed(true)}
        >
          <Suspense fallback={placeholder}>
            <MapWidget
              content={content}
              blockRef={blockRef}
              dataUpdatedAt={dataUpdatedAt}
              onReady={markReady}
            />
          </Suspense>
        </TileErrorBoundary>
      ) : (
        placeholder
      )}
    </div>
  );
};
