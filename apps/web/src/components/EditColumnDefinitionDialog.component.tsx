import React, { useState } from "react";

import {
  ColumnDefinitionUpdateRequestBodySchema,
  type ColumnDefinitionUpdateRequestBody,
} from "@portalai/core/contracts";
import { ColumnDataTypeEnum, resolveColumnUnit } from "@portalai/core/models";
import type {
  ColumnDefinition,
  ColumnDataType,
  OrgUnit,
} from "@portalai/core/models";
import {
  Button,
  GatedButton,
  Modal,
  pendingGate,
  Select,
  Stack,
  Typography,
} from "@portalai/core/ui";
import Alert from "@mui/material/Alert";
import Chip from "@mui/material/Chip";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";

import { FormAlert } from "./FormAlert.component";
import type { ServerError } from "../utils/api.util";
import {
  validateWithSchema,
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import {
  VALIDATION_PRESETS,
  VALIDATION_PRESET_VALUES,
  getTypeConfig,
  findPresetByPattern,
  validateRegex,
} from "../utils/column-definition-form.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  NumberColumnSettingsUI,
  type RenderNumberSettings,
} from "./NumberColumnSettings.component";
import type { UnitChoice } from "./UnitPicker.component";
import {
  ColumnNumberChangeConfirmUI,
  type ColumnUsage,
} from "./ColumnNumberChangeConfirm.component";

/**
 * Allowlist of permitted column definition type transitions.
 * Mirrors `apps/api/src/constants/column-definition-transitions.constants.ts`.
 */
const ALLOWED_TYPE_TRANSITIONS: Record<string, string[]> = {
  string: ["enum"],
  enum: ["string"],
  date: ["datetime"],
  datetime: ["date"],
  // #316: json ↔ geometry. json→geometry is pre-flighted server-side; a
  // failed conversion surfaces GEOMETRY_CONVERSION_FAILED via <FormAlert>.
  json: ["geometry"],
  geometry: ["json"],
};

const BLOCKED_TYPES = new Set(["reference", "reference-array"]);

// #414: derived, not hand-listed. A literal array here is a copy of the enum
// that has to be remembered — the same class of omission that left `geometry`
// out of the type maps in `column-definition-form.util.ts`.
const ALL_TYPES: readonly ColumnDataType[] = ColumnDataTypeEnum.options;

/** The unit a column definition stores, as the picker's choice. */
const storedUnit = (cd: ColumnDefinition): UnitChoice => ({
  currency: cd.unitCurrency ?? null,
  builtin: cd.unitBuiltin ?? null,
  orgUnitId: cd.unitOrgUnitId ?? null,
});

const changesNumberSettings = (
  body: ColumnDefinitionUpdateRequestBody
): boolean => body.scale !== undefined || body.unitCurrency !== undefined;

const sameUnit = (a: UnitChoice, b: UnitChoice): boolean =>
  a.currency === b.currency &&
  a.builtin === b.builtin &&
  a.orgUnitId === b.orgUnitId;

export interface EditColumnDefinitionDialogProps {
  open: boolean;
  onClose: () => void;
  columnDefinition: ColumnDefinition;
  onSubmit: (body: ColumnDefinitionUpdateRequestBody) => void;
  isPending?: boolean;
  serverError?: ServerError | null;
  /** Warnings returned by the API after a successful update (e.g. removed enum values). */
  warnings?: string[];
  /** #1349: renders a number column's settings; the page passes the wired
   *  `NumberColumnSettings`. Without it only built-in units are offered. */
  renderNumberSettings?: RenderNumberSettings;
  /** #1349: the organization's units, to name a unit change. */
  orgUnits?: readonly OrgUnit[];
  /** #1349: what uses the column, shown before a unit or decimal-places
   *  change; null while it's counted. */
  usage?: ColumnUsage | null;
}

const EditForm: React.FC<{
  columnDefinition: ColumnDefinition;
  onSubmit: (body: ColumnDefinitionUpdateRequestBody) => void;
  onClose: () => void;
  isPending?: boolean;
  serverError?: ServerError | null;
  warnings?: string[];
  renderNumberSettings?: RenderNumberSettings;
  orgUnits?: readonly OrgUnit[];
  usage?: ColumnUsage | null;
}> = ({
  columnDefinition,
  onSubmit,
  onClose,
  isPending = false,
  serverError,
  warnings,
  renderNumberSettings,
  orgUnits = [],
  usage = null,
}) => {
  // #1053: the definition as the dialog opened on it, and the only place the
  // form reads `columnDefinition`. The page refetches behind an open dialog;
  // comparing with the live row made another editor's change to a field look
  // like this editor's edit of it, and a save put the old value back.
  // The page keeps this dialog open if a save returns `warnings`. The update
  // route returns none today; if it starts to, this record has to take on
  // what was just saved, or a field changed back would read as unchanged.
  const [cd] = useState(columnDefinition);
  const [label, setLabel] = useState(cd.label);
  const [type, setType] = useState<ColumnDataType>(cd.type);
  const [description, setDescription] = useState(cd.description ?? "");
  const [preset, setPreset] = useState(() =>
    findPresetByPattern(cd.validationPattern)
  );
  const [validationPattern, setValidationPattern] = useState(
    cd.validationPattern ?? ""
  );
  const [validationMessage, setValidationMessage] = useState(
    cd.validationMessage ?? ""
  );
  const [canonicalFormat, setCanonicalFormat] = useState(
    cd.canonicalFormat ?? ""
  );
  // #1349: a number column's decimal places and unit.
  const [scale, setScale] = useState<number | null>(cd.scale ?? null);
  const [unit, setUnit] = useState<UnitChoice>(() => storedUnit(cd));
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [showRevalidationWarning, setShowRevalidationWarning] = useState(false);
  const [showNumberChangeConfirm, setShowNumberChangeConfirm] = useState(false);
  const [pendingBody, setPendingBody] =
    useState<ColumnDefinitionUpdateRequestBody | null>(null);
  const labelRef = useDialogAutoFocus(true);

  const allowedTargetTypes = BLOCKED_TYPES.has(cd.type)
    ? []
    : (ALLOWED_TYPE_TRANSITIONS[cd.type] ?? []);

  const typeConfig = getTypeConfig(type);

  const validate = (data: Record<string, unknown>, vp?: string): FormErrors => {
    // #801: only an edited label is checked. An unchanged one isn't sent, so a
    // label saved before the length limit doesn't block other edits.
    const { label: nextLabel, ...rest } = data;
    const result = validateWithSchema(
      ColumnDefinitionUpdateRequestBodySchema,
      nextLabel === cd.label ? rest : data
    );
    const errs = result.success ? {} : { ...result.errors };
    const regexError = validateRegex(vp ?? validationPattern);
    if (regexError) errs.validationPattern = regexError;
    return errs;
  };

  const handleTypeChange = (newType: ColumnDataType) => {
    const newConfig = getTypeConfig(newType);
    const prevConfig = getTypeConfig(type);
    setType(newType);
    if (!newConfig.validation.enabled) {
      setValidationPattern("");
      setValidationMessage("");
      setPreset("");
    }
    if (
      !newConfig.canonicalFormat.enabled ||
      newConfig.canonicalFormat.options !== prevConfig.canonicalFormat.options
    ) {
      setCanonicalFormat("");
    }
  };

  const handlePresetChange = (value: string) => {
    setPreset(value);
    const presetValues = VALIDATION_PRESET_VALUES[value];
    if (presetValues) {
      setValidationPattern(presetValues.pattern);
      setValidationMessage(presetValues.message);
    }
  };

  const buildBody = (): ColumnDefinitionUpdateRequestBody => {
    const body: ColumnDefinitionUpdateRequestBody = {};
    const trimLabel = label.trim();
    const trimDesc = description.trim();
    const trimValidationPattern = validationPattern.trim();
    const trimValidationMessage = validationMessage.trim();
    const trimCanonicalFormat = canonicalFormat.trim();

    if (trimLabel !== cd.label) body.label = trimLabel;
    if (type !== cd.type) body.type = type;
    if (trimDesc !== (cd.description ?? ""))
      body.description = trimDesc || null;
    if (trimValidationPattern !== (cd.validationPattern ?? ""))
      body.validationPattern = trimValidationPattern || null;
    if (trimValidationMessage !== (cd.validationMessage ?? ""))
      body.validationMessage = trimValidationMessage || null;
    if (trimCanonicalFormat !== (cd.canonicalFormat ?? ""))
      body.canonicalFormat = trimCanonicalFormat || null;
    // #1349: leaving `number` clears these on the server.
    if (type === "number") {
      if (scale !== (cd.scale ?? null)) body.scale = scale;
      if (!sameUnit(unit, storedUnit(cd))) {
        body.unitCurrency = unit.currency;
        body.unitBuiltin = unit.builtin;
        body.unitOrgUnitId = unit.orgUnitId;
      }
    }

    return body;
  };

  const needsRevalidation = (
    body: ColumnDefinitionUpdateRequestBody
  ): boolean =>
    body.validationPattern !== undefined ||
    body.canonicalFormat !== undefined ||
    // #1349: a scale change re-checks the stored values; a unit only relabels.
    body.scale !== undefined;

  const handleSubmit = () => {
    setTouched({ label: true, validationPattern: true });
    const formErrors = validate({ label: label.trim() });
    setErrors(formErrors);
    if (Object.keys(formErrors).length > 0) {
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }

    const body = buildBody();
    if (Object.keys(body).length === 0) {
      onClose();
      return;
    }

    // #1349: a unit or decimal-places change on a number column reaches
    // every entity mapping it, so it asks first, with what it reaches.
    // A column nothing maps yet reaches nothing, so it saves without asking.
    if (cd.type === "number" && changesNumberSettings(body)) {
      if (usage?.entities === 0) {
        onSubmit(body);
        return;
      }
      setPendingBody(body);
      setShowNumberChangeConfirm(true);
      return;
    }

    if (needsRevalidation(body)) {
      setPendingBody(body);
      setShowRevalidationWarning(true);
      return;
    }

    onSubmit(body);
  };

  const handleConfirmRevalidation = () => {
    if (pendingBody) {
      onSubmit(pendingBody);
      setShowRevalidationWarning(false);
      setShowNumberChangeConfirm(false);
      setPendingBody(null);
    }
  };

  const unitLabel = (choice: UnitChoice) =>
    resolveColumnUnit(
      {
        unitCurrency: choice.currency,
        unitBuiltin: choice.builtin,
        unitOrgUnitId: choice.orgUnitId,
      },
      new Map(orgUnits.map((u) => [u.id, u]))
    )?.label ?? null;
  const numberChange = pendingBody && {
    unitChange:
      pendingBody.unitCurrency !== undefined
        ? { from: unitLabel(storedUnit(cd)), to: unitLabel(unit) }
        : null,
    scaleChange:
      pendingBody.scale !== undefined
        ? { from: cd.scale ?? null, to: pendingBody.scale }
        : null,
  };

  const numberSettings = {
    scale,
    unit,
    onScaleChange: setScale,
    onUnitChange: setUnit,
    scaleChanged: cd.type === "number" && scale !== (cd.scale ?? null),
    disabled: isPending,
  };

  return (
    <Modal
      submitDisabled={isPending}
      pending={isPending}
      open
      onClose={onClose}
      title="Edit Column Definition"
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
            {isPending ? "Saving..." : "Save"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        {/* Key (read-only) */}
        <TextField
          label="Key"
          value={cd.key}
          disabled
          fullWidth
          size="small"
          slotProps={{ htmlInput: { "aria-readonly": true } }}
        />

        {/* Label */}
        <TextField
          inputRef={labelRef}
          label="Label"
          value={label}
          onChange={(e) => {
            setLabel(e.target.value);
            if (touched.label)
              setErrors(validate({ label: e.target.value.trim() }));
          }}
          onBlur={blurUnlessDialogControl(() => {
            setTouched((p) => ({ ...p, label: true }));
            setErrors(validate({ label: label.trim() }));
          })}
          error={touched.label && !!errors.label}
          helperText={touched.label && errors.label}
          slotProps={{
            htmlInput: { "aria-invalid": touched.label && !!errors.label },
          }}
          required
          fullWidth
          size="small"
        />

        {/* Type */}
        <TextField
          select
          label="Type"
          value={type}
          onChange={(e) => handleTypeChange(e.target.value as ColumnDataType)}
          fullWidth
          size="small"
          disabled={
            BLOCKED_TYPES.has(cd.type) && allowedTargetTypes.length === 0
          }
        >
          {ALL_TYPES.map((t) => {
            const isCurrent = t === cd.type;
            const isAllowed = isCurrent || allowedTargetTypes.includes(t);
            return (
              <MenuItem key={t} value={t} disabled={!isAllowed}>
                <Stack direction="row" spacing={1} alignItems="center">
                  <span>{t}</span>
                  {isCurrent && (
                    <Chip label="current" size="small" variant="outlined" />
                  )}
                </Stack>
              </MenuItem>
            );
          })}
        </TextField>

        {/* Description */}
        <TextField
          label="Description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          fullWidth
          size="small"
          multiline
          rows={2}
        />

        {/* Validation Preset */}
        <Select
          label="Validation Preset"
          value={preset}
          onChange={(e) => handlePresetChange(e.target.value)}
          options={VALIDATION_PRESETS}
          fullWidth
          size="small"
          disabled={!typeConfig.validation.enabled}
          helperText={
            !typeConfig.validation.enabled
              ? "Not applicable for this column type"
              : "Auto-populate validation pattern and message"
          }
        />

        {/* Validation Pattern */}
        <TextField
          label="Validation Pattern"
          value={validationPattern}
          onChange={(e) => {
            setValidationPattern(e.target.value);
            if (touched.validationPattern)
              setErrors(validate({ label: label.trim() }, e.target.value));
          }}
          onBlur={blurUnlessDialogControl(() => {
            setTouched((p) => ({ ...p, validationPattern: true }));
            setErrors(validate({ label: label.trim() }));
          })}
          fullWidth
          size="small"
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

        {/* Validation Message */}
        <TextField
          label="Validation Message"
          value={validationMessage}
          onChange={(e) => setValidationMessage(e.target.value)}
          fullWidth
          size="small"
          disabled={!typeConfig.validation.enabled}
          helperText={
            !typeConfig.validation.enabled
              ? "Not applicable for this column type"
              : "Shown when the pattern doesn't match"
          }
        />

        {/* #1349: a number column's places and unit replace its format. */}
        {type === "number" &&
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

        {/* Canonical Format */}
        {type !== "number" && (
          <Select
            label="Canonical Format"
            value={canonicalFormat}
            onChange={(e) => setCanonicalFormat(e.target.value)}
            options={typeConfig.canonicalFormat.options}
            fullWidth
            size="small"
            disabled={!typeConfig.canonicalFormat.enabled}
            helperText={
              !typeConfig.canonicalFormat.enabled
                ? "Not applicable for this column type"
                : "Normalizes the stored value before saving"
            }
          />
        )}

        {/* #1349: a unit or decimal-places change */}
        {showNumberChangeConfirm && numberChange && (
          <ColumnNumberChangeConfirmUI
            unitChange={numberChange.unitChange}
            scaleChange={numberChange.scaleChange}
            usage={usage}
            onConfirm={handleConfirmRevalidation}
            pending={isPending}
          />
        )}

        {/* Revalidation confirmation */}
        {showRevalidationWarning && (
          <Alert
            severity="info"
            action={
              <Button
                type="button"
                size="small"
                variant="contained"
                onClick={handleConfirmRevalidation}
              >
                Confirm &amp; Save
              </Button>
            }
          >
            <Typography variant="body2">
              Changing the validation pattern, canonical format or decimal
              places will trigger re-validation of affected records. This may
              take a moment.
            </Typography>
          </Alert>
        )}

        {/* Warnings */}
        {warnings && warnings.length > 0 && (
          <Alert severity="warning">
            <Typography variant="body2" sx={{ fontWeight: "bold", mb: 0.5 }}>
              Warnings:
            </Typography>
            {warnings.map((w, i) => (
              <Typography key={i} variant="body2">
                {w}
              </Typography>
            ))}
          </Alert>
        )}

        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

export const EditColumnDefinitionDialog: React.FC<
  EditColumnDefinitionDialogProps
> = ({
  open,
  onClose,
  columnDefinition,
  onSubmit,
  isPending = false,
  serverError,
  warnings,
  renderNumberSettings,
  orgUnits,
  usage,
}) => {
  if (!open) return null;

  return (
    <EditForm
      key={columnDefinition.id}
      columnDefinition={columnDefinition}
      onSubmit={onSubmit}
      onClose={onClose}
      isPending={isPending}
      serverError={serverError}
      warnings={warnings}
      renderNumberSettings={renderNumberSettings}
      orgUnits={orgUnits}
      usage={usage}
    />
  );
};
