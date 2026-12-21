/**
 * AdvancedFilterBuilder — recursive filter group/condition builder.
 *
 * Renders a tree of FilterGroups with AND/OR combinators.
 * Each leaf condition has a column select, operator select, and
 * type-aware value input.
 */

import React, { useState } from "react";

import Box from "@mui/material/Box";
import IconButton from "@mui/material/IconButton";
import Select from "@mui/material/Select";
import MenuItem from "@mui/material/MenuItem";
import TextField from "@mui/material/TextField";
import ToggleButton from "@mui/material/ToggleButton";
import ToggleButtonGroup from "@mui/material/ToggleButtonGroup";
import AddIcon from "@mui/icons-material/Add";
import PlaylistAddIcon from "@mui/icons-material/PlaylistAdd";
import DeleteOutlineIcon from "@mui/icons-material/DeleteOutline";
import FormControl from "@mui/material/FormControl";
import Switch from "@mui/material/Switch";
import FormControlLabel from "@mui/material/FormControlLabel";
import {
  Button,
  DateField,
  DateTimeField,
  type DateFieldProps,
  INVALID_DATE,
  Typography,
} from "@portalai/core/ui";

import {
  OPERATORS_BY_COLUMN_TYPE,
  MAX_FILTER_DEPTH,
  MAX_CONDITIONS,
  countConditions,
  measureDepth,
} from "@portalai/core/contracts";
import type {
  FilterExpression,
  FilterGroup,
  FilterCondition,
  FilterOperator,
  FilterCombinator,
  ResolvedColumn,
} from "@portalai/core/contracts";
import type { ColumnDataType } from "@portalai/core/models";
import type { DisplayZone } from "@portalai/core/utils";

import {
  getOperatorLabel,
  createDefaultCondition,
  createEmptyGroup,
  emptyValueFor,
  isIncompleteDate,
  valueShape,
} from "../utils/advanced-filter-builder.util";
import { useViewerTimeZone } from "../utils/time-zone.util";

// ── Props ───────────────────────────────────────────────────────────

export interface AdvancedFilterBuilderProps {
  expression: FilterExpression;
  onChange: (expression: FilterExpression) => void;
  columnDefinitions: ResolvedColumn[];
  /** Show every incomplete date's error, as after a refused save (#1398). */
  showErrors?: boolean;
}

export interface AdvancedFilterBuilderUIProps extends AdvancedFilterBuilderProps {
  /** The zone a date-and-time value is entered in (#1407). */
  zone: DisplayZone;
}

// ── Main component ──────────────────────────────────────────────────

export const AdvancedFilterBuilderUI: React.FC<
  AdvancedFilterBuilderUIProps
> = ({ expression, onChange, columnDefinitions, showErrors, zone }) => {
  const totalConditions = countConditions(expression);
  const depth = measureDepth(expression);
  const canAddCondition = totalConditions < MAX_CONDITIONS;
  const canAddGroup =
    depth < MAX_FILTER_DEPTH && totalConditions < MAX_CONDITIONS;

  if (columnDefinitions.length === 0) {
    return (
      <Box sx={{ p: 2 }}>
        <Typography variant="body2" color="text.secondary">
          No columns available for filtering.
        </Typography>
      </Box>
    );
  }

  return (
    <Box sx={{ p: 2, minWidth: 500 }}>
      <FilterGroupEditor
        group={expression}
        onChange={onChange}
        columnDefinitions={columnDefinitions}
        zone={zone}
        depth={1}
        canAddCondition={canAddCondition}
        canAddGroup={canAddGroup}
        showErrors={showErrors}
        isRoot
      />
    </Box>
  );
};

/** The filter builder, entering times in the viewer's zone (#1407). */
export const AdvancedFilterBuilder: React.FC<AdvancedFilterBuilderProps> = (
  props
) => <AdvancedFilterBuilderUI {...props} zone={useViewerTimeZone()} />;

// ── FilterGroupEditor ───────────────────────────────────────────────

interface FilterGroupEditorProps {
  group: FilterGroup;
  onChange: (group: FilterGroup) => void;
  onRemove?: () => void;
  columnDefinitions: ResolvedColumn[];
  zone: DisplayZone;
  depth: number;
  canAddCondition: boolean;
  canAddGroup: boolean;
  isRoot?: boolean;
  showErrors?: boolean;
}

const FilterGroupEditor: React.FC<FilterGroupEditorProps> = ({
  group,
  onChange,
  onRemove,
  columnDefinitions,
  zone,
  depth,
  canAddCondition,
  canAddGroup,
  isRoot = false,
  showErrors,
}) => {
  const handleCombinatorChange = (_: unknown, value: string | null) => {
    if (value === "and" || value === "or") {
      onChange({ ...group, combinator: value as FilterCombinator });
    }
  };

  const handleConditionChange = (
    index: number,
    item: FilterCondition | FilterGroup
  ) => {
    const next = [...group.conditions];
    next[index] = item;
    onChange({ ...group, conditions: next });
  };

  const handleRemoveCondition = (index: number) => {
    const next = group.conditions.filter((_, i) => i !== index);
    onChange({ ...group, conditions: next });
  };

  const handleAddCondition = () => {
    const defaultField = columnDefinitions[0]?.normalizedKey ?? "";
    onChange({
      ...group,
      conditions: [...group.conditions, createDefaultCondition(defaultField)],
    });
  };

  const handleAddGroup = () => {
    const defaultField = columnDefinitions[0]?.normalizedKey ?? "";
    const newGroup = createEmptyGroup();
    newGroup.conditions = [createDefaultCondition(defaultField)];
    onChange({
      ...group,
      conditions: [...group.conditions, newGroup],
    });
  };

  return (
    <Box
      sx={{
        border: isRoot ? undefined : "1px solid",
        borderColor: "divider",
        borderRadius: 1,
        p: isRoot ? 0 : 1.5,
        position: "relative",
      }}
    >
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1 }}>
        <ToggleButtonGroup
          value={group.combinator}
          exclusive
          onChange={handleCombinatorChange}
          size="small"
          aria-label="Match"
        >
          <ToggleButton
            value="and"
            sx={{ px: 1.5, py: 0.25, textTransform: "none" }}
          >
            AND
          </ToggleButton>
          <ToggleButton
            value="or"
            sx={{ px: 1.5, py: 0.25, textTransform: "none" }}
          >
            OR
          </ToggleButton>
        </ToggleButtonGroup>

        <Box sx={{ flex: 1 }} />

        {!isRoot && onRemove && (
          <IconButton
            size="small"
            onClick={onRemove}
            color="error"
            aria-label="Remove filter group"
          >
            <DeleteOutlineIcon fontSize="small" />
          </IconButton>
        )}
      </Box>

      {/* Conditions */}
      <Box sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
        {group.conditions.map((item, index) => {
          if ("combinator" in item) {
            return (
              <FilterGroupEditor
                key={index}
                group={item}
                onChange={(updated) => handleConditionChange(index, updated)}
                onRemove={() => handleRemoveCondition(index)}
                columnDefinitions={columnDefinitions}
                zone={zone}
                depth={depth + 1}
                canAddCondition={canAddCondition}
                canAddGroup={depth + 1 < MAX_FILTER_DEPTH && canAddCondition}
                showErrors={showErrors}
              />
            );
          }
          return (
            <FilterConditionEditor
              key={index}
              position={index + 1}
              condition={item}
              onChange={(updated) => handleConditionChange(index, updated)}
              onRemove={() => handleRemoveCondition(index)}
              columnDefinitions={columnDefinitions}
              zone={zone}
              showErrors={showErrors}
            />
          );
        })}
      </Box>

      {/* Add buttons */}
      <Box sx={{ display: "flex", gap: 1, mt: 1 }}>
        <Button
          variant="text"
          size="small"
          startIcon={<AddIcon />}
          onClick={handleAddCondition}
          disabled={!canAddCondition}
        >
          Condition
        </Button>
        <Button
          variant="text"
          size="small"
          startIcon={<PlaylistAddIcon />}
          onClick={handleAddGroup}
          disabled={!canAddGroup}
        >
          Group
        </Button>
      </Box>
    </Box>
  );
};

// ── FilterConditionEditor ───────────────────────────────────────────

interface FilterConditionEditorProps {
  /** 1-based, to name the condition for assistive tech (#793). */
  position: number;
  condition: FilterCondition;
  onChange: (condition: FilterCondition) => void;
  onRemove: () => void;
  columnDefinitions: ResolvedColumn[];
  zone: DisplayZone;
  showErrors?: boolean;
}

const FilterConditionEditor: React.FC<FilterConditionEditorProps> = ({
  position,
  condition,
  onChange,
  onRemove,
  columnDefinitions,
  zone,
  showErrors,
}) => {
  const colDef = columnDefinitions.find(
    (c) => c.normalizedKey === condition.field
  );
  const colType: ColumnDataType = colDef?.type ?? "string";
  const operators =
    OPERATORS_BY_COLUMN_TYPE[colType] ?? OPERATORS_BY_COLUMN_TYPE.string;

  // Reset operator and value when field changes
  const handleFieldChange = (field: string) => {
    const newColDef = columnDefinitions.find((c) => c.normalizedKey === field);
    const newType: ColumnDataType = newColDef?.type ?? "string";
    const newOperators = OPERATORS_BY_COLUMN_TYPE[newType];
    const newOp = newOperators.includes(condition.operator as FilterOperator)
      ? condition.operator
      : newOperators[0];
    onChange({ field, operator: newOp, value: "" });
  };

  const handleOperatorChange = (operator: FilterOperator) => {
    // Clear value for empty/not-empty operators, and reset it when the
    // operator takes a different shape of value (#1398 adversarial: a
    // between's two dates were kept under ">" and sent as an array, a 500).
    // The reset value is what the new operator's field already shows.
    const value =
      operator === "is_empty" || operator === "is_not_empty"
        ? null
        : valueShape(operator) === valueShape(condition.operator)
          ? condition.value
          : emptyValueFor(operator);
    onChange({ ...condition, operator, value });
  };

  const needsValue =
    condition.operator !== "is_empty" && condition.operator !== "is_not_empty";
  const isBetween = condition.operator === "between";

  return (
    // #793: each condition is a named group, so "Column", "Operator" and
    // "Value" read in context.
    <Box
      role="group"
      aria-label={`Condition ${position}`}
      sx={{ display: "flex", alignItems: "center", gap: 1 }}
    >
      {/* Column select */}
      <FormControl size="small" sx={{ minWidth: 130 }}>
        <Select
          value={condition.field}
          onChange={(e) => handleFieldChange(e.target.value)}
          displayEmpty
          inputProps={{ "aria-label": "Column" }}
        >
          {columnDefinitions.map((col) => (
            <MenuItem key={col.normalizedKey} value={col.normalizedKey}>
              {col.normalizedKey}
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      {/* Operator select */}
      <FormControl size="small" sx={{ minWidth: 120 }}>
        <Select
          value={condition.operator}
          inputProps={{ "aria-label": "Operator" }}
          onChange={(e) =>
            handleOperatorChange(e.target.value as FilterOperator)
          }
        >
          {operators.map((op) => (
            <MenuItem key={op} value={op}>
              {getOperatorLabel(op)}
            </MenuItem>
          ))}
        </Select>
      </FormControl>

      {/* Value input */}
      {needsValue && (
        <Box sx={{ flex: 1, minWidth: 100 }}>
          <FilterValueInput
            condition={condition}
            colType={colType}
            isBetween={isBetween}
            onChange={onChange}
            zone={zone}
            showErrors={showErrors}
          />
        </Box>
      )}

      {/* Remove */}
      <IconButton
        size="small"
        onClick={onRemove}
        color="error"
        aria-label="Remove filter condition"
      >
        <DeleteOutlineIcon fontSize="small" />
      </IconButton>
    </Box>
  );
};

// ── FilterValueInput ────────────────────────────────────────────────

interface FilterValueInputProps {
  condition: FilterCondition;
  colType: ColumnDataType;
  isBetween: boolean;
  onChange: (condition: FilterCondition) => void;
  /** The zone a date-and-time value is entered in (#1407). */
  zone: DisplayZone;
  /** Show every incomplete date's error, as after a refused save (#1398). */
  showErrors?: boolean;
}

const FilterValueInput: React.FC<FilterValueInputProps> = ({
  condition,
  colType,
  isBetween,
  onChange,
  zone,
  showErrors,
}) => {
  // A date's error shows once its field has been left (#1398).
  const [touched, setTouched] = useState(false);
  switch (colType) {
    case "boolean":
      return (
        <FormControlLabel
          control={
            <Switch
              size="small"
              checked={String(condition.value) === "true"}
              onChange={(e) =>
                onChange({ ...condition, value: e.target.checked })
              }
            />
          }
          label={String(condition.value) === "true" ? "True" : "False"}
        />
      );

    case "number":
      if (isBetween) {
        const arr = Array.isArray(condition.value) ? condition.value : ["", ""];
        return (
          <Box sx={{ display: "flex", gap: 0.5, alignItems: "center" }}>
            <TextField
              size="small"
              slotProps={{ htmlInput: { "aria-label": "Minimum" } }}
              type="number"
              placeholder="Min"
              value={arr[0] ?? ""}
              onChange={(e) =>
                onChange({
                  ...condition,
                  value: [e.target.value, arr[1] ?? ""],
                })
              }
              sx={{ flex: 1 }}
            />
            <Typography variant="body2">-</Typography>
            <TextField
              size="small"
              slotProps={{ htmlInput: { "aria-label": "Maximum" } }}
              type="number"
              placeholder="Max"
              value={arr[1] ?? ""}
              onChange={(e) =>
                onChange({
                  ...condition,
                  value: [arr[0] ?? "", e.target.value],
                })
              }
              sx={{ flex: 1 }}
            />
          </Box>
        );
      }
      return (
        <TextField
          size="small"
          slotProps={{ htmlInput: { "aria-label": "Value" } }}
          type="number"
          fullWidth
          placeholder="Value"
          value={condition.value ?? ""}
          onChange={(e) =>
            onChange({ ...condition, value: Number(e.target.value) })
          }
        />
      );

    case "date":
    case "datetime": {
      // #1398: the core fields. A date is `YYYY-MM-DD`; a date and time is
      // entered in the viewer's zone and carries its offset (#1407).
      const renderField = (props: DateFieldProps) =>
        colType === "date" ? (
          <DateField {...props} />
        ) : (
          <DateTimeField {...props} timeZone={zone} />
        );
      const message =
        colType === "date" ? "Enter a date" : "Enter a date and time";
      // An incomplete date shows once left; an empty one only after a
      // refused save, so picking a date column doesn't flash an error.
      const fieldError = (value: unknown) =>
        value === INVALID_DATE
          ? touched || !!showErrors
          : !!showErrors && isIncompleteDate(value);
      const markTouched = () => setTouched(true);
      if (isBetween) {
        const arr = Array.isArray(condition.value) ? condition.value : ["", ""];
        return (
          <Box sx={{ display: "flex", gap: 0.5, alignItems: "center" }}>
            {renderField({
              "aria-label": "Minimum",
              size: "small",
              fullWidth: true,
              value: String(arr[0] ?? ""),
              onChange: (next) =>
                onChange({ ...condition, value: [next, String(arr[1] ?? "")] }),
              onBlur: markTouched,
              error: fieldError(arr[0]),
              helperText: fieldError(arr[0]) ? message : undefined,
            })}
            <Typography variant="body2">-</Typography>
            {renderField({
              "aria-label": "Maximum",
              size: "small",
              fullWidth: true,
              value: String(arr[1] ?? ""),
              onChange: (next) =>
                onChange({ ...condition, value: [String(arr[0] ?? ""), next] }),
              onBlur: markTouched,
              error: fieldError(arr[1]),
              helperText: fieldError(arr[1]) ? message : undefined,
            })}
          </Box>
        );
      }
      return renderField({
        "aria-label": "Value",
        size: "small",
        fullWidth: true,
        value: String(condition.value ?? ""),
        onChange: (next) => onChange({ ...condition, value: next }),
        onBlur: markTouched,
        error: fieldError(condition.value),
        helperText: fieldError(condition.value) ? message : undefined,
      });
    }

    case "enum": {
      // For in/not_in, allow comma-separated values as a simple text input
      const isMulti =
        condition.operator === "in" || condition.operator === "not_in";
      if (isMulti) {
        const arr = Array.isArray(condition.value) ? condition.value : [];
        return (
          <TextField
            size="small"
            slotProps={{ htmlInput: { "aria-label": "Value" } }}
            fullWidth
            placeholder="value1, value2, ..."
            value={arr.join(", ")}
            onChange={(e) => {
              const values = e.target.value
                .split(",")
                .map((v) => v.trim())
                .filter(Boolean);
              onChange({ ...condition, value: values });
            }}
          />
        );
      }
      return (
        <TextField
          size="small"
          slotProps={{ htmlInput: { "aria-label": "Value" } }}
          fullWidth
          placeholder="Value"
          value={String(condition.value ?? "")}
          onChange={(e) => onChange({ ...condition, value: e.target.value })}
        />
      );
    }

    // string, reference, array, json, and fallback
    default:
      return (
        <TextField
          size="small"
          slotProps={{ htmlInput: { "aria-label": "Value" } }}
          fullWidth
          placeholder="Value"
          value={String(condition.value ?? "")}
          onChange={(e) => onChange({ ...condition, value: e.target.value })}
        />
      );
  }
};
