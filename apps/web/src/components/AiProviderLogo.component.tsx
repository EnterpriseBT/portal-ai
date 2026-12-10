import React from "react";

import SvgIcon from "@mui/material/SvgIcon";

import { Icon, IconName } from "@portalai/core/ui";
import type { AiConnectionType } from "@portalai/core/registries";

import { AI_PROVIDER_LOGO_PATHS } from "../utils/ai-provider-logos.util";

export interface AiProviderLogoUIProps {
  provider: AiConnectionType;
}

/**
 * A provider's mark beside its name (#1178). Decorative: the name beside
 * it is the label. A provider without a bundled mark shows a neutral icon,
 * so names in a list stay aligned.
 */
export const AiProviderLogoUI: React.FC<AiProviderLogoUIProps> = ({
  provider,
}) => {
  const path = AI_PROVIDER_LOGO_PATHS[provider];
  if (!path) return <Icon name={IconName.Hub} fontSize="small" aria-hidden />;
  return (
    <SvgIcon
      fontSize="small"
      viewBox="0 0 24 24"
      aria-hidden
      data-provider={provider}
    >
      <path d={path} />
    </SvgIcon>
  );
};
