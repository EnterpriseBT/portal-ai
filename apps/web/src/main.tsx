import { createRoot } from "react-dom/client";

import { ensureNotificationsRoot } from "./utils/notifications-root.util";
import { Application } from "./Application";

import { registerD3BlockRenderer } from "./modules/D3Widget";
import { registerMapBlockRenderer } from "./modules/MapWidget";
import { registerTableBlockRenderer } from "./modules/TableWidget";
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

// The Notifications region toasts and the update notice portal into (#797).
ensureNotificationsRoot();

createRoot(document.getElementById("root")!).render(<Application />);
