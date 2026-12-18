import React, { useCallback, useEffect, useId, useRef, useState } from "react";

import Box from "@mui/material/Box";
import ArrowForwardIcon from "@mui/icons-material/ArrowForward";
import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import FormLabel from "@mui/material/FormLabel";
import Radio from "@mui/material/Radio";
import MuiRadioGroup from "@mui/material/RadioGroup";
import type {
  PortalResultGetResponsePayload,
  PinDefinerChangeBody,
  PinDefinerPreviewSide,
} from "@portalai/core/contracts";
import type { PinDefinerPrincipalType } from "@portalai/core/models";
import {
  AsyncSearchableSelect,
  GatedButton,
  Modal,
  pendingGate,
  Stack,
  Typography,
  visuallyHidden,
} from "@portalai/core/ui";
import type { ActionGate, SelectOption } from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import { PinAccessChipUI } from "./PinAccessChip.component";
import { PinDefinerPreviewDiffUI } from "./PinDefinerPreviewDiff.component";
import { sdk, queryKeys } from "../api/sdk";
import { toServerError, type ServerError } from "../utils/api.util";
import { accessIcon, accessName } from "../utils/pin-access.util";

/** The access a caller may choose, before it's confirmed. */
type Choice = PinDefinerChangeBody["type"];

export interface PinAccessDialogUIProps {
  open: boolean;
  onClose: () => void;
  /** Whose access the pin runs with now. */
  mode: PinDefinerPrincipalType;
  /** The person or group it runs as; null in viewer mode. */
  definerName: string | null;
  /** The pin runs as the caller themselves. */
  viewerIsDefiner: boolean;
  /** The id of the group it runs as, so choosing it again changes nothing. */
  definerGroupId?: string | null;
  /** The group it runs as was deleted. */
  groupDeleted?: boolean;
  /** `publish` on the pin: run it as the caller or a group they're in. */
  canPublish: boolean;
  /** `write` on the pin: run it as each viewer. */
  canWrite: boolean;
  /** Why each viewer can't be chosen, when it can't. */
  viewerUnavailableReason?: string | null;
  /** Searches the groups the caller belongs to. */
  onSearchGroups: (query: string) => Promise<SelectOption[]>;
  /** Asks for the before-and-after sample of a change. */
  onReview: (target: PinDefinerChangeBody) => void;
  /** The sample, once asked for: each side null while it loads. */
  preview: {
    before: PinDefinerPreviewSide | null;
    after: PinDefinerPreviewSide | null;
  } | null;
  /** Saves the reviewed change. */
  onConfirm: (target: PinDefinerChangeBody) => void;
  isPending?: boolean;
  serverError?: ServerError | null;
}

const OPTIONS: Array<{
  value: Choice;
  label: string;
  help: string;
  icon: React.ReactElement;
}> = [
  {
    value: "user",
    label: "Mine",
    help: "Readers see the data as you see it.",
    icon: accessIcon("user"),
  },
  {
    value: "group",
    label: "A group",
    help: "Readers see the data as a group you belong to sees it.",
    icon: accessIcon("group"),
  },
  {
    value: "viewer",
    label: "Each viewer",
    help: "Each reader sees only the data they can read themselves.",
    icon: accessIcon("viewer"),
  },
];

/**
 * #1248: whose access a pin's data runs with: the caller's, a group's they
 * belong to, or each reader's own. Opened from the pin's Data access
 * action, only for a caller who may change it. Step one stages a choice;
 * Review shows a sample of the data before and after; Confirm saves it.
 * Without `publish` the Mine and A group choices are hidden, and without
 * `write` Each viewer is.
 */
export const PinAccessDialogUI: React.FC<PinAccessDialogUIProps> = ({
  open,
  onClose,
  mode,
  definerName,
  viewerIsDefiner,
  definerGroupId = null,
  groupDeleted = false,
  canPublish,
  canWrite,
  viewerUnavailableReason = null,
  onSearchGroups,
  onReview,
  preview,
  onConfirm,
  isPending = false,
  serverError,
}) => {
  const ids = useId();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [group, setGroup] = useState<SelectOption | null>(null);
  const [reviewing, setReviewing] = useState(false);
  // The picker reports only an id; the labels it was offered name it.
  const offered = useRef(new Map<string, SelectOption>());
  const firstRadio = useRef<HTMLInputElement>(null);

  // Each opening starts from the choice step (reset during render, when
  // `open` turns true, rather than in an effect).
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setChoice(null);
      setGroup(null);
      setReviewing(false);
    }
  }
  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => firstRadio.current?.focus(), 50);
    return () => clearTimeout(timer);
  }, [open]);

  const options = OPTIONS.filter((o) =>
    o.value === "viewer" ? canWrite : canPublish
  );

  const target: PinDefinerChangeBody | null =
    choice === "group"
      ? group
        ? { type: "group", groupId: String(group.value) }
        : null
      : choice
        ? { type: choice }
        : null;
  const currentName = accessName({
    kind: mode,
    name: definerName,
    isCaller: viewerIsDefiner,
    deleted: groupDeleted,
  });
  const targetName = choice
    ? accessName({
        kind: choice,
        name: choice === "group" ? (group?.label ?? "") : null,
        isCaller: true,
      })
    : "";

  const unchanged =
    (choice === "user" && mode === "user" && viewerIsDefiner) ||
    (choice === "group" &&
      mode === "group" &&
      !groupDeleted &&
      group?.value === definerGroupId) ||
    (choice === "viewer" && mode === "viewer");

  const reviewGate: ActionGate = !choice
    ? { kind: "disable", reason: "Choose whose access to use" }
    : !target
      ? { kind: "disable", reason: "Choose a group" }
      : unchanged
        ? { kind: "disable", reason: "This pin already runs this way" }
        : { kind: "allow" };

  const loading = !preview || preview.before === null || preview.after === null;
  // A person or group that reads nothing would leave every reader with no
  // data. Each viewer is different: the caller reading nothing says nothing
  // about the readers who can.
  const showsNothing =
    choice !== "viewer" && preview?.after?.kind === "unavailable";
  // A preview that failed says so in the alert below, not as a spinner.
  const previewFailed = loading && serverError != null && !isPending;
  const confirmGate: ActionGate = isPending
    ? pendingGate(true, "Saving…")
    : previewFailed
      ? { kind: "disable", reason: "The preview didn't load" }
      : loading
        ? { kind: "disable", reason: "Loading the preview" }
        : showsNothing
          ? {
              kind: "disable",
              reason: "With this access, the pin would show no data",
            }
          : { kind: "allow" };

  const review = () => {
    if (reviewGate.kind !== "allow" || !target) return;
    setReviewing(true);
    onReview(target);
  };
  const confirm = () => {
    if (confirmGate.kind !== "allow" || !target) return;
    onConfirm(target);
  };

  const selected = options.find((o) => o.value === choice);
  const viewerDisabled = viewerUnavailableReason != null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Data access"
      maxWidth={reviewing ? "lg" : "sm"}
      fullWidth
      onSubmit={reviewing ? confirm : review}
      submitDisabled={
        reviewing ? confirmGate.kind !== "allow" : reviewGate.kind !== "allow"
      }
      pending={isPending}
      actions={
        <Stack direction="row" spacing={1}>
          {reviewing ? (
            <GatedButton
              type="button"
              variant="outlined"
              onClick={() => setReviewing(false)}
              gate={pendingGate(isPending, "Wait for this to finish")}
            >
              Back
            </GatedButton>
          ) : (
            <GatedButton
              type="button"
              variant="outlined"
              onClick={onClose}
              gate={pendingGate(isPending, "Wait for this to finish")}
            >
              Cancel
            </GatedButton>
          )}
          {reviewing ? (
            <GatedButton
              type="button"
              variant="contained"
              onClick={confirm}
              gate={confirmGate}
              data-testid="pin-access-confirm"
            >
              {isPending ? "Saving…" : "Confirm"}
            </GatedButton>
          ) : (
            <GatedButton
              type="button"
              variant="contained"
              onClick={review}
              gate={reviewGate}
              data-testid="pin-access-review"
            >
              Review
            </GatedButton>
          )}
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        {reviewing ? (
          <>
            {/* From the current access to the new one. */}
            <Stack
              direction="row"
              flexWrap="wrap"
              columnGap={1}
              rowGap={0.5}
              alignItems="center"
              data-testid="pin-access-change"
            >
              <PinAccessChipUI
                kind={mode}
                prefix="Current:"
                name={currentName}
                warning={groupDeleted && mode === "group"}
              />
              <ArrowForwardIcon titleAccess="changes to" fontSize="small" />
              <PinAccessChipUI kind={choice ?? "user"} name={targetName} />
            </Stack>
            <Typography variant="body2">
              {choice === "viewer"
                ? "Each reader will see only the data they can read. Below is what you would see."
                : `Everyone who can read this pin will see its data as ${choice === "group" ? (group?.label ?? "") : "you"} ${choice === "group" ? "sees" : "see"} it.`}
            </Typography>
            {!previewFailed && (
              <PinDefinerPreviewDiffUI
                now={preview?.before ?? null}
                after={preview?.after ?? null}
                toEachViewer={choice === "viewer"}
                newName={choice === "group" ? (group?.label ?? "") : "you"}
              />
            )}
          </>
        ) : (
          <>
            <FormControl>
              {/* The question, then how the pin runs now beside it. */}
              <Stack
                direction="row"
                flexWrap="wrap"
                columnGap={1.5}
                rowGap={0.5}
                alignItems="center"
              >
                <FormLabel component="p" id={`${ids}-legend`}>
                  Whose access does this pin run with?
                </FormLabel>
                <PinAccessChipUI
                  kind={mode}
                  prefix="Current:"
                  name={currentName}
                  warning={groupDeleted && mode === "group"}
                  id={`${ids}-current`}
                  data-testid="pin-access-current"
                />
              </Stack>
              <MuiRadioGroup
                row
                aria-labelledby={`${ids}-legend`}
                aria-describedby={`${ids}-current`}
                value={choice ?? ""}
                onChange={(event) => setChoice(event.target.value as Choice)}
              >
                {options.map((option, index) => {
                  const disabled = option.value === "viewer" && viewerDisabled;
                  const helpId = `${ids}-${option.value}-help`;
                  return (
                    <FormControlLabel
                      key={option.value}
                      value={option.value}
                      disabled={disabled}
                      control={
                        <Radio
                          inputRef={index === 0 ? firstRadio : undefined}
                          slotProps={{
                            input: { "aria-describedby": helpId },
                          }}
                        />
                      }
                      label={
                        <Stack
                          direction="row"
                          spacing={0.75}
                          alignItems="center"
                        >
                          {option.icon}
                          <span>{option.label}</span>
                        </Stack>
                      }
                    />
                  );
                })}
              </MuiRadioGroup>
              {/* Each choice's explanation, for its description. */}
              {options.map((option) => (
                <Box
                  component="span"
                  key={option.value}
                  id={`${ids}-${option.value}-help`}
                  sx={visuallyHidden}
                >
                  {option.value === "viewer" && viewerDisabled
                    ? viewerUnavailableReason
                    : option.help}
                </Box>
              ))}
              {selected && (
                <FormHelperText data-testid="pin-access-help">
                  {selected.help}
                </FormHelperText>
              )}
              {viewerDisabled && canWrite && (
                <FormHelperText>{viewerUnavailableReason}</FormHelperText>
              )}
            </FormControl>
            {choice === "group" && (
              <AsyncSearchableSelect
                label="Group"
                placeholder="Search your groups"
                value={group ? String(group.value) : null}
                onChange={(id) =>
                  setGroup(id ? (offered.current.get(id) ?? null) : null)
                }
                onSearch={async (query) => {
                  const found = await onSearchGroups(query);
                  for (const option of found) {
                    offered.current.set(String(option.value), option);
                  }
                  return found;
                }}
                noOptionsText="No groups you belong to match"
                fullWidth
              />
            )}
          </>
        )}
        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

// ── Container ────────────────────────────────────────────────────────────

export interface PinAccessDialogProps {
  open: boolean;
  onClose: () => void;
  /** The pin, as `GET /:id` returns it. */
  result: PortalResultGetResponsePayload["portalResult"];
}

/**
 * #1248: wires `PinAccessDialogUI` to the pin: the caller's groups, the
 * before-and-after preview, and saving the change. A save that succeeds
 * closes the dialog and refreshes every pin query (the data, labels and
 * capabilities all change with the access).
 */
export const PinAccessDialog: React.FC<PinAccessDialogProps> = ({
  open,
  onClose,
  result,
}) => {
  const { mutateAsync: searchMine } = sdk.groups.mine();
  const previewMutation = sdk.portalResults.previewDefiner(result.id);
  const saveMutation = sdk.portalResults.setDefiner(result.id);
  const [previewOf, setPreviewOf] = useState<string | null>(null);

  const searchGroups = useCallback(
    async (q: string): Promise<SelectOption[]> =>
      (await searchMine({ q })).groups.map((g) => ({
        value: g.id,
        label: g.name,
      })),
    [searchMine]
  );

  const handleClose = () => {
    previewMutation.reset();
    saveMutation.reset();
    setPreviewOf(null);
    onClose();
  };

  const handleReview = (target: PinDefinerChangeBody) => {
    saveMutation.reset();
    previewMutation.reset();
    setPreviewOf(JSON.stringify(target));
    previewMutation.mutate(target);
  };

  const handleConfirm = (target: PinDefinerChangeBody) => {
    saveMutation.mutate(target, {
      invalidate: [queryKeys.portalResults.root],
      toast: { success: "Data access changed" },
      onSuccess: handleClose,
    });
  };

  const preview = previewOf
    ? {
        before: previewMutation.data?.before ?? null,
        after: previewMutation.data?.after ?? null,
      }
    : null;

  return (
    <PinAccessDialogUI
      open={open}
      onClose={handleClose}
      mode={result.mode}
      definerName={result.definer?.displayName ?? null}
      viewerIsDefiner={result.viewerIsDefiner}
      definerGroupId={
        result.mode === "group" ? (result.definer?.id ?? null) : null
      }
      groupDeleted={result.definer?.deleted === true}
      canPublish={result.capabilities.publish}
      canWrite={result.capabilities.write}
      onSearchGroups={searchGroups}
      onReview={handleReview}
      preview={preview}
      onConfirm={handleConfirm}
      isPending={saveMutation.isPending}
      serverError={
        toServerError(saveMutation.error) ??
        toServerError(previewMutation.error)
      }
    />
  );
};
