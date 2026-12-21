import React from "react";

import Typography from "@mui/material/Typography";

import { DateTimeText } from "@portalai/core/ui";
import type { DisplayZone } from "@portalai/core/utils";

import { useViewerTimeZone } from "../utils/time-zone.util";

export interface MessageTimestampUIProps {
  /** Epoch-ms creation time of the message (or the send time for an in-flight,
   *  not-yet-persisted assistant message). */
  created: number;
  /** The viewer's zone (#1407). */
  zone: DisplayZone;
  /** Right under the user bubble, left under assistant / streaming messages. */
  align?: "left" | "right";
}

/**
 * The per-message timestamp in a portal session: the date and time in the
 * viewer's zone, with the full time and zone on hover or focus (#1407). It
 * depends only on `created`, never on "now", so there's no relative-time
 * drift and no cross-midnight ambiguity (#180).
 */
export const MessageTimestampUI: React.FC<MessageTimestampUIProps> = ({
  created,
  zone,
  align = "left",
}) => (
  <Typography
    variant="caption"
    color="text.secondary"
    sx={{ display: "block", textAlign: align, mt: 0.25 }}
  >
    <DateTimeText value={created} zone={zone} variant="absolute-bare" />
  </Typography>
);

export type MessageTimestampProps = Omit<MessageTimestampUIProps, "zone">;

/** Shows a message's time in the viewer's zone. */
export const MessageTimestamp: React.FC<MessageTimestampProps> = (props) => (
  <MessageTimestampUI {...props} zone={useViewerTimeZone()} />
);
