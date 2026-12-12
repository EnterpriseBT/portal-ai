import React from "react";

import { Avatar, Icon, connectorIconName } from "@portalai/core/ui";

export interface ConnectorAvatarUIProps {
  /** The connector definition's slug; it picks the icon. */
  slug: string | undefined;
  /** The name the card shows; its first letter stands in when there's no icon. */
  label: string;
}

/**
 * A connector card's avatar (#1277): the connector's icon, shipped with the
 * app, so drawing it fetches nothing from another host. A connector with no
 * icon shows its first letter. The icon is decoration: the card's title
 * names the connector.
 */
export const ConnectorAvatarUI: React.FC<ConnectorAvatarUIProps> = ({
  slug,
  label,
}) => {
  const iconName = slug ? connectorIconName(slug) : null;
  return (
    <Avatar
      variant="rounded"
      sx={{ width: 40, height: 40, bgcolor: "white", p: 0.5 }}
    >
      {iconName ? (
        <Icon
          name={iconName}
          aria-hidden
          data-testid="connector-icon"
          sx={{ width: "100%", height: "100%" }}
        />
      ) : (
        label.charAt(0).toUpperCase()
      )}
    </Avatar>
  );
};
