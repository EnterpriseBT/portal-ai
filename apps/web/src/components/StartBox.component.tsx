import React, { useState } from "react";

import {
  SendMessageBodySchema,
  StartPortalBodySchema,
  type SendMessageBody,
  type StartPortalBody,
} from "@portalai/core/contracts";

import {
  ALLOW,
  Box,
  Composer,
  GatedButton,
  Icon,
  IconName,
  Stack,
  pendingGate,
  type ActionGate,
} from "@portalai/core/ui";

import { FormAlert } from "./FormAlert.component";
import {
  StationPickerUI,
  type PortalOption,
  type StationOption,
  type StationSearch,
} from "./StationPicker.component";
import type { ServerError } from "../utils/api.util";
import {
  focusFirstInvalidField,
  validateWithSchema,
  type FormErrors,
} from "../utils/form-validation.util";
import { PICKED_STATION_GROUP } from "../utils/start-box-stations.util";

export interface StartBoxUIProps {
  stations: StationOption[];
  /** A station to preselect, if the caller has one (there's no org default
   *  station). Used until the user picks one, and only while it's among
   *  `stations`. */
  initialStationId: string | null;
  /** Whether the caller may start a portal (permission, then plan). */
  gate?: ActionGate;
  /** A start is in flight. */
  pending: boolean;
  serverError: ServerError | null;
  /** #1079: a portal with its first question, already validated. */
  onStart: (body: StartPortalBody) => void;
  /** #1079: search every station the caller can see, not only `stations`. */
  stationSearch?: StationSearch;
  /** #1139: the caller's recent portals to continue in, listed first. */
  portals?: PortalOption[];
  /** #1139: the question for a picked portal, already validated. */
  onSend?: (portalId: string, body: SendMessageBody) => void;
}

/**
 * The dashboard's start box (#1123): one line to type a question into, with
 * the station chip and Start inside the same field. With `portals`
 * (#1139) the chip picks a destination: a station launches a new portal
 * with the question, and a recent portal is sent the question instead. The prompt and station
 * are this box's own interaction state, so a failed start keeps what was
 * typed. Enter starts and Shift+Enter adds a line. Start says why it can't
 * run: the caller's gate first, then a start in flight, then a missing
 * station or an empty prompt. A question over the message limit is caught
 * on submit (#1079), shown under the field, and kept: never cut.
 */
export const StartBoxUI: React.FC<StartBoxUIProps> = ({
  stations,
  initialStationId,
  gate,
  pending,
  serverError,
  onStart,
  stationSearch,
  portals = [],
  onSend,
}) => {
  const [prompt, setPrompt] = useState("");
  const [touched, setTouched] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  // The user's pick, if any; until then the preselected station. A
  // preselection counts only while it's among `stations`, so a deleted or
  // unreadable one (or one that hasn't loaded yet) reads as "Pick a
  // station" and is never sent. A pick is kept with its option (#1079): one
  // found by search stays named after the query moves on.
  const [picked, setPicked] = useState<StationOption | null>(null);
  // #1139: a picked portal, while it's still offered; it wins over any
  // station until a station is picked again. Never preselected.
  const [pickedPortalId, setPickedPortalId] = useState<string | null>(null);
  const portal = portals.find((p) => p.id === pickedPortalId) ?? null;
  // #1137 adversarial walk: after the create answers, the dashboard stays on
  // screen until the new portal's page loads, and dedupe only covers a
  // request still in flight. So a start holds Start until the box goes or
  // the start fails; otherwise a late click makes a second portal.
  const [launched, setLaunched] = useState(false);
  const holding = pending || (launched && !serverError);
  const known = picked
    ? stations.some((s) => s.id === picked.id)
      ? stations
      : [...stations, { ...picked, group: PICKED_STATION_GROUP }]
    : stations;
  const candidate = picked?.id ?? initialStationId;
  const stationId = known.some((s) => s.id === candidate) ? candidate : null;

  // Re-validated as the prompt changes, so an error clears once it fits.
  // Shown only after the field is left or the form submitted. A portal is
  // sent a message; a station gets a new portal with its first one.
  const startValidation = validateWithSchema(StartPortalBodySchema, {
    stationId: stationId ?? "",
    initialMessage: prompt,
  });
  const sendValidation = validateWithSchema(SendMessageBodySchema, {
    message: prompt,
  });
  const validation = portal ? sendValidation : startValidation;
  const errors: FormErrors = validation.success ? {} : validation.errors;
  const promptError =
    (touched || submitted) && prompt.trim() !== ""
      ? ((portal ? errors.message : errors.initialMessage) ?? null)
      : null;

  const handlePick = (id: string) => {
    const option =
      known.find((s) => s.id === id) ??
      stationSearch?.results.find((s) => s.id === id) ??
      null;
    if (option) {
      setPicked(option);
      setPickedPortalId(null);
    }
  };
  const handlePickPortal = (portalId: string) => setPickedPortalId(portalId);

  // The create gate is about launching: sending into a portal the caller
  // already has creates nothing, so it isn't gated by it (#1139).
  const startGate: ActionGate =
    !portal && gate && gate.kind !== "allow"
      ? gate
      : holding
        ? pendingGate(true, portal ? "Sending…" : "Launching…")
        : !portal && !stationId
          ? {
              kind: "disable",
              reason:
                portals.length > 0
                  ? "Pick a station or portal to start"
                  : "Pick a station to start",
            }
          : !prompt.trim()
            ? { kind: "disable", reason: "Type a question to start" }
            : ALLOW;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (startGate.kind !== "allow" || (!portal && !stationId)) return;
    setSubmitted(true);
    if (!validation.success) {
      // After the error renders, so its aria-invalid is there to find. The
      // form is read now: React clears currentTarget once this returns.
      const form = event.currentTarget;
      requestAnimationFrame(() => focusFirstInvalidField(form));
      return;
    }
    setLaunched(true);
    if (portal && sendValidation.success) {
      onSend?.(portal.id, sendValidation.data);
    } else if (startValidation.success) {
      onStart(startValidation.data);
    }
  };

  // A multiline field never submits on Enter by itself, so Enter asks the
  // form to, through the same submit path (and gate) as the Start button.
  const handleKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.key !== "Enter" ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    ) {
      return;
    }
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  };

  return (
    <Box component="form" onSubmit={handleSubmit} aria-label="Launch a portal">
      <Stack spacing={1}>
        <Composer
          aria-label="Ask a question"
          placeholder="Ask anything about your data…"
          description="Enter to start, Shift+Enter for a new line"
          value={prompt}
          onChange={setPrompt}
          onKeyDown={handleKeyDown}
          onBlur={() => setTouched(true)}
          error={promptError}
          actions={
            <>
              <StationPickerUI
                stations={known}
                selectedId={stationId}
                onSelect={handlePick}
                search={stationSearch}
                portals={portals}
                selectedPortalId={portal?.id ?? null}
                onSelectPortal={handlePickPortal}
              />
              <GatedButton
                type="submit"
                size="small"
                gate={startGate}
                startIcon={<Icon name={IconName.Send} />}
              >
                Start
              </GatedButton>
            </>
          }
        />
        <FormAlert serverError={serverError} />
      </Stack>
    </Box>
  );
};
