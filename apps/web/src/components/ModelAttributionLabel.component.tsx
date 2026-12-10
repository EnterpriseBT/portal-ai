import React from "react";

import { Link } from "@mui/material";

import { Typography } from "@portalai/core/ui";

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
