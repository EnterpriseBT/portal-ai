import React from "react";

import { StatusMessage } from "@portalai/core/ui";

/** #1276: the notice on a connection whose type the install doesn't offer. */
export const CONNECTOR_TYPE_INACTIVE_MESSAGE =
  "This connector type isn't available on this install. Its data stays " +
  "readable; syncing and changes are paused until the install offers it again.";

export const ConnectorTypeInactiveAlertUI: React.FC = () => (
  <StatusMessage variant="info" message={CONNECTOR_TYPE_INACTIVE_MESSAGE} />
);
