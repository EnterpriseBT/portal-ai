import React, { useRef, useState } from "react";

import type { PortalResult } from "@portalai/core/models";
import { Box } from "@portalai/core/ui";

import { PinTileUI } from "./PinTile.component";
import { PinnedResultContent } from "./PinnedResultContent.component";
import { TileErrorBoundary } from "./TileErrorBoundary.component";
import { useInView } from "../utils/use-in-view.util";
import { useScrollRoot } from "../utils/scroll-root.context";

export interface FavoritePinTileProps {
  result: Pick<PortalResult, "id" | "name" | "type" | "content" | "created">;
}

/**
 * One favorite pin on the dashboard (#1081). It shows its loading frame until
 * it nears the viewport, then renders the pin exactly as its detail page
 * does. A render error stays in this tile, which shows its error with Retry.
 */
export const FavoritePinTile: React.FC<FavoritePinTileProps> = ({ result }) => {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { root: useScrollRoot() });
  // Once loaded, a tile stays loaded: the widgets manage their own live
  // renders as they scroll in and out.
  const [seen, setSeen] = useState(inView);
  if (inView && !seen) setSeen(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const status = !seen ? "loading" : failed ? "error" : "ready";

  return (
    // The grid stretches each item's first child to the row's height; pass
    // it on to the card so a row's tiles line up.
    <Box ref={ref} sx={{ height: "100%", "& > *": { height: "100%" } }}>
      <PinTileUI
        pin={{ id: result.id, title: result.name }}
        status={status}
        onRetry={() => {
          setFailed(false);
          setAttempt((n) => n + 1);
        }}
      >
        <TileErrorBoundary resetKey={attempt} onError={() => setFailed(true)}>
          {/* #1138: under the section's h2, an answer's # is an h3. */}
          <PinnedResultContent result={result} headingBase={3} />
        </TileErrorBoundary>
      </PinTileUI>
    </Box>
  );
};
