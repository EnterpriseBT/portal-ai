import React from "react";
import { createPortal } from "react-dom";

import Alert from "@mui/material/Alert";
import Button from "@mui/material/Button";
import Snackbar from "@mui/material/Snackbar";

import { getNotificationsRoot } from "../utils/notifications-root.util";
import {
  useUpdateNotice,
  type UpdateBannerNotice,
} from "../utils/update-notice.context";

/**
 * NOT a toast, deliberately (#293). This reports a *polled condition* — a new
 * bundle exists — rather than the outcome of an action the user took, and it
 * must persist until acted on. It also stays anchored bottom-CENTER, clear of
 * the toast host's bottom-right, so the two never contend for the same space.
 *
 * A recorded exception, not a precedent: any new "an action finished" feedback
 * uses `useToast()`. See CLAUDE.md → "Toast Pattern (apps/web)".
 */

// ── Pure UI ──────────────────────────────────────────────────────────

export interface UpdateBannerUIProps {
  /** What to announce; null closes the banner. */
  notice: UpdateBannerNotice | null;
  onReload: () => void;
  onDismiss: () => void;
}

/** #1128: name the release when the new build is one. */
function updateMessage(release: string | null): string {
  return release
    ? `Version ${release} is available. Reload to see what's new.`
    : "A new version is available.";
}

export const UpdateBannerUI: React.FC<UpdateBannerUIProps> = ({
  notice,
  onReload,
  onDismiss,
}) => (
  <Snackbar
    open={notice !== null}
    anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
  >
    <Alert
      // A polled condition, not an emergency: announced politely (#797).
      role="status"
      severity="info"
      variant="filled"
      action={
        <>
          <Button
            color="inherit"
            size="small"
            onClick={onDismiss}
            type="button"
          >
            Dismiss
          </Button>
          <Button color="inherit" size="small" onClick={onReload} type="button">
            Reload
          </Button>
        </>
      }
    >
      {notice ? updateMessage(notice.release) : null}
    </Alert>
  </Snackbar>
);

// ── Container ────────────────────────────────────────────────────────

export const UpdateBanner: React.FC = () => {
  const { notice, dismiss } = useUpdateNotice();

  const handleReload = () => window.location.reload();

  const banner = (
    <UpdateBannerUI
      notice={notice}
      onReload={handleReload}
      onDismiss={dismiss}
    />
  );
  // In the Notifications region (#797), so "Skip to notifications" reaches it.
  const root = getNotificationsRoot();
  return root ? createPortal(banner, root) : banner;
};
