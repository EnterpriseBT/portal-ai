import React, { useState } from "react";

import { z } from "zod";
import TextField from "@mui/material/TextField";
import { keyField, nameField } from "@portalai/core/contracts";
import type { ConnectorEntityCreateRequestBody } from "@portalai/core/contracts";
import {
  AsyncSearchableSelect,
  GatedButton,
  Modal,
  pendingGate,
  Stack,
} from "@portalai/core/ui";
import { KEY_PATTERN } from "@portalai/core/utils";

import { sdk } from "../api/sdk";
import { UnauthorizedState } from "./UnauthorizedState.component";
import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import {
  validateWithSchema,
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../utils/use-label-key.util";

// ── Types ────────────────────────────────────────────────────────────

interface EntityFormState {
  label: string;
  key: string;
  connectorInstanceId: string;
}

const EntityFormSchema = z.object({
  label: nameField("Label"),
  key: keyField().regex(
    KEY_PATTERN,
    "Key must start with a lowercase letter and contain only lowercase letters, numbers, and underscores"
  ),
  connectorInstanceId: z.string().min(1, "Connector instance is required"),
});

const INITIAL_FORM: EntityFormState = {
  label: "",
  key: "",
  connectorInstanceId: "",
};

function validateForm(form: EntityFormState): FormErrors {
  const result = validateWithSchema(EntityFormSchema, form);
  return result.success ? {} : result.errors;
}

// ── Component ────────────────────────────────────────────────────────

export interface CreateConnectorEntityDialogUIProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (body: ConnectorEntityCreateRequestBody) => void;
  isPending: boolean;
  serverError: ServerError | null;
  lockedConnectorInstance: { id: string; name: string } | null;
  /** #630: whether the caller may `read` connector instances (drives the picker's
   *  unauthorized panel). Defaults true. */
  canReadConnectors?: boolean;
  /** Searches the connector instances the caller may write to. */
  onSearchConnectorInstances: React.ComponentProps<
    typeof AsyncSearchableSelect
  >["onSearch"];
}

export const CreateConnectorEntityDialogUI: React.FC<
  CreateConnectorEntityDialogUIProps
> = ({
  open,
  onClose,
  onSubmit,
  isPending,
  serverError,
  canReadConnectors = true,
  lockedConnectorInstance,
  onSearchConnectorInstances,
}) => {
  const [form, setForm] = useState<EntityFormState>(INITIAL_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const labelRef = useDialogAutoFocus(open);
  const labelKey = useLabelKey({ resetToken: open });

  React.useEffect(() => {
    if (open) {
      setForm(
        lockedConnectorInstance
          ? { ...INITIAL_FORM, connectorInstanceId: lockedConnectorInstance.id }
          : INITIAL_FORM
      );
      setErrors({});
      setTouched({});
    }
  }, [open, lockedConnectorInstance]);

  const update = (next: EntityFormState) => {
    setForm(next);
    if (Object.values(touched).some(Boolean)) {
      setErrors(validateForm(next));
    }
  };

  const handleChange = (field: keyof EntityFormState, value: string) => {
    if (field === "key") labelKey.keyEdited(value);
    const next = { ...form, [field]: value };
    if (field === "label") {
      const key = labelKey.keyForLabel(value);
      if (key !== undefined) next.key = key;
    }
    update(next);
  };

  const handleBlur = (field: keyof EntityFormState) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    setErrors(validateForm(form));
  };

  const handleSubmit = () => {
    setTouched({ label: true, key: true, connectorInstanceId: true });
    const formErrors = validateForm(form);
    setErrors(formErrors);
    if (Object.keys(formErrors).length > 0) {
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    onSubmit({
      label: form.label.trim(),
      key: form.key,
      connectorInstanceId: form.connectorInstanceId,
    });
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title="New Entity"
      maxWidth="sm"
      fullWidth
      onSubmit={handleSubmit}
      actions={
        <Stack direction="row" spacing={1}>
          <GatedButton
            type="button"
            variant="outlined"
            onClick={onClose}
            gate={pendingGate(isPending, "Wait for this to finish")}
          >
            Cancel
          </GatedButton>
          <GatedButton
            type="button"
            variant="contained"
            onClick={handleSubmit}
            gate={pendingGate(isPending)}
          >
            {isPending ? "Creating..." : "Create"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2.5} sx={{ pt: 1 }}>
        <TextField
          inputRef={labelRef}
          label="Label"
          value={form.label}
          onChange={(e) => handleChange("label", e.target.value)}
          onBlur={blurUnlessDialogControl(() => handleBlur("label"))}
          error={touched.label && !!errors.label}
          helperText={touched.label && errors.label}
          slotProps={{
            htmlInput: { "aria-invalid": touched.label && !!errors.label },
          }}
          required
          fullWidth
        />
        <TextField
          label="Key"
          value={form.key}
          onChange={(e) => handleChange("key", e.target.value)}
          onBlur={blurUnlessDialogControl(() => handleBlur("key"))}
          error={touched.key && !!errors.key}
          helperText={
            (touched.key && errors.key) ||
            (labelKey.following
              ? KEY_FOLLOWS_LABEL_HELPER
              : 'e.g. "customer_orders"')
          }
          slotProps={{
            htmlInput: { "aria-invalid": touched.key && !!errors.key },
          }}
          required
          fullWidth
        />
        {lockedConnectorInstance ? (
          <TextField
            label="Connector Instance"
            value={lockedConnectorInstance.name}
            disabled
            fullWidth
          />
        ) : !canReadConnectors ? (
          <UnauthorizedState message="You don't have permission to view connectors." />
        ) : (
          <AsyncSearchableSelect
            label="Connector Instance"
            placeholder="Search connector instances..."
            value={form.connectorInstanceId || null}
            onChange={(val) => handleChange("connectorInstanceId", val ?? "")}
            onSearch={onSearchConnectorInstances}
            error={touched.connectorInstanceId && !!errors.connectorInstanceId}
            helperText={
              touched.connectorInstanceId
                ? errors.connectorInstanceId
                : undefined
            }
            required
          />
        )}
        <FormAlert serverError={serverError} />
      </Stack>
    </Modal>
  );
};

export interface CreateConnectorEntityDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (body: ConnectorEntityCreateRequestBody) => void;
  isPending: boolean;
  serverError: ServerError | null;
  lockedConnectorInstance: { id: string; name: string } | null;
  /** #630: whether the caller may `read` connector instances (drives the picker's
   *  unauthorized panel). Defaults true. */
  canReadConnectors?: boolean;
}

export const CreateConnectorEntityDialog: React.FC<
  CreateConnectorEntityDialogProps
> = (props) => {
  const { onSearch } = sdk.connectorInstances.search({
    defaultParams: { capability: "write" },
  });
  return (
    <CreateConnectorEntityDialogUI
      {...props}
      onSearchConnectorInstances={onSearch}
    />
  );
};
