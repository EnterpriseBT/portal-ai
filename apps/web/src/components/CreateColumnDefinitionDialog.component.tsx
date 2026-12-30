import React, { useState } from "react";

import { z } from "zod";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import { keyField, nameField } from "@portalai/core/contracts";
import type { ColumnDefinitionCreateRequestBody } from "@portalai/core/contracts";
import { ColumnDataTypeEnum } from "@portalai/core/models";
import {
  GatedButton,
  Modal,
  pendingGate,
  Select,
  Stack,
} from "@portalai/core/ui";
import { KEY_PATTERN } from "@portalai/core/utils";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import {
  validateWithSchema,
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../utils/use-label-key.util";
import {
  VALIDATION_PRESETS,
  VALIDATION_PRESET_VALUES,
  getTypeConfig,
  validateRegex,
} from "../utils/column-definition-form.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  NumberColumnSettingsUI,
  type RenderNumberSettings,
} from "./NumberColumnSettings.component";
import { NO_UNIT, type UnitChoice } from "./UnitPicker.component";

// ── Types ────────────────────────────────────────────────────────────

interface ColumnDefinitionFormState {
  key: string;
  label: string;
  type: string;
  description: string;
  preset: string;
  validationPattern: string;
  validationMessage: string;
  canonicalFormat: string;
  /** #1349: a number column's decimal places and unit. */
  scale: number | null;
  unit: UnitChoice;
}

const CreateColumnDefinitionFormSchema = z.object({
  key: keyField().regex(
    KEY_PATTERN,
    "Key must be lowercase alphanumeric with underscores, starting with a letter"
  ),
  label: nameField("Label"),
  type: ColumnDataTypeEnum,
});

const INITIAL_FORM: ColumnDefinitionFormState = {
  key: "",
  label: "",
  type: "string",
  description: "",
  preset: "",
  validationPattern: "",
  validationMessage: "",
  canonicalFormat: "",
  scale: null,
  unit: NO_UNIT,
};

function validateForm(form: ColumnDefinitionFormState): FormErrors {
  const result = validateWithSchema(CreateColumnDefinitionFormSchema, {
    key: form.key,
    label: form.label,
    type: form.type,
  });
  const errors = result.success ? {} : { ...result.errors };

  const regexError = validateRegex(form.validationPattern);
  if (regexError) errors.validationPattern = regexError;

  return errors;
}

// ── Component ────────────────────────────────────────────────────────

export interface CreateColumnDefinitionDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (body: ColumnDefinitionCreateRequestBody) => void;
  isPending: boolean;
  serverError: ServerError | null;
  /** #1349: renders a number column's settings; the page passes the wired
   *  `NumberColumnSettings`. Without it, the pure UI shows only the built-in
   *  units, with no way to add one. */
  renderNumberSettings?: RenderNumberSettings;
}

export const CreateColumnDefinitionDialog: React.FC<
  CreateColumnDefinitionDialogProps
> = ({
  open,
  onClose,
  onSubmit,
  isPending,
  serverError,
  renderNumberSettings,
}) => {
  const [form, setForm] = useState<ColumnDefinitionFormState>(INITIAL_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const labelRef = useDialogAutoFocus(open);
  const labelKey = useLabelKey({ resetToken: open });

  React.useEffect(() => {
    if (open) {
      setForm(INITIAL_FORM);
      setErrors({});
      setTouched({});
    }
  }, [open]);

  const typeConfig = getTypeConfig(form.type);

  const handleChange = (
    field: keyof ColumnDefinitionFormState,
    value: string | boolean
  ) => {
    let next = { ...form, [field]: value };

    if (field === "key" && typeof value === "string") {
      labelKey.keyEdited(value);
    }
    if (field === "label" && typeof value === "string") {
      const key = labelKey.keyForLabel(value);
      if (key !== undefined) next = { ...next, key };
    }

    if (field === "type" && typeof value === "string") {
      const newConfig = getTypeConfig(value);
      const prevConfig = getTypeConfig(form.type);
      if (!newConfig.validation.enabled) {
        next = {
          ...next,
          validationPattern: "",
          validationMessage: "",
          preset: "",
        };
      }
      if (
        !newConfig.canonicalFormat.enabled ||
        newConfig.canonicalFormat.options !== prevConfig.canonicalFormat.options
      ) {
        next = { ...next, canonicalFormat: "" };
      }
    }

    if (field === "preset" && typeof value === "string") {
      const presetValues = VALIDATION_PRESET_VALUES[value];
      if (presetValues) {
        next = {
          ...next,
          validationPattern: presetValues.pattern,
          validationMessage: presetValues.message,
        };
      }
    }

    setForm(next);
    if (touched[field] || (field === "label" && touched.key)) {
      setErrors(validateForm(next));
    }
  };

  const handleBlur = (field: keyof ColumnDefinitionFormState) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    setErrors(validateForm(form));
  };

  const handleSubmit = () => {
    setTouched({ key: true, label: true, type: true, validationPattern: true });
    const formErrors = validateForm(form);
    setErrors(formErrors);
    if (Object.keys(formErrors).length > 0) {
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }

    const trimDesc = form.description.trim();
    const trimValidationPattern = form.validationPattern.trim();
    const trimValidationMessage = form.validationMessage.trim();
    const trimCanonicalFormat = form.canonicalFormat.trim();

    const body: ColumnDefinitionCreateRequestBody = {
      key: form.key,
      label: form.label.trim(),
      type: form.type as ColumnDefinitionCreateRequestBody["type"],
      description: trimDesc || null,
      validationPattern: trimValidationPattern || null,
      validationMessage: trimValidationMessage || null,
      canonicalFormat: trimCanonicalFormat || null,
      // #316: geoRole (lat/lng) has no UI here yet — the coordinate-pair role
      // is consumed by the map (#314). Seeded lat/lng columns carry it; a
      // manually-created column defaults to null.
      geoRole: null,
      // #1349: a number column's decimal places and unit; null otherwise.
      ...(form.type === "number"
        ? {
            scale: form.scale,
            unitCurrency: form.unit.currency,
            unitBuiltin: form.unit.builtin,
            unitOrgUnitId: form.unit.orgUnitId,
          }
        : {
            scale: null,
            unitCurrency: null,
            unitBuiltin: null,
            unitOrgUnitId: null,
          }),
    };
    onSubmit(body);
  };

  const numberSettings = {
    scale: form.scale,
    unit: form.unit,
    onScaleChange: (scale: number | null) => setForm((f) => ({ ...f, scale })),
    onUnitChange: (unit: UnitChoice) => setForm((f) => ({ ...f, unit })),
    scaleChanged: false,
    disabled: isPending,
  };

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title="New Column Definition"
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
              : "e.g. customer_name")
          }
          slotProps={{
            htmlInput: { "aria-invalid": touched.key && !!errors.key },
          }}
          required
          fullWidth
        />
        <TextField
          select
          label="Type"
          value={form.type}
          onChange={(e) => handleChange("type", e.target.value)}
          fullWidth
        >
          {ColumnDataTypeEnum.options.map((t) => (
            <MenuItem key={t} value={t}>
              {t}
            </MenuItem>
          ))}
        </TextField>
        <TextField
          label="Description"
          value={form.description}
          onChange={(e) => handleChange("description", e.target.value)}
          fullWidth
          multiline
          rows={2}
        />
        <Select
          label="Validation Preset"
          value={form.preset}
          onChange={(e) => handleChange("preset", e.target.value)}
          options={VALIDATION_PRESETS}
          fullWidth
          disabled={!typeConfig.validation.enabled}
          helperText={
            !typeConfig.validation.enabled
              ? "Not applicable for this column type"
              : "Auto-populate validation pattern and message"
          }
        />
        <TextField
          label="Validation Pattern"
          value={form.validationPattern}
          onChange={(e) => handleChange("validationPattern", e.target.value)}
          onBlur={blurUnlessDialogControl(() =>
            handleBlur("validationPattern")
          )}
          fullWidth
          disabled={!typeConfig.validation.enabled}
          error={touched.validationPattern && !!errors.validationPattern}
          helperText={
            !typeConfig.validation.enabled
              ? "Not applicable for this column type"
              : (touched.validationPattern && errors.validationPattern) ||
                "Regex that values must match after coercion"
          }
          slotProps={{
            htmlInput: {
              "aria-invalid":
                touched.validationPattern && !!errors.validationPattern,
            },
          }}
        />
        <TextField
          label="Validation Message"
          value={form.validationMessage}
          onChange={(e) => handleChange("validationMessage", e.target.value)}
          fullWidth
          disabled={!typeConfig.validation.enabled}
          helperText={
            !typeConfig.validation.enabled
              ? "Not applicable for this column type"
              : "Shown when the pattern doesn't match"
          }
        />
        {form.type === "number" &&
          (renderNumberSettings ? (
            renderNumberSettings(numberSettings)
          ) : (
            <NumberColumnSettingsUI
              {...numberSettings}
              orgUnits={[]}
              addUnitGate={{ kind: "hide" }}
              onAddUnit={() => undefined}
            />
          ))}
        {form.type !== "number" && (
          <Select
            label="Canonical Format"
            value={form.canonicalFormat}
            onChange={(e) => handleChange("canonicalFormat", e.target.value)}
            options={typeConfig.canonicalFormat.options}
            fullWidth
            disabled={!typeConfig.canonicalFormat.enabled}
            helperText={
              !typeConfig.canonicalFormat.enabled
                ? "Not applicable for this column type"
                : "Normalizes the stored value before saving"
            }
          />
        )}
        <FormAlert serverError={serverError} />
      </Stack>
    </Modal>
  );
};
