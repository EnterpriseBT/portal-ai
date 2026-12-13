import React from "react";

import { Icon, IconName } from "@portalai/core/ui";
import type { AiConnectionType } from "@portalai/core/registries";

export interface AiProviderLogoUIProps {
  provider: AiConnectionType;
}

/**
 * Each provider's official mark (#1269), from core's `Icon`. An
 * OpenAI-compatible endpoint is the operator's own, so it has no mark.
 */
const PROVIDER_ICONS: Partial<Record<AiConnectionType, IconName>> = {
  anthropic: IconName.Anthropic,
  openai: IconName.OpenAI,
  bedrock: IconName.Bedrock,
  azure: IconName.Azure,
  vertex: IconName.Vertex,
};

/**
 * A provider's mark beside its name (#1178). Decorative: the name beside
 * it is the label. A provider without a mark shows a neutral icon, so
 * names in a list stay aligned.
 */
export const AiProviderLogoUI: React.FC<AiProviderLogoUIProps> = ({
  provider,
}) => {
  const name = PROVIDER_ICONS[provider];
  if (!name) return <Icon name={IconName.Hub} fontSize="small" aria-hidden />;
  return (
    <Icon name={name} fontSize="small" aria-hidden data-provider={provider} />
  );
};
