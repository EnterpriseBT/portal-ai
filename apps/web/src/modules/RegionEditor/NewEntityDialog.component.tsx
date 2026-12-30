import React, { useMemo, useState } from "react";

import { z } from "zod";
import { keyField, nameField } from "@portalai/core/contracts";
import {
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  TextInput,
} from "@portalai/core/ui";
import { KEY_PATTERN, labelToKey } from "@portalai/core/utils";

import {
  focusFirstInvalidField,
  validateWithSchema,
  type FormErrors,
} from "../../utils/form-validation.util";
import { useDialogAutoFocus } from "../../utils/use-dialog-autofocus.util";
import { blurUnlessDialogControl } from "../../utils/dialog-blur.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../../utils/use-label-key.util";

export interface NewEntityDialogUIProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (key: string, label: string) => void;
  /**
   * Keys already in use across staged + persisted entities. The dialog rejects
   * duplicates so consumers can trust the emitted key is unique.
   */
  existingKeys: string[];
  initialLabel?: string;
  /**
   * C2 org-wide pre-check. When provided, the dialog awaits this async
   * validator on submit (after the synchronous Zod check passes) and
   * surfaces any collision inline — the key is already owned by another
   * connector in the org — before calling `onSubmit`.
   */
  validateKey?: (
    key: string
  ) => Promise<{ ok: true } | { ok: false; ownedBy?: string }>;
}

function buildSchema(existingKeys: string[]) {
  const taken = new Set(existingKeys);
  return z.object({
    label: nameField("Label"),
    // Trimmed before the limit is measured, as nameField does.
    key: z
      .string()
      .trim()
      .pipe(
        keyField()
          .min(1, "Key is required")
          .regex(
            KEY_PATTERN,
            "Use lowercase letters, digits, and underscores; must start with a letter"
          )
          .refine((k) => !taken.has(k), {
            message: "Key is already used by another entity",
          })
      ),
  });
}

export const NewEntityDialogUI: React.FC<NewEntityDialogUIProps> = ({
  open,
  onClose,
  onSubmit,
  existingKeys,
  initialLabel = "",
  validateKey,
}) => {
  const [label, setLabel] = useState(initialLabel);
  const [key, setKey] = useState(labelToKey(initialLabel));
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  // #789: the key check is a request. While it runs the dialog is pending,
  // and the ref stops a second Enter that lands before the re-render from
  // creating the entity twice.
  const [checking, setChecking] = useState(false);
  const checkingRef = React.useRef(false);

  const labelRef = useDialogAutoFocus<HTMLInputElement>(open);
  const labelKey = useLabelKey({ resetToken: `${open}:${initialLabel}` });

  const schema = useMemo(() => buildSchema(existingKeys), [existingKeys]);

  React.useEffect(() => {
    if (open) {
      setLabel(initialLabel);
      setKey(labelToKey(initialLabel));
      setErrors({});
      setTouched({});
    }
  }, [open, initialLabel]);

  const handleLabelChange = (value: string) => {
    setLabel(value);
    const next = labelKey.keyForLabel(value);
    if (next !== undefined) setKey(next);
  };

  const handleKeyChange = (value: string) => {
    labelKey.keyEdited(value);
    setKey(value);
  };

  const validate = (): boolean => {
    const result = validateWithSchema(schema, { label, key });
    if (result.success) {
      setErrors({});
      return true;
    }
    setErrors(result.errors);
    setTouched({ label: true, key: true });
    setTimeout(() => focusFirstInvalidField(), 0);
    return false;
  };

  const handleSubmit = async () => {
    if (checkingRef.current) return;
    if (!validate()) return;
    const trimmedKey = key.trim();
    const trimmedLabel = label.trim();
    if (validateKey) {
      checkingRef.current = true;
      setChecking(true);
      let result: Awaited<ReturnType<typeof validateKey>>;
      try {
        result = await validateKey(trimmedKey);
      } finally {
        checkingRef.current = false;
        setChecking(false);
      }
      if (!result.ok) {
        const ownedBy = result.ownedBy ?? "another connector";
        setErrors((prev) => ({
          ...prev,
          key: `Key is already used by ${ownedBy} in this org.`,
        }));
        setTouched((t) => ({ ...t, key: true }));
        setTimeout(() => focusFirstInvalidField(), 0);
        return;
      }
    }
    onSubmit(trimmedKey, trimmedLabel);
    onClose();
  };

  const labelInvalid = touched.label && !!errors.label;
  const keyInvalid = touched.key && !!errors.key;

  return (
    <Modal
      submitDisabled={checking}
      pending={checking}
      open={open}
      onClose={onClose}
      title="Create new entity"
      maxWidth="xs"
      fullWidth
      onSubmit={handleSubmit}
      actions={
        <>
          <GatedButton
            type="button"
            variant="outlined"
            onClick={onClose}
            gate={pendingGate(checking, "Wait for this to finish")}
          >
            Cancel
          </GatedButton>
          <GatedButton
            type="button"
            variant="contained"
            onClick={handleSubmit}
            gate={pendingGate(checking)}
          >
            {checking ? "Checking..." : "Create"}
          </GatedButton>
        </>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        <TextInput
          inputRef={labelRef}
          label="Label"
          fullWidth
          required
          value={label}
          onChange={(e) => handleLabelChange(e.target.value)}
          onBlur={blurUnlessDialogControl(() =>
            setTouched((t) => ({ ...t, label: true }))
          )}
          placeholder="e.g. Contact, Deal, Revenue"
          error={labelInvalid}
          helperText={
            labelInvalid ? errors.label : "Human-readable name for this entity."
          }
          slotProps={{ htmlInput: { "aria-invalid": labelInvalid } }}
        />
        <TextInput
          label="Key"
          fullWidth
          required
          value={key}
          onChange={(e) => handleKeyChange(e.target.value)}
          onBlur={blurUnlessDialogControl(() =>
            setTouched((t) => ({ ...t, key: true }))
          )}
          placeholder="e.g. contact, deal, revenue"
          error={keyInvalid}
          helperText={
            keyInvalid
              ? errors.key
              : labelKey.following
                ? `Stable identifier used by code and integrations. ${KEY_FOLLOWS_LABEL_HELPER}`
                : "Stable identifier used by code and integrations."
          }
          slotProps={{
            htmlInput: {
              "aria-invalid": keyInvalid,
              spellCheck: false,
              autoCapitalize: "off",
              autoCorrect: "off",
            },
          }}
        />
      </Stack>
    </Modal>
  );
};
