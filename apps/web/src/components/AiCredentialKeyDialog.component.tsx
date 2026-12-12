import React, { useState } from "react";

import TextField from "@mui/material/TextField";

import type {
  AiCredentialCreateBody,
  AiCredentialReplaceBody,
} from "@portalai/core/contracts";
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
import {
  EMPTY_CREDENTIAL_FORM,
  credentialFieldsFor,
  validateCredentialForm,
  type AiCredentialFieldDef,
  type AiCredentialFormValues,
} from "../utils/ai-credential-form.util";
import type { ServerError } from "../utils/api.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";

type FieldName = keyof AiCredentialFormValues;

export interface AiCredentialKeyDialogUIProps {
  open: boolean;
  /** Set to replace an existing account's key; its provider and name are
   *  fixed. Unset to add a new account. */
  replacing?: {
    name: string;
    provider: AiConnectionType;
    providerName: string;
  } | null;
  /** The providers this org may save an account for. */
  providers: { id: AiConnectionType; name: string }[];
  /** True while the key is saved and tested against the provider. */
  isTesting: boolean;
  /** The save's failure, including a failed test with its cause. */
  serverError?: ServerError | null;
  /** The request body: the chosen provider's fields, and the name when
   *  adding (#1181). */
  onSubmit: (body: AiCredentialCreateBody | AiCredentialReplaceBody) => void;
  onClose: () => void;
}

/**
 * Add a provider account, or replace its key (#1178 design, wired in
 * #1181). Each provider asks for its own fields (an API key; Azure's
 * resource; Bedrock's access key and region; Vertex's key file and
 * location), validated by the core request contract. Saving tests the key
 * with the provider before it's kept; a failed test shows its cause here and
 * keeps nothing.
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
  const seed = (): AiCredentialFormValues =>
    open && replacing
      ? {
          ...EMPTY_CREDENTIAL_FORM,
          name: replacing.name,
          provider: replacing.provider,
        }
      : EMPTY_CREDENTIAL_FORM;
  const [form, setForm] = useState(seed);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<FormErrors>({});
  // The key file's name, shown once it's read; the contents stay in state.
  const [fileName, setFileName] = useState<string | null>(null);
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
    setFileName(null);
  }
  const firstRef = useDialogAutoFocus(open);
  const fields = credentialFieldsFor(form.provider);

  const validate = (next = form) => validateCredentialForm(next, !!replacing);

  const update = (field: FieldName, value: string) => {
    // A provider change drops the other provider's secrets.
    const next =
      field === "provider"
        ? { ...EMPTY_CREDENTIAL_FORM, name: form.name, provider: value }
        : { ...form, [field]: value };
    if (field === "provider") setFileName(null);
    setForm(next);
    if (touched[field] || field === "provider") {
      const r = validate(next);
      setErrors(r.success ? {} : r.errors);
    }
  };
  const blur = (field: FieldName) =>
    blurUnlessDialogControl(() => {
      setTouched((t) => ({ ...t, [field]: true }));
      const r = validate();
      setErrors(r.success ? {} : r.errors);
    });

  const readFile = (field: FieldName, file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setFileName(file.name);
      setTouched((t) => ({ ...t, [field]: true }));
      const next = { ...form, [field]: String(reader.result ?? "") };
      setForm(next);
      const r = validate(next);
      setErrors(r.success ? {} : r.errors);
    };
    reader.readAsText(file);
  };

  const handleSubmit = () => {
    setTouched(
      Object.fromEntries(
        ["provider", "name", ...fields.map((f) => f.key)].map((k) => [k, true])
      )
    );
    const r = validate();
    if (!r.success) {
      setErrors(r.errors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    setErrors({});
    onSubmit(r.data);
  };

  const invalid = (f: FieldName) => !!touched[f] && !!errors[f];

  const renderField = (f: AiCredentialFieldDef, index: number) => {
    const ref = replacing && index === 0 ? firstRef : undefined;
    if (f.file) {
      return (
        <TextField
          key={f.key}
          inputRef={ref}
          label={f.label}
          type="file"
          required
          fullWidth
          onChange={(e) =>
            readFile(f.key, (e.target as HTMLInputElement).files?.[0])
          }
          onBlur={blur(f.key)}
          error={invalid(f.key)}
          helperText={
            invalid(f.key)
              ? errors[f.key]
              : fileName
                ? `Read ${fileName}`
                : f.helperText
          }
          slotProps={{
            inputLabel: { shrink: true },
            htmlInput: {
              accept: "application/json,.json",
              "aria-invalid": invalid(f.key),
            },
          }}
        />
      );
    }
    return (
      <TextField
        key={f.key}
        inputRef={ref}
        label={f.label}
        type={f.secret ? "password" : "text"}
        autoComplete="off"
        required
        fullWidth
        value={form[f.key]}
        onChange={(e) => update(f.key, e.target.value)}
        onBlur={blur(f.key)}
        error={invalid(f.key)}
        helperText={invalid(f.key) ? errors[f.key] : f.helperText}
        slotProps={{ htmlInput: { "aria-invalid": invalid(f.key) } }}
      />
    );
  };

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
                invalid("name")
                  ? errors.name
                  : "How you'll recognise this account"
              }
              slotProps={{ htmlInput: { "aria-invalid": invalid("name") } }}
            />
          </>
        )}
        {fields.map(renderField)}
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};
