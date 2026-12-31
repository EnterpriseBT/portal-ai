/**
 * Step-2 sub-form for adding or editing a single endpoint. Lives in a
 * modal opened from `EndpointsStep`.
 */

import React, { useState, useEffect, useRef } from "react";

import FormControl from "@mui/material/FormControl";
import FormControlLabel from "@mui/material/FormControlLabel";
import FormLabel from "@mui/material/FormLabel";
import MenuItem from "@mui/material/MenuItem";
import Radio from "@mui/material/Radio";
import RadioGroup from "@mui/material/RadioGroup";
import TextField from "@mui/material/TextField";
import { Box, Button, Modal, Stack, Typography } from "@portalai/core/ui";

import { useDialogAutoFocus } from "../../utils/use-dialog-autofocus.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../../utils/use-label-key.util";
import type { FormErrors } from "../../utils/form-validation.util";
import {
  keyValueRowErrorKey,
  keyValueRowValueErrorKey,
  type KeyValueRow,
} from "../../utils/key-value-rows.util";
import { KeyValueTableUI } from "../../components/KeyValueTable.component";
import {
  EMPTY_PAGINATION_DRAFT,
  previewRequestUrl,
  validateEndpoint,
  withSplitPath,
  type PaginationDraft,
  type ParamField,
} from "./utils/rest-api-validation.util";
import { PaginationFieldsUI } from "./PaginationFields.component";
import { BodyTemplateFieldUI } from "./BodyTemplateField.component";
import { GraphqlRequestFieldsUI } from "./GraphqlRequestFields.component";
import { TransformEditorUI } from "./TransformEditor.component";
import { TransformSuggesterUI } from "./TransformSuggester.component";
import { PreviewPaneUI } from "./PreviewPane.component";

import type { ServerError } from "../../utils/api.util";
import { blurUnlessDialogControl } from "../../utils/dialog-blur.util";
import { ModelAttributionLabel } from "../../components/ModelAttributionLabel.component";
import type { AiModelAttribution } from "@portalai/core/registries";

// ── Draft shape ──────────────────────────────────────────────────────

export interface EndpointDraft {
  key: string;
  label: string;
  path: string;
  method: "GET" | "POST" | "GRAPHQL";
  recordsPath: string;
  /** JSONata transform expression. Mutually exclusive with `recordsPath`
   *  — see ApiEndpointConfigSchema's refinement. */
  transform?: string;
  idField: string;
  bodyTemplate: string;
  /** #1164: a GraphQL endpoint's query, and its variables as JSON text. */
  graphqlQuery: string;
  graphqlVariables: string;
  pagination: PaginationDraft;
  /** #808 — query params sent with every request (`config.queryParams`). */
  queryParams: KeyValueRow[];
  /** #458 — optional total-count probe: param overrides
   *  (`returnCountOnly` = `true`) merged over the endpoint's params. */
  totalCountParams: KeyValueRow[];
  /** #458 — dotted path to the integer count in the probe response. */
  totalCountPath: string;
}

export const EMPTY_DRAFT: EndpointDraft = {
  key: "",
  label: "",
  path: "",
  method: "GET",
  recordsPath: "",
  idField: "",
  bodyTemplate: "",
  graphqlQuery: "",
  graphqlVariables: "",
  pagination: EMPTY_PAGINATION_DRAFT,
  queryParams: [],
  totalCountParams: [],
  totalCountPath: "",
};

// ── Pure UI ──────────────────────────────────────────────────────────

/** Which extractor the endpoint uses — mutually exclusive (decision 10). */
export type ExtractionMode = "recordsPath" | "transform";

export interface ApiEndpointFormUIProps {
  open: boolean;
  draft: EndpointDraft;
  onChange: <K extends keyof EndpointDraft>(
    field: K,
    value: EndpointDraft[K]
  ) => void;
  onBlur: (field: keyof EndpointDraft) => void;
  /** #808: a param row's key field lost focus. */
  onParamKeyBlur: (field: ParamField, index: number) => void;
  /** #808: a param row's value field lost focus. */
  onParamValueBlur: (field: ParamField, index: number) => void;
  /** #808: a paste into Path that carries a query string, already applied
   *  to the field's text; the container splits it into rows. */
  onPathPaste: (nextPath: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  errors: FormErrors;
  touched: Record<string, boolean>;
  isEditing: boolean;
  /** Active extractor (radio choice). The inactive one is not rendered. */
  extractionMode: ExtractionMode;
  /** Switching modes clears the inactive field on the container side. */
  onExtractionModeChange: (next: ExtractionMode) => void;
  /** Passed to `TransformEditorUI`, which ignores it: the live preview is
   *  `PreviewPaneUI`'s, from `previewResponse`. */
  lastProbeResponse?: unknown | null;
  /** Last server-side transform-failed details so the editor can
   *  surface "your last expression errored at the server" inline. */
  lastTransformError?: { kind: "parse" | "runtime"; message: string } | null;

  /** Preview pane state (raw response + loading + error + truncation). */
  previewResponse: unknown | null;
  previewTruncated: boolean;
  previewLoading: boolean;
  previewError: string | null;
  /** Fires the preview SDK call against the current draft. The
   *  container owns the call so it has access to baseUrl + auth +
   *  credentials without prop-drilling them through the form. */
  onPreview: () => void;

  promptHint: string;
  onPromptHintChange: (value: string) => void;
  /** Fires the suggest-transform SDK call. Container-owned for the
   *  same reason as `onPreview`. */
  onSuggest: () => void;
  isSuggesting: boolean;
  /** ServerError from the suggest mutation; renders a FormAlert when set. */
  suggestServerError: ServerError | null;
  /** Validation warning from the route — populated when both of the
   *  model's attempts produced an expression that failed the strict
   *  array-of-objects check. Surfaced via `TransformEditorUI`'s
   *  existing serverError-style Alert. */
  suggestionWarning: { kind: "validation-failed"; message: string } | null;
  /** #1180: the line naming the model behind the current suggestion. */
  suggestionAttribution?: React.ReactNode;
}

export const ApiEndpointFormUI: React.FC<ApiEndpointFormUIProps> = ({
  open,
  draft,
  onChange,
  onBlur,
  onParamKeyBlur,
  onParamValueBlur,
  onPathPaste,
  onSubmit,
  onClose,
  errors,
  touched,
  isEditing,
  extractionMode,
  onExtractionModeChange,
  lastProbeResponse,
  lastTransformError,
  previewResponse,
  previewTruncated,
  previewLoading,
  previewError,
  onPreview,
  promptHint,
  onPromptHintChange,
  onSuggest,
  isSuggesting,
  suggestServerError,
  suggestionWarning,
  suggestionAttribution,
}) => {
  const labelRef = useDialogAutoFocus(open);
  const labelKey = useLabelKey({ resetToken: open, locked: isEditing });

  // #1481: the entity key follows the label until the user edits it.
  const handleFieldChange = <K extends keyof EndpointDraft>(
    name: K,
    value: EndpointDraft[K]
  ) => {
    if (name === "key") labelKey.keyEdited(value as string);
    onChange(name, value);
    if (name === "label") {
      const key = labelKey.keyForLabel(value as string);
      if (key !== undefined) onChange("key", key);
    }
  };

  const field = <K extends keyof EndpointDraft>(
    name: K,
    label: string,
    placeholder?: string,
    hint?: string
  ) => (
    <TextField
      {...(name === "label" ? { inputRef: labelRef } : {})}
      label={label}
      value={draft[name]}
      placeholder={placeholder}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
        handleFieldChange(name, e.target.value as EndpointDraft[K])
      }
      onBlur={blurUnlessDialogControl(() => onBlur(name))}
      fullWidth
      error={touched[name as string] && !!errors[name as string]}
      helperText={(touched[name as string] && errors[name as string]) || hint}
      slotProps={{
        htmlInput: {
          "aria-invalid": touched[name as string] && !!errors[name as string],
        },
      }}
    />
  );

  const rowErrors = (
    name: ParamField,
    errorKey: (field: string, rowId: string) => string
  ) =>
    draft[name].map((row) => {
      const k = errorKey(name, row.id);
      return touched[k] ? errors[k] : undefined;
    });

  return (
    <Modal
      // A local edit to the wizard's draft: no request, never pending.
      submitDisabled={false}
      pending={false}
      open={open}
      onClose={onClose}
      title={isEditing ? "Edit endpoint" : "Add endpoint"}
      // `md` (900 px) — wide enough for the side-by-side Preview panes
      // to show meaningful JSON without horizontal scroll. Modal stays
      // fullWidth so smaller viewports still get the full breakpoint.
      maxWidth="md"
      fullWidth
      onSubmit={onSubmit}
      actions={
        <Stack direction="row" spacing={1}>
          <Button type="button" variant="outlined" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" variant="contained" onClick={onSubmit}>
            {isEditing ? "Save" : "Add"}
          </Button>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        {field("label", "Entity label", "Users")}
        {field(
          "key",
          "Entity key",
          "users",
          labelKey.following ? KEY_FOLLOWS_LABEL_HELPER : undefined
        )}
        <TextField
          label="Path"
          value={draft.path}
          placeholder="/users"
          onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
            onChange("path", e.target.value)
          }
          onPaste={(e: React.ClipboardEvent<HTMLInputElement>) => {
            const pasted = e.clipboardData.getData("text");
            if (!pasted.includes("?")) return;
            e.preventDefault();
            // Splice the paste over the selection, as the browser would.
            const input = e.target as HTMLInputElement;
            const start = input.selectionStart ?? draft.path.length;
            const end = input.selectionEnd ?? draft.path.length;
            onPathPaste(
              draft.path.slice(0, start) + pasted + draft.path.slice(end)
            );
          }}
          onBlur={blurUnlessDialogControl(() => onBlur("path"))}
          fullWidth
          error={touched.path && !!errors.path}
          helperText={
            (touched.path && errors.path) ||
            "Query parameters go in the table below."
          }
          slotProps={{
            htmlInput: { "aria-invalid": touched.path && !!errors.path },
          }}
        />
        <Box>
          <FormLabel component="legend" sx={{ mb: 0.5 }}>
            Query parameters
          </FormLabel>
          <KeyValueTableUI
            rows={draft.queryParams}
            onChange={(rows) => onChange("queryParams", rows)}
            onKeyBlur={(i) => onParamKeyBlur("queryParams", i)}
            onValueBlur={(i) => onParamValueBlur("queryParams", i)}
            keyErrors={rowErrors("queryParams", keyValueRowErrorKey)}
            valueErrors={rowErrors("queryParams", keyValueRowValueErrorKey)}
            emptyHint="No query parameters. Each one you add is sent, URL-encoded, with every request."
            keyPlaceholder="e.g. limit"
            valuePlaceholder="e.g. 100"
          />
          <Typography
            variant="caption"
            color="text.secondary"
            component="p"
            sx={{ mt: 0.5 }}
          >
            Request:{" "}
            <Box
              component="code"
              data-testid="request-preview"
              sx={{ fontFamily: "monospace", wordBreak: "break-all" }}
            >
              {previewRequestUrl(draft.path || "/", draft.queryParams)}
            </Box>
          </Typography>
        </Box>
        <TextField
          select
          label="Method"
          value={draft.method}
          onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
            const method = e.target.value as EndpointDraft["method"];
            onChange("method", method);
            // #1164: GraphQL pages with Relay or not at all, and REST never
            // with Relay; a strategy the new method can't use resets.
            const strategy = draft.pagination.strategy;
            const allowed =
              method === "GRAPHQL"
                ? strategy === "none" || strategy === "relay"
                : strategy !== "relay";
            if (!allowed) {
              onChange("pagination", { ...draft.pagination, strategy: "none" });
            }
          }}
          fullWidth
        >
          <MenuItem value="GET">GET</MenuItem>
          <MenuItem value="POST">POST</MenuItem>
          <MenuItem value="GRAPHQL">GraphQL</MenuItem>
        </TextField>

        {draft.method === "GRAPHQL" ? (
          <GraphqlRequestFieldsUI
            query={draft.graphqlQuery}
            variables={draft.graphqlVariables}
            onQueryChange={(value) => onChange("graphqlQuery", value)}
            onVariablesChange={(value) => onChange("graphqlVariables", value)}
            onQueryBlur={() => onBlur("graphqlQuery")}
            onVariablesBlur={() => onBlur("graphqlVariables")}
            queryError={errors.graphqlQuery}
            variablesError={errors.graphqlVariables}
            queryTouched={touched.graphqlQuery}
            variablesTouched={touched.graphqlVariables}
          />
        ) : null}

        <PaginationFieldsUI
          graphql={draft.method === "GRAPHQL"}
          draft={draft.pagination}
          onChange={(field_, value) =>
            onChange("pagination", {
              ...draft.pagination,
              [field_]: value,
            })
          }
          onBlur={(field_) => onBlur(field_ as keyof EndpointDraft)}
          errors={errors}
          touched={touched}
        />

        <Box
          sx={{
            border: 1,
            borderColor: "divider",
            borderRadius: 1,
            p: 1.5,
          }}
        >
          <FormControl component="fieldset">
            <FormLabel
              component="legend"
              sx={{ fontSize: 13, fontWeight: 500, mb: 0.5 }}
            >
              Records source — choose one
            </FormLabel>
            <RadioGroup
              row
              value={extractionMode}
              onChange={(e) =>
                onExtractionModeChange(e.target.value as ExtractionMode)
              }
              aria-label="Records source extraction mode"
            >
              <FormControlLabel
                value="recordsPath"
                control={<Radio size="small" />}
                label={
                  <Typography variant="body2">
                    Records path{" "}
                    <Typography
                      variant="caption"
                      component="span"
                      color="text.secondary"
                    >
                      — dotted path, e.g. <code>data.items</code>
                    </Typography>
                  </Typography>
                }
              />
              <FormControlLabel
                value="transform"
                control={<Radio size="small" />}
                label={
                  <Typography variant="body2">
                    Advanced{" "}
                    <Typography
                      variant="caption"
                      component="span"
                      color="text.secondary"
                    >
                      — JSONata transform for complex shapes
                    </Typography>
                  </Typography>
                }
              />
            </RadioGroup>
          </FormControl>

          <Box sx={{ mt: 1.5 }}>
            {extractionMode === "recordsPath" ? (
              <TextField
                label="Records path"
                value={draft.recordsPath}
                placeholder={
                  'e.g. "data.items" — leave empty if the response IS the array'
                }
                onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                  onChange("recordsPath", e.target.value)
                }
                onBlur={blurUnlessDialogControl(() => onBlur("recordsPath"))}
                fullWidth
                error={touched.recordsPath && !!errors.recordsPath}
                helperText={touched.recordsPath && errors.recordsPath}
                slotProps={{
                  htmlInput: {
                    "aria-invalid": touched.recordsPath && !!errors.recordsPath,
                  },
                }}
              />
            ) : (
              <TransformEditorUI
                value={draft.transform ?? ""}
                onChange={(value) => onChange("transform", value)}
                lastProbeResponse={lastProbeResponse ?? null}
                serverError={
                  suggestionWarning
                    ? {
                        kind: "runtime",
                        message: suggestionWarning.message,
                      }
                    : (lastTransformError ?? null)
                }
              />
            )}
          </Box>

          <Box sx={{ mt: 1.5 }}>
            <Stack direction="row" alignItems="center" spacing={1}>
              <Button
                type="button"
                size="small"
                variant="outlined"
                onClick={onPreview}
                disabled={previewLoading || !draft.path.trim() || !draft.method}
                aria-label="Preview endpoint response"
              >
                {previewLoading ? "Loading…" : "Preview response"}
              </Button>
              <Typography variant="caption" color="text.secondary">
                Fetches page 1 of the endpoint so you can verify the
                {extractionMode === "recordsPath"
                  ? " records path"
                  : " transform"}{" "}
                resolves to the right records before committing.
              </Typography>
            </Stack>
          </Box>

          <Box sx={{ mt: 1.5 }}>
            <PreviewPaneUI
              response={previewResponse}
              truncated={previewTruncated}
              loading={previewLoading}
              error={previewError}
              extractionMode={extractionMode}
              recordsPath={draft.recordsPath}
              transform={draft.transform ?? ""}
            />
          </Box>

          {extractionMode === "transform" ? (
            <Box sx={{ mt: 1.5 }}>
              <TransformSuggesterUI
                promptHint={promptHint}
                onPromptHintChange={onPromptHintChange}
                onSuggest={onSuggest}
                isSuggesting={isSuggesting}
                disabled={previewResponse == null}
                disabledReason="Run Preview first to capture a sample response."
                serverError={suggestServerError}
                attribution={suggestionAttribution}
              />
            </Box>
          ) : null}
        </Box>

        {field(
          "idField",
          "ID field",
          "A field whose value is different on every row, e.g. id. Leave empty for full replacement on each sync"
        )}

        {/* #1164: a GraphQL endpoint has no record-count probe. */}
        {draft.method !== "GRAPHQL" ? (
          <Box
            sx={{
              border: 1,
              borderColor: "divider",
              borderRadius: 1,
              p: 1.5,
            }}
          >
            <FormLabel
              component="legend"
              sx={{ fontSize: 13, fontWeight: 500, mb: 0.5 }}
            >
              Record total (optional)
            </FormLabel>
            <Typography
              variant="caption"
              color="text.secondary"
              component="p"
              sx={{ mb: 1.5 }}
            >
              Lets the sync progress meter show &ldquo;X of Y records&rdquo;.
              The endpoint is requested once before syncing with these query
              params merged over its own, reading the total from the response
              path — e.g. ArcGIS: a row <code>returnCountOnly</code> ={" "}
              <code>true</code>, path <code>count</code>. Leave empty to show a
              running record count instead.
            </Typography>
            <Stack spacing={2}>
              <Box>
                <FormLabel component="legend" sx={{ mb: 0.5 }}>
                  Count query parameters
                </FormLabel>
                <KeyValueTableUI
                  rows={draft.totalCountParams}
                  ariaLabelPrefix="Count"
                  onChange={(rows) => onChange("totalCountParams", rows)}
                  onKeyBlur={(i) => onParamKeyBlur("totalCountParams", i)}
                  onValueBlur={(i) => onParamValueBlur("totalCountParams", i)}
                  keyErrors={rowErrors("totalCountParams", keyValueRowErrorKey)}
                  valueErrors={rowErrors(
                    "totalCountParams",
                    keyValueRowValueErrorKey
                  )}
                  keyPlaceholder="e.g. returnCountOnly"
                  valuePlaceholder="e.g. true"
                />
              </Box>
              {field("totalCountPath", "Count response path", "e.g. count")}
            </Stack>
          </Box>
        ) : null}

        {draft.method === "POST" ? (
          <BodyTemplateFieldUI
            value={draft.bodyTemplate}
            onChange={(value) => onChange("bodyTemplate", value)}
            onBlur={() => onBlur("bodyTemplate")}
            error={errors.bodyTemplate}
            touched={touched.bodyTemplate}
          />
        ) : null}
      </Stack>
    </Modal>
  );
};

// ── Container ────────────────────────────────────────────────────────

export interface ApiEndpointFormProps {
  open: boolean;
  initial?: EndpointDraft;
  onSubmit: (draft: EndpointDraft) => void;
  onClose: () => void;
  /**
   * Async callback that fetches the upstream page-1 response for the
   * current draft. Provided by the workflow container so it can
   * supply baseUrl + auth + credentials without prop-drilling them
   * through the form. Resolves with the preview payload; rejects
   * with the user-facing error message on failure.
   */
  onPreview?: (draft: EndpointDraft) => Promise<{
    body: unknown;
    truncated: boolean;
  }>;
  /**
   * Async callback that asks the API for a JSONata transform
   * suggestion against the current preview response. Provided by the
   * workflow so the form stays SDK-agnostic. Receives the trimmed
   * `promptHint` (`undefined` when blank) and the captured
   * `sampleResponse`. Resolves with the suggested expression + an
   * optional validation warning; rejects with a `ServerError`-shaped
   * exception (`{ message, code }`) so the form can surface it via
   * FormAlert.
   */
  onSuggest?: (input: {
    promptHint: string | undefined;
    sampleResponse: unknown;
  }) => Promise<{
    expression: string;
    warning: { kind: "validation-failed"; message: string } | null;
    /** #1180: the model that wrote the suggestion. */
    model?: AiModelAttribution | null;
  }>;
}

export const ApiEndpointForm: React.FC<ApiEndpointFormProps> = ({
  open,
  initial,
  onSubmit,
  onClose,
  onPreview,
  onSuggest,
}) => {
  const isEditing = !!initial;
  // #808: a draft opened with `?…` in its path shows those params as rows.
  const [draft, setDraft] = useState<EndpointDraft>(() =>
    withSplitPath(initial ?? EMPTY_DRAFT)
  );
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});

  // Preview pane state — owned per modal session so closing + reopening
  // the form starts fresh.
  const [previewResponse, setPreviewResponse] = useState<unknown | null>(null);
  const [previewTruncated, setPreviewTruncated] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // AI-suggest state — also owned per modal session so reopening the
  // form clears the hint + any prior warning/error.
  const [promptHint, setPromptHint] = useState("");
  const [isSuggesting, setIsSuggesting] = useState(false);
  const [suggestServerError, setSuggestServerError] =
    useState<ServerError | null>(null);
  const [suggestionWarning, setSuggestionWarning] = useState<{
    kind: "validation-failed";
    message: string;
  } | null>(null);
  // #1180: the model behind the expression on screen; a hand edit or the
  // next suggestion replaces it.
  const [suggestionModel, setSuggestionModel] =
    useState<AiModelAttribution | null>(null);

  // Mutual exclusion is enforced via the radio choice (decision 10).
  // Initial mode is derived from the draft: if `transform` carries a
  // value, the form opens in "transform" mode; otherwise "recordsPath".
  // Switching modes clears the field that just lost focus so the
  // mutually-exclusive invariant stays true at all times.
  const deriveMode = (d: EndpointDraft): ExtractionMode =>
    !!d.transform && d.transform.trim().length > 0
      ? "transform"
      : "recordsPath";

  const [extractionMode, setExtractionMode] = useState<ExtractionMode>(
    deriveMode(initial ?? EMPTY_DRAFT)
  );

  // Reset draft each time the modal opens.
  useEffect(() => {
    if (open) {
      const next = withSplitPath(initial ?? EMPTY_DRAFT);
      setDraft(next);
      setExtractionMode(deriveMode(next));
      setErrors({});
      setTouched({});
      setPreviewResponse(null);
      setPreviewTruncated(false);
      setPreviewError(null);
      setPreviewLoading(false);
      setPromptHint("");
      setIsSuggesting(false);
      setSuggestServerError(null);
      setSuggestionWarning(null);
      setSuggestionModel(null);
    }
  }, [open, initial]);

  const handlePreview = async () => {
    if (!onPreview) {
      setPreviewError("Preview is unavailable in this context.");
      return;
    }
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const result = await onPreview(draft);
      setPreviewResponse(result.body);
      setPreviewTruncated(result.truncated);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSuggest = async () => {
    if (!onSuggest) {
      setSuggestServerError({
        message: "Suggest is unavailable in this context.",
        code: "REST_API_OPERATION_FAILED",
      });
      return;
    }
    // Defensive: the UI keeps the button disabled when there's no
    // captured preview response, but the callback path checks anyway.
    if (previewResponse == null) return;

    const trimmed = promptHint.trim();
    setIsSuggesting(true);
    setSuggestServerError(null);
    try {
      const result = await onSuggest({
        promptHint: trimmed.length > 0 ? trimmed : undefined,
        sampleResponse: previewResponse,
      });
      setDraft((d) => ({ ...d, transform: result.expression }));
      setSuggestionWarning(result.warning);
      setSuggestionModel(result.model ?? null);
    } catch (err) {
      // The workflow rejects with a ServerError-shaped exception.
      // Anything else degrades to a generic error code.
      const message = err instanceof Error ? err.message : "Suggest failed";
      const code =
        err && typeof err === "object" && "code" in err
          ? String(
              (err as { code?: unknown }).code ?? "REST_API_OPERATION_FAILED"
            )
          : "REST_API_OPERATION_FAILED";
      setSuggestServerError({ message, code });
    } finally {
      setIsSuggesting(false);
    }
  };

  const onExtractionModeChange = (next: ExtractionMode) => {
    setExtractionMode(next);
    setDraft((d) =>
      next === "recordsPath"
        ? { ...d, transform: undefined }
        : { ...d, recordsPath: "" }
    );
    // #1180: leaving transform mode drops the expression, and with it what
    // was said about it: the model that wrote it and any warning.
    if (next === "recordsPath") {
      setSuggestionWarning(null);
      setSuggestionModel(null);
    }
  };

  // #1481: a label change also sets the key in the same event, so the
  // second change validates against the first's draft, not the render's.
  const latestDraft = useRef(draft);
  useEffect(() => {
    latestDraft.current = draft;
  }, [draft]);

  const onChange = <K extends keyof EndpointDraft>(
    field: K,
    value: EndpointDraft[K]
  ) => {
    setDraft((d) => {
      const next = { ...d, [field]: value } as EndpointDraft;
      // Clear `bodyTemplate` when the method flips away from POST.
      // GET requests have no body; carrying a stale template would
      // fail backend validation on save.
      if (field === "method" && value !== "POST") {
        next.bodyTemplate = "";
      }
      return next;
    });
    // Any manual edit to the transform field invalidates the warning
    // we surfaced from the last Suggest call — the warning is about
    // the expression, not the current draft value once the user
    // changes it.
    if (field === "transform") {
      setSuggestionWarning(null);
      setSuggestionModel(null);
    }
    const rowsTouched =
      (field === "queryParams" || field === "totalCountParams") &&
      Object.keys(touched).some((k) => k.startsWith(`${field}.`));
    const draftForValidation =
      field === "method" && value !== "POST"
        ? { ...latestDraft.current, [field]: value, bodyTemplate: "" }
        : { ...latestDraft.current, [field]: value };
    latestDraft.current = draftForValidation;
    const pairTouched =
      (field === "label" || field === "key") && (touched.label || touched.key);
    if (touched[field as string] || rowsTouched || pairTouched) {
      setErrors(validateEndpoint(draftForValidation));
    }
  };

  const onBlur = (field: keyof EndpointDraft) => {
    setTouched((t) => ({ ...t, [field]: true }));
    // #808: a query string typed into Path moves into the table on blur.
    if (field === "path" && draft.path.includes("?")) {
      const next = withSplitPath(draft);
      setDraft(next);
      setErrors(validateEndpoint(next));
      return;
    }
    setErrors(validateEndpoint(draft));
  };

  const onPathPaste = (nextPath: string) => {
    const next = withSplitPath(draft, nextPath);
    setDraft(next);
    if (touched.path) setErrors(validateEndpoint(next));
  };

  const touchRow = (
    field: ParamField,
    index: number,
    errorKey: (field: string, rowId: string) => string
  ) => {
    const row = draft[field][index];
    if (!row) return;
    setTouched((t) => ({ ...t, [errorKey(field, row.id)]: true }));
    setErrors(validateEndpoint(draft));
  };
  const onParamKeyBlur = (field: ParamField, index: number) =>
    touchRow(field, index, keyValueRowErrorKey);
  const onParamValueBlur = (field: ParamField, index: number) =>
    touchRow(field, index, keyValueRowValueErrorKey);

  const onSubmitInternal = () => {
    // #808: a query typed into Path and saved without a blur (Enter, or a
    // click on Save, which skips the dialog-control blur) still splits.
    const submitted = draft.path.includes("?") ? withSplitPath(draft) : draft;
    if (submitted !== draft) setDraft(submitted);
    const validation = validateEndpoint(submitted);
    setErrors(validation);
    setTouched({
      key: true,
      label: true,
      path: true,
      method: true,
      recordsPath: true,
      idField: true,
      bodyTemplate: true,
      totalCountPath: true,
      // #808: every param row's key and value, so their errors show.
      ...Object.fromEntries(
        (["queryParams", "totalCountParams"] as const).flatMap((f) =>
          submitted[f].flatMap((row) => [
            [keyValueRowErrorKey(f, row.id), true],
            [keyValueRowValueErrorKey(f, row.id), true],
          ])
        )
      ),
      // Mark each pagination sub-field touched so its errors surface
      // (the strategy dropdown change doesn't auto-touch each input).
      strategy: true,
      param: true,
      pageSize: true,
      cursorParam: true,
      cursorResponsePath: true,
      // #1164: the GraphQL request, the Relay fields and the limits.
      graphqlQuery: true,
      graphqlVariables: true,
      pageInfoPath: true,
      hasNextPagePath: true,
      endCursorPath: true,
      cursorVariable: true,
      maxPages: true,
      maxRecords: true,
    });
    if (Object.keys(validation).length === 0) {
      onSubmit(submitted);
    }
  };

  return (
    <ApiEndpointFormUI
      open={open}
      draft={draft}
      onChange={onChange}
      onBlur={onBlur}
      onParamKeyBlur={onParamKeyBlur}
      onParamValueBlur={onParamValueBlur}
      onPathPaste={onPathPaste}
      onSubmit={onSubmitInternal}
      onClose={onClose}
      errors={errors}
      touched={touched}
      isEditing={isEditing}
      extractionMode={extractionMode}
      onExtractionModeChange={onExtractionModeChange}
      previewResponse={previewResponse}
      previewTruncated={previewTruncated}
      previewLoading={previewLoading}
      previewError={previewError}
      onPreview={() => void handlePreview()}
      promptHint={promptHint}
      onPromptHintChange={setPromptHint}
      onSuggest={() => void handleSuggest()}
      isSuggesting={isSuggesting}
      suggestServerError={suggestServerError}
      suggestionWarning={suggestionWarning}
      suggestionAttribution={
        <ModelAttributionLabel model={suggestionModel} verb="Suggested by" />
      }
    />
  );
};
