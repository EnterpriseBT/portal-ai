import React, { useState } from "react";

import {
  Checkbox,
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { AiModelRole } from "@portalai/core/registries";

import { FormAlert } from "./FormAlert.component";
import type { AiCredentialRoleChoice } from "../utils/ai-models-view.util";
import type { ServerError } from "../utils/api.util";

export interface AiCredentialUseForDialogUIProps {
  open: boolean;
  /** The account just saved, e.g. "Acme Anthropic key". */
  accountName: string;
  /** That provider's roles, ticked as they should start. */
  roles: AiCredentialRoleChoice[];
  isPending: boolean;
  serverError?: ServerError | null;
  /** Moves the ticked roles to the account; the rest stay as they are. */
  onConfirm: (roles: AiModelRole[]) => void;
  /** Skip: the key is saved, and no role uses it yet. */
  onClose: () => void;
}

/**
 * The step after saving a provider account (#1178 design for #1181):
 * which of that provider's features should run on it.
 */
export const AiCredentialUseForDialogUI: React.FC<
  AiCredentialUseForDialogUIProps
> = ({
  open,
  accountName,
  roles,
  isPending,
  serverError,
  onConfirm,
  onClose,
}) => {
  const [checked, setChecked] = useState<Set<AiModelRole>>(
    () => new Set(roles.filter((r) => r.checked).map((r) => r.role))
  );
  const confirm = () =>
    onConfirm(roles.map((r) => r.role).filter((r) => checked.has(r)));
  const toggle = (role: AiModelRole, on: boolean) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (on) next.add(role);
      else next.delete(role);
      return next;
    });

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={`Use ${accountName} for`}
      maxWidth="sm"
      fullWidth
      pending={isPending}
      submitDisabled={isPending}
      onSubmit={confirm}
      actions={
        <Stack direction="row" spacing={1}>
          <GatedButton
            type="button"
            variant="outlined"
            onClick={onClose}
            gate={pendingGate(isPending, "Wait for this to finish")}
          >
            Not now
          </GatedButton>
          <GatedButton
            type="button"
            variant="contained"
            onClick={confirm}
            gate={pendingGate(isPending, "Saving…")}
          >
            {isPending ? "Saving…" : "Use for these"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2}>
        <Typography variant="body2">
          {
            "The key is saved. Choose which features run on it; the others keep running on Portals AI's account."
          }
        </Typography>
        <Stack role="group" aria-label="Features">
          {roles.map((r) => (
            <Checkbox
              key={r.role}
              label={r.name}
              checked={checked.has(r.role)}
              onChange={(on) => toggle(r.role, on)}
            />
          ))}
        </Stack>
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
