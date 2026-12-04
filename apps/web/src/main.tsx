import { createRoot } from "react-dom/client";

import { ensureNotificationsRoot } from "./utils/notifications-root.util";
import { installChunkReloadRecovery } from "./utils/chunk-reload.util";
import { Application } from "./Application";

// #1131: each module's register util, never its barrel. A barrel re-exports
// the module's heavy components, so importing it here loads them on every
// page (MapLibre did, despite its lazy gate). bootstrap-imports.guard.test.ts.
import { registerD3BlockRenderer } from "./modules/D3Widget/utils/register.util";
import { registerMapBlockRenderer } from "./modules/MapWidget/utils/register.util";
import { registerTableBlockRenderer } from "./modules/TableWidget/utils/register.util";
import { registerHelpBlockRenderer } from "./utils/help-block-renderer.util";
import { registerInvitationBlockRenderer } from "./utils/invitation-block-renderer.util";
import { registerMutationResultRenderer } from "./utils/mutation-result-renderer.util";
import { registerMarkdownCodeHighlighting } from "./utils/markdown-code-renderer.util";

import "@portalai/core/styles";

// Block-renderer registrations must precede the first render so persisted
// and streamed `d3` / `geo` blocks dispatch from the start (#268, #314).
registerD3BlockRenderer();
registerMapBlockRenderer();
registerTableBlockRenderer();
registerHelpBlockRenderer();
registerInvitationBlockRenderer();
registerMutationResultRenderer();
registerMarkdownCodeHighlighting();

// A tab older than the deploy's asset retention reloads onto the current build
// when a lazy chunk is gone, rather than failing the route (#1131).
// Reading sessionStorage itself throws where site data is blocked.
installChunkReloadRecovery(window, {
  getItem: (key) => window.sessionStorage.getItem(key),
  setItem: (key, value) => window.sessionStorage.setItem(key, value),
});

// The Notifications region toasts and the update notice portal into (#797).
ensureNotificationsRoot();

createRoot(document.getElementById("root")!).render(<Application />);
