import React from "react";

import AnthropicIcon from "../assets/icons/anthropic.svg";
import OpenAIIcon from "../assets/icons/openai.svg";
import BedrockIcon from "../assets/icons/bedrock.svg";
import AzureIcon from "../assets/icons/azure.svg";
import VertexIcon from "../assets/icons/vertex.svg";

/**
 * The AI providers' official marks (#1269). `Icon` loads this module only
 * when it first draws one, so the brand files stay out of every page's
 * bundle. svgr turns each file into a component at build time (as it does
 * for `heart.svg` and `portal.svg`); `vite/client` types a `*.svg` import as
 * its URL, so they are typed as the components they are, to take a size.
 */
type SvgMark = React.FC<React.SVGProps<SVGSVGElement>>;

export type ProviderMarkName =
  | "anthropic"
  | "openai"
  | "bedrock"
  | "azure"
  | "vertex";

const MARKS = {
  anthropic: AnthropicIcon,
  openai: OpenAIIcon,
  bedrock: BedrockIcon,
  azure: AzureIcon,
  vertex: VertexIcon,
} as unknown as Record<ProviderMarkName, SvgMark>;

export interface ProviderMarkProps {
  provider: ProviderMarkName;
}

/** A brand file at its own viewBox, filling the icon box it's drawn in. */
const ProviderMark: React.FC<ProviderMarkProps> = ({ provider }) => {
  const Mark = MARKS[provider];
  return <Mark width="100%" height="100%" />;
};

export default ProviderMark;
