import React, { useMemo, useState } from "react";

import TextField from "@mui/material/TextField";
import Autocomplete from "@mui/material/Autocomplete";
import Typography from "@mui/material/Typography";
import {
  CuratedViewCreateRequestBodySchema,
  CuratedViewKeySchema,
  CuratedViewUpdateRequestBodySchema,
  type CuratedViewCreateRequestBody,
  type CuratedViewFilterSqlPreviewResponsePayload,
  type CuratedViewUpdateRequestBody,
  type CuratedViewWithProjection,
  type FilterExpression,
  type ResolvedColumn,
} from "@portalai/core/contracts";
import {
  type ActionGate,
  Button,
  GatedButton,
  Modal,
  pendingGate,
  Stack,
} from "@portalai/core/ui";
import { labelToKey, suffixReservedKey } from "@portalai/core/utils";

import { FormAlert } from "./FormAlert.component";
import { AdvancedFilterBuilder } from "./AdvancedFilterBuilder.component";
import {
  FilterSqlEditorUI,
  type FilterSqlEditorUIProps,
} from "./FilterSqlEditor.component";
import {
  createEmptyGroup,
  hasInvalidFilterValues,
} from "../utils/advanced-filter-builder.util";
import { sdk } from "../api/sdk";
import { queryKeys } from "../api/keys";
import { toServerError, type ServerError } from "../utils/api.util";
import {
  validateWithSchema,
  focusFirstInvalidField,
  type FormErrors,
} from "../utils/form-validation.util";
import { useDialogAutoFocus } from "../utils/use-dialog-autofocus.util";
import { blurUnlessDialogControl } from "../utils/dialog-blur.util";
import {
  KEY_FOLLOWS_LABEL_HELPER,
  useLabelKey,
} from "../utils/use-label-key.util";
import { curatedViewUpdateBody } from "../utils/curated-view-update-body.util";
import { useActionGate } from "../utils/use-action-gate.util";
import { ModelAttributionLabel } from "./ModelAttributionLabel.component";
import type { CuratedView } from "@portalai/core/models";
import type { AiModelAttribution } from "@portalai/core/registries";

/** A FilterExpression carries a real predicate only when it has conditions. */
function filterOrNull(f: FilterExpression): FilterExpression | null {
  return f.conditions.length > 0 ? f : null;
}

interface FieldMappingOption {
  id: string;
  label: string;
}

/** #1481: a view's key from its label, with `_view` on a reserved name. */
const viewKeyFromLabel = (label: string) =>
  suffixReservedKey(
    labelToKey(label),
    (key) => !CuratedViewKeySchema.safeParse(key).success,
    "_view"
  );

/** #644: a view filters rows with the builder or with SQL, never both. */
export type FilterMode = "builder" | "sql";

// ── Pure form UI ─────────────────────────────────────────────────────

export interface CuratedViewEditorUIProps {
  mode: "create" | "edit";
  onClose: () => void;
  /** Entity picker (create mode, when no entity is preset). */
  showEntitySelect: boolean;
  entityOptions: FieldMappingOption[];
  selectedEntityId: string;
  onEntityChange: (id: string) => void;
  /** Field-mapping options for the projection picker (the entity's columns). */
  fieldMappingOptions: FieldMappingOption[];
  /** Column definitions driving the row-filter builder. */
  columnDefinitions: ResolvedColumn[];
  // Controlled fields
  label: string;
  onLabelChange: (v: string) => void;
  keyValue: string;
  onKeyChange: (v: string) => void;
  description: string;
  onDescriptionChange: (v: string) => void;
  selectedFieldMappingIds: string[];
  onSelectedFieldMappingIdsChange: (ids: string[]) => void;
  filter: FilterExpression;
  onFilterChange: (f: FilterExpression) => void;
  /** #644: which row filter the view uses. */
  filterMode: FilterMode;
  /** #1398: show the builder's incomplete dates, after a refused save. */
  showFilterErrors?: boolean;
  onFilterModeChange: (mode: FilterMode) => void;
  /** #644: the SQL mode's gate (an upsell when the plan excludes it). */
  sqlModeGate: ActionGate;
  /** #644: the SQL mode's editor. */
  filterSqlEditor: FilterSqlEditorUIProps;
  errors: FormErrors;
  touched: Record<string, boolean>;
  onLabelBlur: () => void;
  onKeyBlur: () => void;
  onSubmit: () => void;
  isPending?: boolean;
  serverError?: ServerError | null;
  /** Disabled when the entity (and thus its columns) isn't resolved yet. */
  columnsReady: boolean;
}

export const CuratedViewEditorUI: React.FC<CuratedViewEditorUIProps> = ({
  mode,
  onClose,
  showEntitySelect,
  entityOptions,
  selectedEntityId,
  onEntityChange,
  fieldMappingOptions,
  columnDefinitions,
  label,
  onLabelChange,
  keyValue,
  onKeyChange,
  description,
  onDescriptionChange,
  selectedFieldMappingIds,
  onSelectedFieldMappingIdsChange,
  filter,
  onFilterChange,
  filterMode,
  showFilterErrors,
  onFilterModeChange,
  sqlModeGate,
  filterSqlEditor,
  errors,
  touched,
  onLabelBlur,
  onKeyBlur,
  onSubmit,
  isPending = false,
  serverError,
  columnsReady,
}) => {
  const labelRef = useDialogAutoFocus(true);
  const labelKey = useLabelKey({
    resetToken: mode,
    locked: mode !== "create",
    derive: viewKeyFromLabel,
  });
  const handleLabelChange = (value: string) => {
    onLabelChange(value);
    const key = labelKey.keyForLabel(value);
    if (key !== undefined) onKeyChange(key);
  };
  const handleKeyChange = (value: string) => {
    labelKey.keyEdited(value);
    onKeyChange(value);
  };
  const selectedOptions = fieldMappingOptions.filter((o) =>
    selectedFieldMappingIds.includes(o.id)
  );

  return (
    <Modal
      pending={isPending}
      submitDisabled={isPending || !columnsReady}
      open
      onClose={onClose}
      title={mode === "create" ? "Create View" : "Edit View"}
      maxWidth="md"
      fullWidth
      onSubmit={onSubmit}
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
            onClick={onSubmit}
            gate={pendingGate(isPending)}
            disabled={!columnsReady}
          >
            {isPending ? "Saving..." : "Save"}
          </GatedButton>
        </Stack>
      }
    >
      <Stack spacing={2} sx={{ pt: 1 }}>
        {showEntitySelect && (
          <Autocomplete
            options={entityOptions}
            getOptionLabel={(o) => o.label}
            // By id: two entities can share a label (#986).
            getOptionKey={(o) => o.id}
            value={entityOptions.find((o) => o.id === selectedEntityId) ?? null}
            onChange={(_e, next) => onEntityChange(next?.id ?? "")}
            renderInput={(params) => (
              <TextField
                {...params}
                label="Entity"
                required
                helperText="The connector entity this view exposes."
              />
            )}
          />
        )}
        <TextField
          inputRef={labelRef}
          label="Label"
          value={label}
          onChange={(e) => handleLabelChange(e.target.value)}
          onBlur={blurUnlessDialogControl(onLabelBlur)}
          error={touched.label && !!errors.label}
          helperText={touched.label && errors.label}
          slotProps={{
            htmlInput: { "aria-invalid": touched.label && !!errors.label },
          }}
          required
          fullWidth
        />
        {mode === "create" && (
          <TextField
            label="Key"
            value={keyValue}
            onChange={(e) => handleKeyChange(e.target.value)}
            onBlur={blurUnlessDialogControl(onKeyBlur)}
            error={touched.key && !!errors.key}
            helperText={
              (touched.key && errors.key) ||
              (labelKey.following
                ? KEY_FOLLOWS_LABEL_HELPER
                : "The queryable name for this view (unique per organization).")
            }
            slotProps={{
              htmlInput: { "aria-invalid": touched.key && !!errors.key },
            }}
            required
            fullWidth
          />
        )}
        <TextField
          label="Description"
          value={description}
          onChange={(e) => onDescriptionChange(e.target.value)}
          fullWidth
          multiline
          rows={2}
        />

        <Autocomplete
          multiple
          options={fieldMappingOptions}
          getOptionLabel={(o) => o.label}
          getOptionKey={(o) => o.id}
          value={selectedOptions}
          onChange={(_e, next) =>
            onSelectedFieldMappingIdsChange(next.map((o) => o.id))
          }
          disabled={!columnsReady}
          renderInput={(params) => (
            <TextField
              {...params}
              label="Columns"
              helperText="Leave empty to include all of the entity's columns."
            />
          )}
        />

        <Stack spacing={1}>
          <Stack direction="row" spacing={1} alignItems="center">
            <Typography variant="subtitle2" sx={{ flexGrow: 1 }}>
              Row filter
            </Typography>
            <Button
              type="button"
              size="small"
              variant={filterMode === "builder" ? "contained" : "outlined"}
              aria-pressed={filterMode === "builder"}
              onClick={() => onFilterModeChange("builder")}
            >
              Builder
            </Button>
            <GatedButton
              type="button"
              size="small"
              gate={sqlModeGate}
              variant={filterMode === "sql" ? "contained" : "outlined"}
              aria-pressed={filterMode === "sql"}
              onClick={() => onFilterModeChange("sql")}
            >
              SQL
            </GatedButton>
          </Stack>
          {filterMode === "builder" ? (
            <AdvancedFilterBuilder
              expression={filter}
              onChange={onFilterChange}
              columnDefinitions={columnDefinitions}
              showErrors={showFilterErrors}
            />
          ) : (
            <FilterSqlEditorUI {...filterSqlEditor} />
          )}
        </Stack>

        <FormAlert serverError={serverError ?? null} />
      </Stack>
    </Modal>
  );
};

// ── Container ────────────────────────────────────────────────────────

export interface CuratedViewEditorDialogProps {
  open: boolean;
  mode: "create" | "edit";
  /** The view being edited (edit mode). */
  view?: CuratedViewWithProjection;
  /** Preselected entity for create mode (e.g. from an entity's page). */
  connectorEntityId?: string;
  onClose: () => void;
  /** After a save. A create passes the new view (#1368: the entity page
   *  opens it); an edit passes nothing. */
  onSaved: (created?: CuratedView) => void;
}

export const CuratedViewEditorDialog: React.FC<
  CuratedViewEditorDialogProps
> = ({ open, mode, view, connectorEntityId, onClose, onSaved }) => {
  if (!open) return null;
  return (
    <EditorContainer
      key={view?.id ?? "create"}
      mode={mode}
      view={view}
      connectorEntityId={connectorEntityId}
      onClose={onClose}
      onSaved={onSaved}
    />
  );
};

const EditorContainer: React.FC<{
  mode: "create" | "edit";
  view?: CuratedViewWithProjection;
  connectorEntityId?: string;
  onClose: () => void;
  onSaved: (created?: CuratedView) => void;
}> = ({ mode, view, connectorEntityId, onClose, onSaved }) => {
  const [label, setLabel] = useState(view?.label ?? "");
  const [keyValue, setKeyValue] = useState(view?.key ?? "");
  const [description, setDescription] = useState(view?.description ?? "");
  const [selectedFieldMappingIds, setSelectedFieldMappingIds] = useState<
    string[]
  >(view?.fieldMappingIds ?? []);
  const [showFilterErrors, setShowFilterErrors] = useState(false);
  const [filter, setFilter] = useState<FilterExpression>(
    (view?.filter as FilterExpression | null) ?? createEmptyGroup()
  );
  // #644: the view's row filter mode and the SQL mode's state. Both modes
  // keep their draft while the author switches; save sends the active one.
  const [filterMode, setFilterMode] = useState<FilterMode>(
    view?.filterSql ? "sql" : "builder"
  );
  const [filterSql, setFilterSql] = useState(view?.filterSql ?? "");
  const [suggestPrompt, setSuggestPrompt] = useState("");
  const [suggestWarning, setSuggestWarning] = useState<string | null>(null);
  // #1180: the model behind the suggested filter, until the filter is
  // edited by hand or replaced by the next suggestion.
  const [suggestModel, setSuggestModel] = useState<AiModelAttribution | null>(
    null
  );
  const [previewResult, setPreviewResult] =
    useState<CuratedViewFilterSqlPreviewResponsePayload | null>(null);
  const [errors, setErrors] = useState<FormErrors>({});
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [selectedEntityId, setSelectedEntityId] = useState(
    connectorEntityId ?? ""
  );

  const entityId = view?.connectorEntityId ?? selectedEntityId;
  // Entity picker options (create mode without a preset entity).
  const showEntitySelect = mode === "create" && !connectorEntityId;
  const entitiesResult = sdk.connectorEntities.list(undefined, {
    enabled: showEntitySelect,
  });
  const entityOptions: FieldMappingOption[] = useMemo(
    () =>
      (
        (entitiesResult.data?.connectorEntities ?? []) as Array<{
          id: string;
          label: string;
        }>
      ).map((e) => ({ id: e.id, label: e.label })),
    [entitiesResult.data]
  );

  // Field mappings (projection picker) + columns (filter builder) for the entity.
  const fieldMappingsResult = sdk.fieldMappings.list(
    {
      connectorEntityId: entityId,
      limit: 100,
      offset: 0,
      sortBy: "created",
      sortOrder: "asc",
    },
    { enabled: !!entityId }
  );
  const columnsResult = sdk.entityRecords.list(
    entityId,
    { limit: 1, offset: 0, sortBy: "created", sortOrder: "asc" },
    { enabled: !!entityId }
  );

  const fieldMappingOptions: FieldMappingOption[] = useMemo(
    () =>
      (fieldMappingsResult.data?.fieldMappings ?? []).map((fm) => ({
        id: fm.id,
        label: fm.normalizedKey,
      })),
    [fieldMappingsResult.data]
  );
  const columnDefinitions: ResolvedColumn[] = columnsResult.data?.columns ?? [];
  const columnsReady = !!entityId && !columnsResult.isLoading;

  // #644: the SQL mode needs a plan with advanced view filters. A stored SQL
  // filter on a plan that lost it still shows, read-only.
  const { gate, entitled } = useActionGate();
  const sqlEntitled = entitled("advancedViewFilters");
  const sqlModeGate = gate({
    allowed: true,
    entitled: sqlEntitled,
    upgradeReason: "SQL filters are available on a higher plan.",
  });
  const sqlReadOnly = filterMode === "sql" && !sqlEntitled;
  const previewMut = sdk.curatedViews.previewFilterSql();
  const suggestMut = sdk.curatedViews.suggestFilterSql();

  const handleFilterSqlChange = (next: string) => {
    setFilterSql(next);
    // A preview of other text would mislead.
    setPreviewResult(null);
    previewMut.reset();
  };

  const runPreview = async (text: string) => {
    previewMut.reset();
    try {
      setPreviewResult(
        await previewMut.mutateAsync({
          connectorEntityId: entityId,
          filterSql: text.trim(),
          ...(view ? { curatedViewId: view.id } : {}),
          ...(selectedFieldMappingIds.length > 0
            ? { fieldMappingIds: selectedFieldMappingIds }
            : {}),
        })
      );
    } catch {
      // The refusal renders from the mutation's error.
    }
  };

  const runSuggest = async () => {
    setSuggestWarning(null);
    // #1180: the label stays until a new suggestion replaces the filter; a
    // failed one leaves the earlier filter, and its model, in place.
    suggestMut.reset();
    try {
      const suggestion = await suggestMut.mutateAsync({
        connectorEntityId: entityId,
        prompt: suggestPrompt.trim(),
        ...(filterSql.trim() ? { currentSql: filterSql.trim() } : {}),
        ...(view ? { curatedViewId: view.id } : {}),
      });
      handleFilterSqlChange(suggestion.filterSql);
      setSuggestWarning(suggestion.warning);
      setSuggestModel(suggestion.model);
      await runPreview(suggestion.filterSql);
    } catch {
      // The failure renders from the mutation's error; hand-editing goes on.
    }
  };

  const createMut = sdk.curatedViews.create();
  const updateMut = view ? sdk.curatedViews.update(view.id) : undefined;
  const isPending = createMut.isPending || (updateMut?.isPending ?? false);
  const serverError = toServerError(
    (createMut.error ?? updateMut?.error) as never
  );

  const handleSubmit = () => {
    setTouched({ label: true, key: true, filterSql: true });
    const sqlMode = filterMode === "sql";
    // #1398: an incomplete filter date is refused, never saved or dropped.
    if (!sqlMode && hasInvalidFilterValues(filter, columnDefinitions)) {
      setShowFilterErrors(true);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    const nextFilter = sqlMode ? null : filterOrNull(filter);

    if (mode === "create") {
      const body: CuratedViewCreateRequestBody = {
        connectorEntityId: entityId,
        key: keyValue.trim(),
        label: label.trim(),
        description: description.trim() || undefined,
        filter: nextFilter,
        ...(sqlMode ? { filterSql } : {}),
        fieldMappingIds: selectedFieldMappingIds,
      };
      const result = validateWithSchema(
        CuratedViewCreateRequestBodySchema,
        body
      );
      if (!result.success) {
        setErrors(result.errors);
        requestAnimationFrame(() => focusFirstInvalidField());
        return;
      }
      createMut.mutate(body, {
        invalidate: [queryKeys.curatedViews.root],
        onSuccess: (data) => onSaved(data.curatedView),
      });
      return;
    }

    // #801: an unchanged label or description isn't resent (see the helper).
    const body: CuratedViewUpdateRequestBody = curatedViewUpdateBody(
      { label: view?.label ?? "", description: view?.description ?? null },
      {
        label,
        description,
        filter: nextFilter,
        filterSql: sqlMode ? filterSql : null,
        fieldMappingIds: selectedFieldMappingIds,
      }
    );
    const result = validateWithSchema(CuratedViewUpdateRequestBodySchema, body);
    if (!result.success) {
      setErrors(result.errors);
      requestAnimationFrame(() => focusFirstInvalidField());
      return;
    }
    updateMut?.mutate(body, {
      invalidate: [queryKeys.curatedViews.root],
      onSuccess: () => onSaved(),
    });
  };

  return (
    <CuratedViewEditorUI
      mode={mode}
      onClose={onClose}
      showEntitySelect={showEntitySelect}
      entityOptions={entityOptions}
      selectedEntityId={selectedEntityId}
      onEntityChange={setSelectedEntityId}
      fieldMappingOptions={fieldMappingOptions}
      columnDefinitions={columnDefinitions}
      label={label}
      onLabelChange={setLabel}
      keyValue={keyValue}
      onKeyChange={setKeyValue}
      description={description}
      onDescriptionChange={setDescription}
      selectedFieldMappingIds={selectedFieldMappingIds}
      onSelectedFieldMappingIdsChange={setSelectedFieldMappingIds}
      filter={filter}
      onFilterChange={setFilter}
      filterMode={filterMode}
      showFilterErrors={showFilterErrors}
      onFilterModeChange={setFilterMode}
      sqlModeGate={sqlModeGate}
      filterSqlEditor={{
        value: filterSql,
        onChange: (next: string) => {
          setSuggestModel(null);
          handleFilterSqlChange(next);
        },
        onBlur: () => setTouched((p) => ({ ...p, filterSql: true })),
        error: errors.filterSql,
        touched: !!touched.filterSql,
        columnKeys: columnDefinitions.map((c) => c.normalizedKey),
        readOnly: sqlReadOnly,
        suggest: {
          prompt: suggestPrompt,
          onPromptChange: setSuggestPrompt,
          onSuggest: () => void runSuggest(),
          pending: suggestMut.isPending,
          serverError: toServerError(suggestMut.error as never),
          warning: suggestWarning,
          attribution: (
            <ModelAttributionLabel model={suggestModel} verb="Suggested by" />
          ),
        },
        preview: {
          onRun: () => void runPreview(filterSql),
          pending: previewMut.isPending,
          serverError: toServerError(previewMut.error as never),
          result: previewResult,
        },
      }}
      errors={errors}
      touched={touched}
      onLabelBlur={() => setTouched((p) => ({ ...p, label: true }))}
      onKeyBlur={() => setTouched((p) => ({ ...p, key: true }))}
      onSubmit={handleSubmit}
      isPending={isPending}
      serverError={serverError}
      columnsReady={columnsReady}
    />
  );
};
