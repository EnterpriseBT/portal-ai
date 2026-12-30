import React, { useMemo, useState } from "react";

import TextField from "@mui/material/TextField";

import type {
  PeriodSetCreateRequest,
  PeriodSetUpdateRequest,
} from "@portalai/core/contracts";
import {
  PERIOD_DATE_MAX,
  PERIOD_DATE_MIN,
  PeriodSetDefinitionSchema,
  type PeriodSet,
} from "@portalai/core/models";
import {
  Checkbox,
  DataTable,
  DateField,
  GatedButton,
  GatedIconButton,
  IconName,
  Modal,
  pendingGate,
  Select,
  Stack,
  StatusMessage,
  Typography,
} from "@portalai/core/ui";
import {
  formatCalendarDate,
  isYearSet,
  type FiscalYearContext,
} from "@portalai/core/utils";

import { FormAlert } from "./FormAlert.component";
import { sdk } from "../api/sdk";
import { periodSetSaveKeys } from "../api/period-sets.api";
import { toServerError, type ServerError } from "../utils/api.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { MONTH_LABELS, WEEKDAY_LABELS } from "../utils/period-set-display.util";
import {
  EMPTY_PERIOD_SET_FORM,
  NOT_A_YEAR_REASON,
  PERIOD_SET_PRESETS,
  WEEKS_PATTERNS,
  applyPreset,
  defaultNameTemplate,
  definitionFromForm,
  formFromSet,
  periodSetKeyFromName,
  previewPeriods,
  validatePeriodSetForm,
  type PeriodSetFormValues,
  type PeriodSetPreset,
} from "../utils/period-set-form.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../utils/use-label-key.util";

type ScalarField = Exclude<
  keyof PeriodSetFormValues,
  "periods" | "isFiscalYear"
>;

export interface PeriodSetEditorDialogUIProps {
  open: boolean;
  /** The set to edit; unset to add one. A set's key is fixed once made. */
  editing?: PeriodSet | null;
  /** The marked fiscal year, which sets that follow it are placed by;
   *  null for the calendar year. */
  fiscalYear: FiscalYearContext | null;
  /** Today in the organization's timezone: the preview shows the periods
   *  around it. */
  previewDate: string;
  isPending: boolean;
  serverError?: ServerError | null;
  onSubmit: (body: PeriodSetCreateRequest | PeriodSetUpdateRequest) => void;
  onClose: () => void;
}

const KIND_OPTIONS = [
  { value: "months", label: "Months (fiscal year, quarters, halves)" },
  { value: "weeks", label: "Weeks (4-4-5 and other retail calendars)" },
  { value: "cycle", label: "Repeating cycle (sprints)" },
  { value: "listed", label: "List of periods" },
];
const WEEKS_PATTERN_OPTIONS = [
  ...WEEKS_PATTERNS.map((p) => ({ value: p.value, label: p.label })),
  { value: "custom", label: "Custom…" },
];
const MONTH_OPTIONS = MONTH_LABELS.map((label, i) => ({
  value: String(i + 1),
  label,
}));
const WEEKDAY_OPTIONS = WEEKDAY_LABELS.map((label, i) => ({
  value: String(i),
  label,
}));

/**
 * Add or edit a period set (#1350): a pattern of months or weeks that
 * repeats each year, a cycle such as two-week sprints, or a list of named
 * periods. The preview shows the periods it makes, from the same generator
 * the server stores them with.
 */
export const PeriodSetEditorDialogUI: React.FC<
  PeriodSetEditorDialogUIProps
> = ({
  open,
  editing,
  fiscalYear,
  previewDate,
  isPending,
  serverError,
  onSubmit,
  onClose,
}) => {
  const seed = (): PeriodSetFormValues =>
    open && editing ? formFromSet(editing) : EMPTY_PERIOD_SET_FORM;
  const [form, setForm] = useState(seed);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<FormErrors>({});
  const [templateEdited, setTemplateEdited] = useState(false);
  const [preset, setPreset] = useState<PeriodSetPreset>("fiscal_quarters");
  const seedKey = open ? `open:${editing?.id ?? "new"}` : "closed";
  const [seededFor, setSeededFor] = useState(seedKey);
  if (seedKey !== seededFor) {
    setSeededFor(seedKey);
    setForm(seed());
    setTouched({});
    setErrors({});
    setTemplateEdited(!!editing);
    setPreset("fiscal_quarters");
  }
  const firstRef = useDialogAutoFocus(open);
  const labelKey = useLabelKey({
    resetToken: seedKey,
    locked: !!editing,
    derive: periodSetKeyFromName,
  });
  const validateOptions = {
    editing: !!editing,
    wasFiscalYear: editing?.isFiscalYear ?? false,
  };

  const revalidate = (next: PeriodSetFormValues) => {
    const r = validatePeriodSetForm(next, validateOptions);
    setErrors(r.success ? {} : r.errors);
  };

  const apply = (next: PeriodSetFormValues, field: string) => {
    setForm(next);
    if (touched[field]) revalidate(next);
  };

  const update = (field: ScalarField, value: string) => {
    let next = { ...form, [field]: value } as PeriodSetFormValues;
    if (field === "name") {
      const key = labelKey.keyForLabel(value);
      if (key !== undefined) next.key = key;
    }
    if (field === "key") labelKey.keyEdited(value);
    if (field === "nameTemplate") setTemplateEdited(true);
    if (
      !templateEdited &&
      (field === "kind" ||
        field === "monthsPerPeriod" ||
        field === "weeksPattern" ||
        field === "periodWeeks")
    ) {
      next = { ...next, nameTemplate: defaultNameTemplate(next) };
    }
    apply(next, field);
  };

  const choosePreset = (value: PeriodSetPreset) => {
    setPreset(value);
    const next = applyPreset(form, value, previewDate);
    const key = labelKey.keyForLabel(next.name);
    if (key !== undefined) next.key = key;
    setTemplateEdited(false);
    setForm(next);
    revalidate(next);
    setTouched({});
  };

  const setFiscalYear = (checked: boolean) =>
    apply({ ...form, isFiscalYear: checked }, "isFiscalYear");

  const updatePeriod = (
    index: number,
    field: "name" | "start" | "end",
    value: string
  ) =>
    apply(
      {
        ...form,
        periods: form.periods.map((p, i) =>
          i === index ? { ...p, [field]: value } : p
        ),
      },
      `periods.${index}.${field}`
    );

  const blur = (field: string) =>
    blurUnlessDialogControl(() => {
      setTouched((t) => ({ ...t, [field]: true }));
      revalidate(form);
    });

  const handleSubmit = () => {
    const r = validatePeriodSetForm(form, validateOptions);
    if (!r.success) {
      setTouched((t) => ({
        ...t,
        ...Object.fromEntries(Object.keys(r.errors).map((k) => [k, true])),
      }));
      setErrors(r.errors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    setErrors({});
    onSubmit(r.body);
  };

  const invalid = (f: string) => !!touched[f] && !!errors[f];
  const fieldProps = (f: ScalarField, helper?: string) => ({
    value: form[f],
    onBlur: blur(f),
    error: invalid(f),
    helperText: invalid(f) ? errors[f] : helper,
    slotProps: { htmlInput: { "aria-invalid": invalid(f) } },
  });

  const dateProps = (f: string, helper?: string) => ({
    onBlur: blur(f),
    error: invalid(f),
    helperText: invalid(f) ? errors[f] : helper,
    minDate: PERIOD_DATE_MIN,
    maxDate: PERIOD_DATE_MAX,
    referenceDate: previewDate,
    fullWidth: true,
  });

  const definitionJson = JSON.stringify(definitionFromForm(form));
  const preview = useMemo(() => {
    const parsed = PeriodSetDefinitionSchema.safeParse(
      JSON.parse(definitionJson)
    );
    return parsed.success
      ? previewPeriods(parsed.data, fiscalYear, previewDate)
      : null;
  }, [definitionJson, fiscalYear, previewDate]);

  const repeating = form.kind === "months" || form.kind === "weeks";
  const parsedDefinition = PeriodSetDefinitionSchema.safeParse(
    JSON.parse(definitionJson)
  );
  const canBeFiscalYear =
    parsedDefinition.success && isYearSet(parsedDefinition.data);
  const fiscalYearInvalid = !!errors.isFiscalYear;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editing ? `Edit ${editing.name}` : "Add period set"}
      maxWidth="md"
      fullWidth
      pending={isPending}
      submitDisabled={isPending}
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
            gate={pendingGate(isPending, "Saving…")}
          >
            {isPending ? "Saving…" : "Save"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2}>
        <TextField
          inputRef={firstRef}
          label="Name"
          required
          fullWidth
          onChange={(e) => update("name", e.target.value)}
          {...fieldProps("name")}
        />
        {editing ? (
          <Typography variant="body2" color="text.secondary">
            {`Key: ${editing.key}. A key can't change, since queries use it.`}
          </Typography>
        ) : (
          <TextField
            label="Key"
            required
            fullWidth
            onChange={(e) => update("key", e.target.value)}
            {...fieldProps(
              "key",
              labelKey.following
                ? `${KEY_FOLLOWS_LABEL_HELPER} Queries and the assistant name this set by it, and it can't change later.`
                : "How queries and the assistant name this set. It can't change later."
            )}
          />
        )}
        {editing ? null : (
          <Select
            label="Start from"
            fullWidth
            value={preset}
            options={PERIOD_SET_PRESETS}
            onChange={(e) =>
              choosePreset(String(e.target.value) as PeriodSetPreset)
            }
            helperText="Fills in the fields below; you can change any of them."
          />
        )}
        <Select
          label="Kind"
          required
          fullWidth
          options={KIND_OPTIONS}
          onChange={(e) => update("kind", String(e.target.value))}
          {...fieldProps("kind")}
        />

        {repeating ? (
          <Select
            label="Starts"
            fullWidth
            options={[
              { value: "fiscal_year", label: "With the fiscal year" },
              {
                value: "fixed",
                label:
                  form.kind === "months"
                    ? "On a date of its own"
                    : "On a year end of its own",
              },
            ]}
            onChange={(e) => update("follow", String(e.target.value))}
            {...fieldProps(
              "follow",
              form.follow === "fiscal_year"
                ? "Moves when the fiscal year moves."
                : undefined
            )}
          />
        ) : null}

        {form.kind === "months" ? (
          <>
            {form.follow === "fixed" ? (
              <Stack direction="row" spacing={2}>
                <Select
                  label="Start month"
                  fullWidth
                  options={MONTH_OPTIONS}
                  onChange={(e) => update("startMonth", String(e.target.value))}
                  {...fieldProps("startMonth")}
                />
                <TextField
                  label="Start day"
                  type="number"
                  fullWidth
                  onChange={(e) => update("startDay", e.target.value)}
                  {...fieldProps("startDay", "1 to 28")}
                />
              </Stack>
            ) : null}
            <Select
              label="Period length"
              fullWidth
              options={[
                { value: "1", label: "1 month" },
                { value: "2", label: "2 months" },
                { value: "3", label: "3 months (quarters)" },
                { value: "4", label: "4 months" },
                { value: "6", label: "6 months (halves)" },
                { value: "12", label: "12 months (a whole year)" },
              ]}
              onChange={(e) =>
                update("monthsPerPeriod", String(e.target.value))
              }
              {...fieldProps("monthsPerPeriod")}
            />
          </>
        ) : null}

        {form.kind === "weeks" ? (
          <>
            {form.follow === "fixed" ? (
              <Stack direction="row" spacing={2}>
                <Select
                  label="Year ends on"
                  fullWidth
                  options={WEEKDAY_OPTIONS}
                  onChange={(e) =>
                    update("yearEndWeekday", String(e.target.value))
                  }
                  {...fieldProps("yearEndWeekday")}
                />
                <Select
                  label="Rule"
                  fullWidth
                  options={[
                    { value: "last", label: "The last one in" },
                    { value: "nearest", label: "The one nearest the end of" },
                  ]}
                  onChange={(e) =>
                    update("yearEndRule", String(e.target.value))
                  }
                  {...fieldProps("yearEndRule")}
                />
                <Select
                  label="Month"
                  fullWidth
                  options={MONTH_OPTIONS}
                  onChange={(e) =>
                    update("yearEndMonth", String(e.target.value))
                  }
                  {...fieldProps("yearEndMonth")}
                />
              </Stack>
            ) : null}
            <Select
              label="Weeks per period"
              fullWidth
              options={WEEKS_PATTERN_OPTIONS}
              onChange={(e) => update("weeksPattern", String(e.target.value))}
              {...fieldProps(
                "weeksPattern",
                "The pattern repeats to fill 52 weeks; a 53rd week joins the year's last period."
              )}
            />
            {form.weeksPattern === "custom" ? (
              <TextField
                label="Custom weeks per period"
                required
                fullWidth
                onChange={(e) => update("periodWeeks", e.target.value)}
                {...fieldProps("periodWeeks", "For example 4,4,5,4,4,5.")}
              />
            ) : null}
          </>
        ) : null}

        {repeating && form.follow === "fixed" ? (
          <Select
            label="Name each fiscal year by"
            fullWidth
            options={[
              { value: "end", label: "The year it ends in" },
              { value: "start", label: "The year it starts in" },
            ]}
            onChange={(e) => update("fiscalYearLabel", String(e.target.value))}
            {...fieldProps("fiscalYearLabel")}
          />
        ) : null}

        {repeating || form.isFiscalYear ? (
          <Checkbox
            label="This is our fiscal year"
            checked={form.isFiscalYear}
            disabled={!form.isFiscalYear && !canBeFiscalYear}
            onChange={(checked) => setFiscalYear(checked)}
            error={fiscalYearInvalid}
            helperText={
              fiscalYearInvalid
                ? errors.isFiscalYear
                : !form.isFiscalYear && !canBeFiscalYear
                  ? NOT_A_YEAR_REASON
                  : "Sets that follow the fiscal year move with it."
            }
            slotProps={{ input: { "aria-invalid": fiscalYearInvalid } }}
          />
        ) : null}

        {form.kind === "cycle" ? (
          <>
            <Stack direction="row" spacing={2}>
              <DateField
                label="First period starts"
                required
                value={form.startDate}
                onChange={(v) => update("startDate", v)}
                {...dateProps("startDate")}
              />
              <TextField
                label="Length in days"
                type="number"
                required
                fullWidth
                onChange={(e) => update("lengthDays", e.target.value)}
                {...fieldProps("lengthDays", "14 for two-week sprints")}
              />
            </Stack>
            <DateField
              label="Ends (optional)"
              value={form.endDate}
              onChange={(v) => update("endDate", v)}
              {...dateProps(
                "endDate",
                "The last period is the one containing this date. Leave empty to repeat."
              )}
              referenceDate={form.startDate || previewDate}
            />
          </>
        ) : null}

        {form.kind !== "listed" ? (
          <TextField
            label="Period names"
            required
            fullWidth
            onChange={(e) => update("nameTemplate", e.target.value)}
            {...fieldProps(
              "nameTemplate",
              "{fy} is the fiscal year, {fy2} its last two digits, {n} the period's number and {mon} its starting month."
            )}
          />
        ) : (
          <Stack spacing={1}>
            {form.periods.map((p, i) => (
              <Stack
                key={i}
                direction="row"
                spacing={1}
                alignItems="flex-start"
              >
                <TextField
                  label={`Period ${i + 1} name`}
                  required
                  fullWidth
                  value={p.name}
                  onChange={(e) => updatePeriod(i, "name", e.target.value)}
                  onBlur={blur(`periods.${i}.name`)}
                  error={invalid(`periods.${i}.name`)}
                  helperText={
                    invalid(`periods.${i}.name`)
                      ? errors[`periods.${i}.name`]
                      : undefined
                  }
                  slotProps={{
                    htmlInput: { "aria-invalid": invalid(`periods.${i}.name`) },
                  }}
                />
                <DateField
                  label={`Period ${i + 1} start`}
                  required
                  value={p.start}
                  onChange={(v) => updatePeriod(i, "start", v)}
                  {...dateProps(`periods.${i}.start`)}
                />
                <DateField
                  label={`Period ${i + 1} end`}
                  required
                  value={p.end}
                  onChange={(v) => updatePeriod(i, "end", v)}
                  {...dateProps(`periods.${i}.end`)}
                />
                <GatedIconButton
                  size="small"
                  color="error"
                  aria-label={`Remove period ${i + 1}`}
                  gate={
                    form.periods.length === 1
                      ? { kind: "disable", reason: "A list needs a period" }
                      : pendingGate(isPending, "Saving…")
                  }
                  onClick={() =>
                    apply(
                      {
                        ...form,
                        periods: form.periods.filter((_, j) => j !== i),
                      },
                      "periods"
                    )
                  }
                  icon={IconName.Delete}
                />
              </Stack>
            ))}
            {errors.periods ? (
              <StatusMessage variant="error" message={errors.periods} />
            ) : null}
            <GatedButton
              type="button"
              variant="outlined"
              gate={pendingGate(isPending, "Saving…")}
              onClick={() =>
                apply(
                  {
                    ...form,
                    periods: [
                      ...form.periods,
                      { name: "", start: "", end: "" },
                    ],
                  },
                  "periods"
                )
              }
            >
              Add period
            </GatedButton>
          </Stack>
        )}

        <Stack spacing={1}>
          <Typography variant="body2" component="h3">
            Preview
          </Typography>
          {preview?.error ? (
            <StatusMessage variant="error" message={preview.error} />
          ) : preview && preview.periods.length > 0 ? (
            <DataTable
              label="Preview of the periods"
              columns={[
                { key: "name", label: "Period" },
                {
                  key: "start",
                  label: "Starts",
                  format: (v) => formatCalendarDate(String(v)),
                },
                {
                  key: "end",
                  label: "Ends",
                  format: (v) => formatCalendarDate(String(v)),
                },
              ]}
              rows={preview.periods.map((p) => ({ id: `${p.start}`, ...p }))}
            />
          ) : (
            <Typography variant="body2" color="text.secondary">
              Fill in the set to see its periods.
            </Typography>
          )}
        </Stack>

        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

export interface PeriodSetEditorDialogProps {
  open: boolean;
  editing?: PeriodSet | null;
  fiscalYear: FiscalYearContext | null;
  previewDate: string;
  onClose: () => void;
}

/** Saves the editor's set (#1350): a create, or an update of the set being
 *  edited. A refusal stays in the dialog; a save closes it. */
export const PeriodSetEditorDialog: React.FC<PeriodSetEditorDialogProps> = ({
  open,
  editing,
  fiscalYear,
  previewDate,
  onClose,
}) => {
  const create = sdk.periodSets.create();
  const update = sdk.periodSets.update();

  const handleClose = () => {
    create.reset();
    update.reset();
    onClose();
  };

  const handleSubmit = (
    body: PeriodSetCreateRequest | PeriodSetUpdateRequest
  ) => {
    const options = {
      invalidate: periodSetSaveKeys(),
      toast: { success: editing ? "Period set saved" : "Period set added" },
    };
    const saved = editing
      ? update.mutateAsync({ id: editing.id, body }, options)
      : create.mutateAsync(body as PeriodSetCreateRequest, options);
    // The refusal shows in the dialog, from the mutation's error.
    saved.then(handleClose, () => undefined);
  };

  return (
    <PeriodSetEditorDialogUI
      open={open}
      editing={editing}
      fiscalYear={fiscalYear}
      previewDate={previewDate}
      isPending={editing ? update.isPending : create.isPending}
      serverError={toServerError(editing ? update.error : create.error)}
      onSubmit={handleSubmit}
      onClose={handleClose}
    />
  );
};
