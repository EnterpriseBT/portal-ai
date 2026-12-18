import React from "react";

import type { PortalResult } from "@portalai/core/models";
import {
  Box,
  ContentBlockRenderer,
  type MarkdownHeadingBase,
} from "@portalai/core/ui";
import Alert from "@mui/material/Alert";

import { sdk } from "../api/sdk";
import { pinDataRefusal, type PinDataRefusal } from "../utils/pin-data.util";
import { REFUSAL_NOTICES, toContentBlock } from "../utils/pin-content.util";

/** The refusals whose wording the server chooses. */
const SERVER_WORDED: ReadonlySet<PinDataRefusal> = new Set([
  "access-lost",
  "unavailable",
]);

export interface PinnedResultContentUIProps {
  result: Pick<PortalResult, "id" | "type" | "content" | "created">;
  /** #640: why the pin shows no data, or null. Replaces the block when set. */
  dataRefusal?: PinDataRefusal | null;
  /** The server's wording for the refusal, which knows whether the viewer is
   *  the definer. Used for "access-lost" and "unavailable" (#1248: the server
   *  words the neutral refusal, telling a reader of an each-viewer pin that
   *  they can't read any of its sources); the others keep the built-in text. */
  dataRefusalMessage?: string | null;
  /** #1248: an action beside a refusal (the pin page's "Choose access" on
   *  a pin whose group was deleted). */
  refusalAction?: React.ReactNode;
  /** #1138: where a text pin's markdown headings start (default h2). */
  headingBase?: MarkdownHeadingBase;
}

/**
 * A pin's content (#1081): its block over the live data, or the notice
 * saying why it has none. The pin's detail page and its dashboard tile both
 * render this, so a pin behaves the same in both places.
 */
export const PinnedResultContentUI: React.FC<PinnedResultContentUIProps> = ({
  result,
  dataRefusal = null,
  dataRefusalMessage = null,
  refusalAction,
  headingBase,
}) => {
  const refusal = dataRefusal ? REFUSAL_NOTICES[dataRefusal] : null;
  if (dataRefusal && refusal) {
    return (
      <Alert
        severity={refusal.severity}
        data-testid={refusal.testId}
        action={refusalAction}
      >
        {(SERVER_WORDED.has(dataRefusal) && dataRefusalMessage) || refusal.text}
      </Alert>
    );
  }
  return (
    <Box sx={{ overflow: "auto" }}>
      <ContentBlockRenderer
        block={toContentBlock(result)}
        // #640: the widget reads the pin's live data through this ref.
        blockRef={{ kind: "pin", portalResultId: result.id }}
        dataUpdatedAt={result.created}
        headingBase={headingBase}
      />
    </Box>
  );
};

export interface PinnedResultContentProps {
  result: PinnedResultContentUIProps["result"];
  /** #1138: threaded to the content's text block. */
  headingBase?: PinnedResultContentUIProps["headingBase"];
}

/**
 * Reads the pin's refusal from the same query its widget reads (one request
 * between them), then renders the content.
 */
export const PinnedResultContent: React.FC<PinnedResultContentProps> = ({
  result,
  headingBase,
}) => {
  const pinData = sdk.portalResults.data(result.id, {
    enabled: result.type !== "text",
  });
  return (
    <PinnedResultContentUI
      result={result}
      dataRefusal={pinDataRefusal(pinData.error)}
      dataRefusalMessage={pinData.error?.message ?? null}
      headingBase={headingBase}
    />
  );
};
