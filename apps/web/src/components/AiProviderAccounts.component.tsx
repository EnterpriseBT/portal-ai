import React from "react";

import { Button, Stack, StatusMessage, Typography } from "@portalai/core/ui";

import { AiProviderLogoUI } from "./AiProviderLogo.component";
import type { AiProviderAccountView } from "../utils/ai-models-view.util";

export interface AiProviderAccountsUIProps {
  accounts: AiProviderAccountView[];
  /** False when the plan doesn't include bring-your-own keys. */
  entitled: boolean;
  /** Shown when not entitled, e.g. the shared upgrade link. */
  upgradeAction?: React.ReactNode;
  onAdd: () => void;
  onReplace: (id: string) => void;
  onRemove: (id: string) => void;
}

/**
 * Settings → AI models → Provider accounts (#1178 design for #1181): the
 * org's own provider keys, masked, with Replace and Remove. A key the
 * provider rejected pauses AI for the roles it covers, which reads
 * differently from a fallback: nothing serves those roles until it's
 * replaced. Callers without permission to manage keys don't see this part.
 * On a plan without own accounts, saved accounts stay listed so they can be
 * removed; adding and replacing need the plan.
 */
export const AiProviderAccountsUI: React.FC<AiProviderAccountsUIProps> = ({
  accounts,
  entitled,
  upgradeAction,
  onAdd,
  onReplace,
  onRemove,
}) => (
  <Stack spacing={2}>
    <Typography variant="h5" component="h3">
      Provider accounts
    </Typography>
    <Typography variant="body2" color="text.secondary">
      {
        "Run features on your organization's own provider account instead of Portals AI's. Keys are stored encrypted and never shown again."
      }
    </Typography>
    {!entitled ? (
      <Stack spacing={1}>
        <Typography variant="body2">
          {accounts.some((a) => a.usedBy.length > 0)
            ? "Your plan doesn't include your own provider accounts, so features on them are paused. You can still remove them."
            : accounts.length > 0
              ? "Your plan doesn't include your own provider accounts. You can still remove the ones saved."
              : "Your plan doesn't include your own provider accounts."}
        </Typography>
        {upgradeAction}
      </Stack>
    ) : null}
    {entitled && accounts.length === 0 ? (
      <Typography variant="body2">No provider accounts yet.</Typography>
    ) : null}
    {accounts.length > 0 ? (
      <Stack role="list" spacing={2}>
        {accounts.map((a) => (
          <Stack role="listitem" key={a.id} spacing={1}>
            <Typography variant="subtitle1" component="h4">
              {a.name}
            </Typography>
            <Stack direction="row" spacing={1} alignItems="center">
              <AiProviderLogoUI provider={a.providerId} />
              <Typography variant="body2">
                {a.provider} · Key {a.maskedKey}
              </Typography>
            </Stack>
            <Typography variant="body2" color="text.secondary">
              {a.usedBy.length > 0
                ? `Used by ${a.usedBy.join(", ")}`
                : "Not used by any feature"}
            </Typography>
            {a.status === "rejected" && entitled ? (
              <StatusMessage
                variant="error"
                message={`This key can't be used.${
                  a.rejectedReason ? ` ${a.rejectedReason}` : ""
                }${
                  a.usedBy.length > 0
                    ? ` AI is paused for ${a.usedBy.join(", ")} until you replace it.`
                    : ""
                }`}
              />
            ) : null}
            <Stack direction="row" spacing={1}>
              {entitled ? (
                <Button
                  type="button"
                  variant="outlined"
                  size="small"
                  onClick={() => onReplace(a.id)}
                  aria-label={`Replace ${a.name}`}
                >
                  Replace
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outlined"
                size="small"
                color="error"
                onClick={() => onRemove(a.id)}
                aria-label={`Remove ${a.name}`}
              >
                Remove
              </Button>
            </Stack>
          </Stack>
        ))}
      </Stack>
    ) : null}
    {entitled ? (
      <Stack direction="row">
        <Button type="button" variant="contained" onClick={onAdd}>
          Add provider account
        </Button>
      </Stack>
    ) : null}
  </Stack>
);
