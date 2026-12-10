import React, { useState } from "react";

import { z } from "zod";
import TextField from "@mui/material/TextField";

import { nameField } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Select,
  Stack,
  Typography,
} from "@portalai/core/ui";

import type { AiConnectionType } from "@portalai/core/registries";

import { AiProviderLogoUI } from "./AiProviderLogo.component";
import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  focusFirstInvalidField,
  validateWithSchema,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";

/**
 * The form's rules. #1181 moves this to a core request contract, which
 * the API's 400 will share.
 */
const AiCredentialKeyFormSchema = z.object({
  provider: z.string().min(1, "Choose a provider"),
  name: nameField("Name"),
  apiKey: z.string().trim().min(1, "Enter the key").max(4096),
});
type AiCredentialKeyForm = z.infer<typeof AiCredentialKeyFormSchema>;

export interface AiCredentialKeyDialogUIProps {
  open: boolean;
  /** Set to replace an existing account's key; its provider and name are
   *  fixed. Unset to add a new account. */
  replacing?: {
    name: string;
    provider: AiConnectionType;
    providerName: string;
  } | null;
  /** The providers this install can route an org's own key to. */
  providers: { id: AiConnectionType; name: string }[];
  /** True while the key is saved and tested against the provider. */
  isTesting: boolean;
  /** The save's failure, including a failed test with the provider's
   *  reason. */
  serverError?: ServerError | null;
  onSubmit: (form: AiCredentialKeyForm) => void;
  onClose: () => void;
}

const EMPTY = { provider: "", name: "", apiKey: "" };

/**
 * Add a provider account, or replace its key (#1178 design for #1181).
 * Saving tests the key with the provider before it's kept; a failed test
 * shows the provider's reason here and keeps nothing.
 */
export const AiCredentialKeyDialogUI: React.FC<
  AiCredentialKeyDialogUIProps
> = ({
  open,
  replacing,
  providers,
  isTesting,
  serverError,
  onSubmit,
  onClose,
}) => {
  const seed = () =>
    open && replacing
      ? { ...EMPTY, name: replacing.name, provider: replacing.provider }
      : EMPTY;
  const [form, setForm] = useState(seed);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<FormErrors>({});
  // Start clean on every open and close, and for each account replaced: a
  // cancelled key mustn't stay in state, nor one account's name and
  // provider reach another's replace.
  const seedKey = open
    ? `open:${replacing?.provider ?? ""}:${replacing?.name ?? ""}`
    : "closed";
  const [seededFor, setSeededFor] = useState(seedKey);
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    setForm(seed());
    setTouched({});
    setErrors({});
  }
  const firstRef = useDialogAutoFocus(open);

  const validate = (next = form) =>
    validateWithSchema(AiCredentialKeyFormSchema, next);

  const update = (field: keyof typeof EMPTY, value: string) => {
    const next = { ...form, [field]: value };
    setForm(next);
    if (touched[field]) {
      const r = validate(next);
      setErrors(r.success ? {} : r.errors);
    }
  };
  const blur = (field: keyof typeof EMPTY) =>
    blurUnlessDialogControl(() => {
      setTouched((t) => ({ ...t, [field]: true }));
      const r = validate();
      setErrors(r.success ? {} : r.errors);
    });

  const handleSubmit = () => {
    setTouched({ provider: true, name: true, apiKey: true });
    const r = validate();
    if (!r.success) {
      setErrors(r.errors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    setErrors({});
    onSubmit(r.data);
  };

  const invalid = (f: keyof typeof EMPTY) => !!touched[f] && !!errors[f];

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        replacing ? `Replace key for ${replacing.name}` : "Add provider account"
      }
      maxWidth="sm"
      fullWidth
      pending={isTesting}
      submitDisabled={isTesting}
      onSubmit={handleSubmit}
      actions={
        <Stack direction="row" spacing={1}>
          <GatedButton
            type="button"
            variant="outlined"
            onClick={onClose}
            gate={pendingGate(isTesting, "Wait for the test to finish")}
          >
            Cancel
          </GatedButton>
          <GatedButton
            type="button"
            variant="contained"
            onClick={handleSubmit}
            gate={pendingGate(isTesting, "Testing key…")}
          >
            {isTesting ? "Testing key…" : "Test and save"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2}>
        <Typography variant="body2" color="text.secondary">
          {
            "The key is tested with the provider before it's saved, then stored encrypted. You won't see it again."
          }
        </Typography>
        {replacing ? (
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography variant="body2">Provider:</Typography>
            <AiProviderLogoUI provider={replacing.provider} />
            <Typography variant="body2">{replacing.providerName}</Typography>
          </Stack>
        ) : (
          <>
            <Select
              inputRef={firstRef}
              label="Provider"
              required
              fullWidth
              value={form.provider}
              options={providers.map((p) => ({
                value: p.id,
                label: p.name,
                icon: <AiProviderLogoUI provider={p.id} />,
              }))}
              onChange={(e) => update("provider", String(e.target.value))}
              onBlur={blur("provider")}
              error={invalid("provider")}
              helperText={invalid("provider") && errors.provider}
              slotProps={{ htmlInput: { "aria-invalid": invalid("provider") } }}
            />
            <TextField
              label="Name"
              required
              fullWidth
              value={form.name}
              onChange={(e) => update("name", e.target.value)}
              onBlur={blur("name")}
              error={invalid("name")}
              helperText={
                invalid("name") ? errors.name : "How you'll recognise this key"
              }
              slotProps={{ htmlInput: { "aria-invalid": invalid("name") } }}
            />
          </>
        )}
        <TextField
          inputRef={replacing ? firstRef : undefined}
          label="API key"
          type="password"
          autoComplete="off"
          required
          fullWidth
          value={form.apiKey}
          onChange={(e) => update("apiKey", e.target.value)}
          onBlur={blur("apiKey")}
          error={invalid("apiKey")}
          helperText={invalid("apiKey") && errors.apiKey}
          slotProps={{ htmlInput: { "aria-invalid": invalid("apiKey") } }}
        />
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
