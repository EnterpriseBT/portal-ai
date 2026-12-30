import React, { useState } from "react";

import { z } from "zod";
import FormControlLabel from "@mui/material/FormControlLabel";
import Switch from "@mui/material/Switch";
import TextField from "@mui/material/TextField";
import { keyField } from "@portalai/core/contracts";
import type { FieldMappingCreateRequestBody } from "@portalai/core/contracts";
import {
  AsyncSearchableSelect,
  GatedButton,
  Modal,
  pendingGate,
  Stack,
} from "@portalai/core/ui";
import type { SelectOption } from "@portalai/core/ui";
import { KEY_PATTERN } from "@portalai/core/utils";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import {
  validateWithSchema,
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { getTypeConfig } from "../utils/column-definition-form.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../utils/use-label-key.util";

// ── Validation ──────────────────────────────────────────────────────

const CreateFieldMappingFormSchema = z.object({
  connectorEntityId: z.string().min(1, "Connector entity is required"),
  sourceField: z.string().trim().min(1, "Source field is required"),
  normalizedKey: keyField("Normalized key").regex(
    KEY_PATTERN,
    "Must be lowercase alphanumeric with underscores, starting with a letter"
  ),
  isPrimaryKey: z.boolean(),
  refNormalizedKey: z.string().nullable(),
  refEntityKey: z.string().nullable(),
});

interface CreateFieldMappingFormState {
  connectorEntityId: string;
  sourceField: string;
  normalizedKey: string;
  isPrimaryKey: boolean;
  required: boolean;
  defaultValue: string;
  format: string;
  enumValues: string;
  refNormalizedKey: string | null;
  refEntityKey: string | null;
}

const INITIAL_FORM: CreateFieldMappingFormState = {
  connectorEntityId: "",
  sourceField: "",
  normalizedKey: "",
  isPrimaryKey: false,
  required: false,
  defaultValue: "",
  format: "",
  enumValues: "",
  refNormalizedKey: null,
  refEntityKey: null,
};

function validateForm(form: CreateFieldMappingFormState): FormErrors {
  const result = validateWithSchema(CreateFieldMappingFormSchema, {
    connectorEntityId: form.connectorEntityId,
    sourceField: form.sourceField,
    normalizedKey: form.normalizedKey,
    isPrimaryKey: form.isPrimaryKey,
    refNormalizedKey: form.refNormalizedKey,
    refEntityKey: form.refEntityKey,
  });
  return result.success ? {} : result.errors;
}

// ── Component ───────────────────────────────────────────────────────

export interface CreateFieldMappingDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (body: FieldMappingCreateRequestBody) => void;
  onSearchConnectorEntities: (query: string) => Promise<SelectOption[]>;
  onSearchConnectorEntitiesForRefKey: (
    query: string
  ) => Promise<SelectOption[]>;
  isPending: boolean;
  serverError: ServerError | null;
  columnDefinitionId: string;
  columnDefinitionLabel: string;
  columnDefinitionType: string;
}

export const CreateFieldMappingDialog: React.FC<
  CreateFieldMappingDialogProps
> = ({
  open,
  onClose,
  onSubmit,
  onSearchConnectorEntities,
  onSearchConnectorEntitiesForRefKey,
  isPending,
  serverError,
  columnDefinitionId,
  columnDefinitionLabel,
  columnDefinitionType,
}) => {
  const [form, setForm] = useState<CreateFieldMappingFormState>(INITIAL_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const connectorEntityRef = useDialogAutoFocus(open);
  // #1481: the normalized key follows the source field until it's edited.
  const labelKey = useLabelKey({ resetToken: open });

  const typeConfig = getTypeConfig(columnDefinitionType);

  React.useEffect(() => {
    if (open) {
      setForm(INITIAL_FORM);
      setErrors({});
      setTouched({});
    }
  }, [open]);

  const handleChange = <K extends keyof CreateFieldMappingFormState>(
    field: K,
    value: CreateFieldMappingFormState[K]
  ) => {
    let next = { ...form, [field]: value };
    if (field === "sourceField" && typeof value === "string") {
      const key = labelKey.keyForLabel(value);
      if (key !== undefined) next = { ...next, normalizedKey: key };
    }
    if (field === "normalizedKey" && typeof value === "string") {
      labelKey.keyEdited(value);
    }
    setForm(next);
    if (touched[field] || (field === "sourceField" && touched.normalizedKey)) {
      setErrors(validateForm(next));
    }
  };

  const handleBlur = (field: keyof CreateFieldMappingFormState) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    setErrors(validateForm(form));
  };

  const handleSubmit = () => {
    setTouched({
      connectorEntityId: true,
      sourceField: true,
      normalizedKey: true,
    });
    const formErrors = validateForm(form);
    setErrors(formErrors);
    if (Object.keys(formErrors).length > 0) {
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }

    const trimDefault = form.defaultValue.trim();
    const trimFormat = form.format.trim();
    const trimEnum = form.enumValues.trim();

    onSubmit({
      connectorEntityId: form.connectorEntityId,
      columnDefinitionId,
      sourceField: form.sourceField.trim(),
      normalizedKey: form.normalizedKey,
      required: form.required,
      defaultValue: trimDefault || null,
      format: trimFormat || null,
      enumValues:
        columnDefinitionType === "enum" && trimEnum
          ? trimEnum
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : null,
      isPrimaryKey: form.isPrimaryKey,
      refNormalizedKey: form.refNormalizedKey,
      refEntityKey: form.refEntityKey,
    });
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title="New Field Mapping"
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
          label="Column Definition"
          value={columnDefinitionLabel}
          disabled
          fullWidth
        />
        <AsyncSearchableSelect
          inputRef={connectorEntityRef}
          label="Connector Entity"
          value={form.connectorEntityId || null}
          onChange={(val) => handleChange("connectorEntityId", val ?? "")}
          onSearch={onSearchConnectorEntities}
          // #829: the picker lists only entities the caller can write.
          noOptionsText="No entities you can edit"
          error={touched.connectorEntityId && !!errors.connectorEntityId}
          helperText={
            touched.connectorEntityId ? errors.connectorEntityId : undefined
          }
          required
        />
        <TextField
          label="Source Field"
          value={form.sourceField}
          onChange={(e) => handleChange("sourceField", e.target.value)}
          onBlur={blurUnlessDialogControl(() => handleBlur("sourceField"))}
          error={touched.sourceField && !!errors.sourceField}
          helperText={touched.sourceField && errors.sourceField}
          slotProps={{
            htmlInput: {
              "aria-invalid": touched.sourceField && !!errors.sourceField,
            },
          }}
          required
          fullWidth
        />
        <TextField
          label="Normalized Key"
          value={form.normalizedKey}
          onChange={(e) => handleChange("normalizedKey", e.target.value)}
          onBlur={blurUnlessDialogControl(() => handleBlur("normalizedKey"))}
          error={touched.normalizedKey && !!errors.normalizedKey}
          helperText={
            (touched.normalizedKey && errors.normalizedKey) ||
            (labelKey.following ? KEY_FOLLOWS_LABEL_HELPER : undefined)
          }
          slotProps={{
            htmlInput: {
              "aria-invalid": touched.normalizedKey && !!errors.normalizedKey,
            },
          }}
          required
          fullWidth
        />
        <FormControlLabel
          control={
            <Switch
              checked={form.isPrimaryKey}
              onChange={(e) => handleChange("isPrimaryKey", e.target.checked)}
            />
          }
          label="Primary Key"
        />
        <FormControlLabel
          control={
            <Switch
              checked={form.required}
              onChange={(e) => handleChange("required", e.target.checked)}
            />
          }
          label="Required"
        />
        <TextField
          label="Default Value"
          value={form.defaultValue}
          onChange={(e) => handleChange("defaultValue", e.target.value)}
          fullWidth
        />
        <TextField
          label="Format"
          value={form.format}
          onChange={(e) => handleChange("format", e.target.value)}
          fullWidth
          disabled={!typeConfig.format.enabled}
          helperText={typeConfig.format.helperText}
        />
        {columnDefinitionType === "enum" && (
          <TextField
            label="Enum Values"
            value={form.enumValues}
            onChange={(e) => handleChange("enumValues", e.target.value)}
            fullWidth
            helperText="Comma-separated list of allowed values"
          />
        )}
        {(columnDefinitionType === "reference" ||
          columnDefinitionType === "reference-array") && (
          <>
            <AsyncSearchableSelect
              label="Ref Entity Key"
              value={form.refEntityKey}
              onChange={(val) => handleChange("refEntityKey", val)}
              onSearch={onSearchConnectorEntitiesForRefKey}
            />
            <TextField
              label="Ref Normalized Key"
              value={form.refNormalizedKey ?? ""}
              onChange={(e) =>
                handleChange("refNormalizedKey", e.target.value || null)
              }
              fullWidth
              helperText="Normalized key of the referenced field in the target entity"
            />
          </>
        )}
        <FormAlert serverError={serverError} />
      </Stack>
    </Modal>
  );
};
