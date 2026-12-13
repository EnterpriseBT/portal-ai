import React from "react";

import { Link } from "@mui/material";

import type { AiModelAttribution } from "@portalai/core/registries";
import { Typography } from "@portalai/core/ui";

import { RouterLink } from "./RouterLink.component";
import { aiAccountName } from "../utils/ai-account-name.util";
import { AI_MODELS_SETTINGS_HREF } from "../utils/routes.util";
import { getRuntimeConfig } from "../utils/runtime-config.util";

export interface ModelAttributionLabelUIProps {
  /** The model's display name, from the result's `model` attribution. */
  displayName: string;
  /** The account it ran on, as the user reads it ("Portals AI", a key's
   *  name, or a residency install's operator). */
  accountName: string;
  /** What the model did: "Suggested by", "Written by". Omit for none. */
  verb?: string;
  /** Where the AI models settings live. */
  href: string;
  /** The router's link, so the label navigates without a reload. */
  linkComponent?: React.ElementType;
}

/**
 * The line each AI output carries naming the model that produced it and
 * whose account it ran on (#1178), linking to Settings → AI models.
 */
export const ModelAttributionLabelUI: React.FC<
  ModelAttributionLabelUIProps
> = ({ displayName, accountName, verb, href, linkComponent }) => {
  const text = `${displayName} · ${accountName}`;
  return (
    <Typography variant="caption" color="text.secondary">
      {verb ? `${verb} ` : null}
      <Link
        href={href}
        component={linkComponent ?? "a"}
        color="inherit"
        aria-label={`${verb ? `${verb} ` : ""}${text}. Open AI model settings`}
      >
        {text}
      </Link>
    </Typography>
  );
};

export interface ModelAttributionLabelProps {
  /** The result's attribution; nothing renders without one (a result from
   *  before attribution, or one that made no model call). */
  model: AiModelAttribution | null | undefined;
  /** What the model did: "Suggested by", "Written by". */
  verb?: string;
}

/**
 * The label on an AI result (#1180): names its account for this install and
 * links to Settings → Organization → AI models through the router.
 */
export const ModelAttributionLabel: React.FC<ModelAttributionLabelProps> = ({
  model,
  verb,
}) => {
  if (!model) return null;
  return (
    <ModelAttributionLabelUI
      displayName={model.displayName}
      accountName={aiAccountName(
        model.account,
        getRuntimeConfig(),
        model.accountName
      )}
      verb={verb}
      href={AI_MODELS_SETTINGS_HREF}
      linkComponent={RouterLink}
    />
  );
};
