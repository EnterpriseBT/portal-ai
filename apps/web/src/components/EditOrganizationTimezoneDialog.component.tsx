import React, { useState } from "react";

import { OrganizationUpdateRequestSchema } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  TimeZoneField,
  Typography,
} from "@portalai/core/ui";

import { sdk } from "../api/sdk";
import { queryKeys } from "../api/keys";
import { FormAlert } from "./FormAlert.component";
import { toServerError, type ServerError } from "../utils/api.util";
import {
  focusFirstInvalidField,
  validateWithSchema,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";

const CHOOSE_A_ZONE = "Choose a time zone from the list";

export interface EditOrganizationTimezoneDialogUIProps {
  open: boolean;
  onClose: () => void;
  /** The organization's saved zone, as stored. */
  currentTimeZone: string;
  onSubmit: (timezone: string) => void;
  isPending: boolean;
  serverError?: ServerError | null;
}

/**
 * #1407: change the organization's time zone (Settings → Organization). The
 * org's calendars, periods and "today" follow it.
 */
export const EditOrganizationTimezoneDialogUI: React.FC<
  EditOrganizationTimezoneDialogUIProps
> = ({ open, onClose, currentTimeZone, onSubmit, isPending, serverError }) => {
  const [timezone, setTimezone] = useState<string | null>(currentTimeZone);
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState(false);
  const fieldRef = useDialogAutoFocus(open);

  const validate = (value: string | null) =>
    value === null
      ? ({ success: false, errors: { timezone: CHOOSE_A_ZONE } } as const)
      : validateWithSchema(OrganizationUpdateRequestSchema, {
          timezone: value,
        });

  const handleSubmit = () => {
    setTouched(true);
    const result = validate(timezone);
    if (!result.success || timezone === null) {
      setErrors(result.success ? {} : result.errors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    setErrors({});
    // An unchanged zone isn't sent: Save just closes.
    if (timezone === currentTimeZone) {
      onClose();
      return;
    }
    onSubmit(timezone);
  };

  const handleChange = (value: string | null) => {
    setTimezone(value);
    if (touched) {
      const result = validate(value);
      setErrors(result.success ? {} : result.errors);
    }
  };

  const invalid = touched && !!errors.timezone;

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending}
      open={open}
      onClose={onClose}
      title="Change time zone"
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
        <Typography variant="body2">
          Calendars, periods and &ldquo;today&rdquo; follow the
          organization&rsquo;s time zone. Everyone still sees other times in
          their own.
        </Typography>
        <TimeZoneField
          inputRef={fieldRef}
          label="Time zone"
          value={timezone}
          onChange={handleChange}
          error={invalid}
          helperText={invalid ? errors.timezone : undefined}
          required
          fullWidth
        />
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

export interface EditOrganizationTimezoneDialogProps {
  open: boolean;
  onClose: () => void;
  organizationId: string;
  currentTimeZone: string;
}

/** Wires the dialog to `PATCH /api/organization/:id` with `{ timezone }`. */
export const EditOrganizationTimezoneDialog: React.FC<
  EditOrganizationTimezoneDialogProps
> = ({ open, onClose, organizationId, currentTimeZone }) => {
  const mutation = sdk.organizations.update(organizationId);

  const handleClose = () => {
    mutation.reset();
    onClose();
  };

  const handleSubmit = (timezone: string) =>
    mutation.mutate(
      { timezone },
      {
        toast: { success: `Time zone changed to ${timezone}.` },
        // The org query carries the zone every org-zone surface reads; the
        // change is recorded in Settings → Activity.
        invalidate: [queryKeys.organizations.root, queryKeys.auditLog.root],
        onSuccess: () => onClose(),
      }
    );

  return (
    <EditOrganizationTimezoneDialogUI
      open={open}
      onClose={handleClose}
      currentTimeZone={currentTimeZone}
      onSubmit={handleSubmit}
      isPending={mutation.isPending}
      serverError={toServerError(mutation.error)}
    />
  );
};
