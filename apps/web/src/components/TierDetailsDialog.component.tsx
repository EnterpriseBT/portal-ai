import React, { useId } from "react";

import type { BillingTier } from "@portalai/core/contracts";
import { AI_PROVIDER_NAMES } from "@portalai/core/registries";
import { Box, Modal, Stack, Typography } from "@portalai/core/ui";
import { formatRoleModels } from "@portalai/core/utils";

import { AiProviderLogoUI } from "./AiProviderLogo.component";
import { ToolPackChip } from "./ToolPackChip.component";
import { tierProviders } from "../utils/tier-format.util";

export interface TierDetailsDialogUIProps {
  tier: BillingTier;
  open: boolean;
  onClose: () => void;
}

/**
 * A plan's full lists (#1183): its toolpacks as chips, the AI providers
 * serving its models with their marks, and each AI feature's models. They
 * grow with the catalog, so the Billing card opens them here instead of
 * expanding in place. Read-only: nothing to submit.
 */
export const TierDetailsDialogUI: React.FC<TierDetailsDialogUIProps> = ({
  tier,
  open,
  onClose,
}) => {
  const id = useId();
  const packs = tier.policy.entitlements.builtinToolpacks;
  const providers = tierProviders(tier.models);
  const modelRows = formatRoleModels(tier.models);

  return (
    <Modal
      open={open}
      onClose={onClose}
      maxWidth="sm"
      fullWidth
      title={`${tier.displayName} plan details`}
    >
      <Stack spacing={3}>
        <Stack spacing={1}>
          <Typography id={`${id}-packs`} variant="subtitle2" component="h3">
            Toolpacks
          </Typography>
          {packs.length > 0 ? (
            <Stack
              role="list"
              aria-labelledby={`${id}-packs`}
              direction="row"
              flexWrap="wrap"
              useFlexGap
              gap={1}
            >
              {packs.map((pack) => (
                <Box key={pack} role="listitem">
                  <ToolPackChip pack={pack} />
                </Box>
              ))}
            </Stack>
          ) : (
            <Typography variant="body2" color="text.secondary">
              None
            </Typography>
          )}
        </Stack>

        {providers.length > 0 && (
          <Stack spacing={1}>
            <Typography
              id={`${id}-providers`}
              variant="subtitle2"
              component="h3"
            >
              AI providers
            </Typography>
            <Stack
              role="list"
              aria-labelledby={`${id}-providers`}
              direction="row"
              flexWrap="wrap"
              useFlexGap
              gap={2}
            >
              {providers.map((provider) => (
                <Stack
                  key={provider}
                  role="listitem"
                  direction="row"
                  alignItems="center"
                  gap={0.75}
                >
                  <AiProviderLogoUI provider={provider} />
                  <Typography variant="body2">
                    {AI_PROVIDER_NAMES[provider]}
                  </Typography>
                </Stack>
              ))}
            </Stack>
          </Stack>
        )}

        {modelRows.length > 0 && (
          <Stack spacing={1}>
            <Typography variant="subtitle2" component="h3">
              AI models
            </Typography>
            {modelRows.map((row) => (
              <Box key={row.label}>
                <Typography variant="body2" color="text.secondary">
                  {row.label}
                </Typography>
                <Typography variant="body2">{row.value}</Typography>
              </Box>
            ))}
          </Stack>
        )}
      </Stack>
    </Modal>
  );
};
