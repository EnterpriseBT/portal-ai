import React, { useId, useRef, useState } from "react";

import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormHelperText from "@mui/material/FormHelperText";
import FormLabel from "@mui/material/FormLabel";
import Radio from "@mui/material/Radio";
import MuiRadioGroup from "@mui/material/RadioGroup";
import type { PinDefinerChangeBody } from "@portalai/core/contracts";
import type { PinDefinerPrincipalType } from "@portalai/core/models";
import {
  AsyncSearchableSelect,
  GatedButton,
  PageSection,
  pendingGate,
  Stack,
  Typography,
} from "@portalai/core/ui";
import type { ActionGate, SelectOption } from "@portalai/core/ui";

/** The access a reader may choose, before it's confirmed. */
type Choice = PinDefinerChangeBody["type"];

export interface PinAccessSettingUIProps {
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
  /** Why each viewer can't be chosen, when it can't (shown under it). */
  viewerUnavailableReason?: string | null;
  /** Searches the groups the caller belongs to. */
  onSearchGroups: (query: string) => Promise<SelectOption[]>;
  /** Opens the before-and-after preview for a change. */
  onReview: (target: PinDefinerChangeBody, targetName: string) => void;
  /** A change is being previewed or saved. */
  pending?: boolean;
}

/** How the pin runs now, in the words its readers see. */
function currentLine(
  props: Pick<
    PinAccessSettingUIProps,
    "mode" | "definerName" | "viewerIsDefiner" | "groupDeleted"
  >
): string {
  if (props.mode === "viewer") {
    return "Each reader sees the data they can read themselves.";
  }
  if (props.mode === "group") {
    return props.groupDeleted
      ? "This pin ran as a group that was deleted, so it shows no data."
      : `Published as ${props.definerName}: readers see the data as this group sees it.`;
  }
  return props.viewerIsDefiner
    ? "Readers see the data as you see it."
    : `Readers see the data as ${props.definerName} sees it.`;
}

/**
 * #1248: whose access a pin's data runs with: the caller's, a group's they
 * belong to, or each reader's own. Choosing only stages a change; Review
 * opens the preview, where it's confirmed. Without `publish` the person and
 * group choices are hidden, and without `write` each viewer is; a caller
 * with neither sees only how the pin runs.
 */
export const PinAccessSettingUI: React.FC<PinAccessSettingUIProps> = ({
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
  pending = false,
}) => {
  const ids = useId();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [group, setGroup] = useState<SelectOption | null>(null);
  // The picker reports only an id; the labels it was offered name it.
  const offered = useRef(new Map<string, SelectOption>());

  const options: Array<{ value: Choice; label: string; help: string }> = [];
  if (canPublish) {
    options.push(
      {
        value: "user",
        label: "My access",
        help: "Readers see the data as you see it.",
      },
      {
        value: "group",
        label: "A group's access",
        help: "Readers see the data as a group you belong to sees it.",
      }
    );
  }
  if (canWrite) {
    options.push({
      value: "viewer",
      label: "Each viewer's own access",
      help: "Each reader sees only the data they can read themselves.",
    });
  }

  const unchanged =
    (choice === "user" && mode === "user" && viewerIsDefiner) ||
    (choice === "group" &&
      mode === "group" &&
      !groupDeleted &&
      group?.value === definerGroupId) ||
    (choice === "viewer" && mode === "viewer");

  const reviewGate: ActionGate = pending
    ? pendingGate(true, "Reviewing…")
    : !choice
      ? { kind: "disable", reason: "Choose whose access to use" }
      : choice === "group" && !group
        ? { kind: "disable", reason: "Choose a group" }
        : unchanged
          ? { kind: "disable", reason: "This pin already runs this way" }
          : { kind: "allow" };

  const review = () => {
    if (reviewGate.kind !== "allow" || !choice) return;
    if (choice === "group" && group) {
      onReview({ type: "group", groupId: String(group.value) }, group.label);
    } else if (choice === "user") {
      onReview({ type: "user" }, "you");
    } else if (choice === "viewer") {
      onReview({ type: "viewer" }, "each viewer");
    }
  };

  return (
    <PageSection title="Data access" data-testid="pin-access-setting">
      <Stack spacing={2}>
        <Typography variant="body2" data-testid="pin-access-current">
          {currentLine({ mode, definerName, viewerIsDefiner, groupDeleted })}
        </Typography>
        {options.length > 0 && (
          <>
            <FormControl component="fieldset">
              <FormLabel component="legend" id={`${ids}-legend`}>
                Whose access does this pin run with?
              </FormLabel>
              <MuiRadioGroup
                aria-labelledby={`${ids}-legend`}
                value={choice ?? ""}
                onChange={(event) => setChoice(event.target.value as Choice)}
              >
                {options.map((option) => {
                  const disabled =
                    option.value === "viewer" &&
                    viewerUnavailableReason != null;
                  const helpId = `${ids}-${option.value}-help`;
                  return (
                    <Stack key={option.value} spacing={0}>
                      <FormControlLabel
                        value={option.value}
                        disabled={disabled}
                        control={
                          <Radio
                            slotProps={{
                              input: { "aria-describedby": helpId },
                            }}
                          />
                        }
                        label={option.label}
                      />
                      <FormHelperText id={helpId}>
                        {disabled ? viewerUnavailableReason : option.help}
                      </FormHelperText>
                    </Stack>
                  );
                })}
              </MuiRadioGroup>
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
            <Stack direction="row">
              <GatedButton
                type="button"
                variant="contained"
                onClick={review}
                gate={reviewGate}
                data-testid="pin-access-review"
              >
                Review change
              </GatedButton>
            </Stack>
          </>
        )}
      </Stack>
    </PageSection>
  );
};
