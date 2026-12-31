import { useState } from "react";

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  CuratedViewEditorUI,
  type CuratedViewEditorUIProps,
} from "../components/CuratedViewEditorDialog.component";
import { editKeyThenLabel, typeLabel } from "./key-follows-label.play";

const meta = {
  title: "Components/CuratedViewEditor",
  component: CuratedViewEditorUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    mode: "create",
    onClose: fn(),
    showEntitySelect: false,
    entityOptions: [],
    selectedEntityId: "ent-1",
    onEntityChange: fn(),
    fieldMappingOptions: [
      { id: "fm-1", label: "name" },
      { id: "fm-2", label: "region" },
    ],
    columnDefinitions: [],
    label: "NE Accounts",
    onLabelChange: fn(),
    keyValue: "ne_accounts",
    onKeyChange: fn(),
    description: "",
    onDescriptionChange: fn(),
    selectedFieldMappingIds: [],
    onSelectedFieldMappingIdsChange: fn(),
    filter: { combinator: "and", conditions: [] },
    onFilterChange: fn(),
    filterMode: "builder",
    onFilterModeChange: fn(),
    sqlModeGate: { kind: "allow" },
    filterSqlEditor: {
      value: "amount > cost",
      onChange: fn(),
      onBlur: fn(),
      touched: false,
      columnKeys: ["name", "region", "amount", "cost"],
      readOnly: false,
      suggest: {
        prompt: "",
        onPromptChange: fn(),
        onSuggest: fn(),
        pending: false,
        serverError: null,
        warning: null,
      },
      preview: { onRun: fn(), pending: false, serverError: null, result: null },
    },
    errors: {},
    touched: {},
    onLabelBlur: fn(),
    onKeyBlur: fn(),
    onSubmit: fn(),
    isPending: false,
    serverError: null,
    columnsReady: true,
  },
} satisfies Meta<typeof CuratedViewEditorUI>;

export default meta;
type Story = StoryObj<CuratedViewEditorUIProps>;

export const Create: Story = { args: {} };

/** Holds the label and key as the dialog's container does. */
function WithFields(args: CuratedViewEditorUIProps) {
  const [label, setLabel] = useState("");
  const [keyValue, setKeyValue] = useState("");
  return (
    <CuratedViewEditorUI
      {...args}
      label={label}
      onLabelChange={setLabel}
      keyValue={keyValue}
      onKeyChange={setKeyValue}
    />
  );
}

/** #1481: typing "2024 Café Sales" fills in `f_2024_cafe_sales`. */
export const KeyFollowsLabel: Story = {
  render: WithFields,
  play: typeLabel(/^Label/),
};

/** #1481: after the key is edited, more typing in the label leaves it alone. */
export const KeyEdited: Story = {
  render: WithFields,
  play: editKeyThenLabel(/^Label/, /^Key/),
};

/** #1481: a reserved name gets `_view` ("Source ID" → `source_id_view`). */
export const ReservedKey: Story = {
  render: WithFields,
  play: typeLabel(/^Label/, "Source ID"),
};

export const KeyTaken: Story = {
  render: WithFields,
  args: {
    serverError: {
      message:
        "A curated view with this key already exists in this organization",
      code: "CURATED_VIEW_DUPLICATE_KEY",
    },
  },
  play: typeLabel(/^Label/, "NE Accounts"),
};
export const Edit: Story = { args: { mode: "edit" } };
export const Saving: Story = { args: { isPending: true } };
export const WithValidationError: Story = {
  args: {
    label: "",
    errors: { label: "Label is required" },
    touched: { label: true },
  },
};
/** #644: the advanced (SQL) row filter. */
export const SqlMode: Story = { args: { filterMode: "sql" } };
/** #644: a plan without SQL filters sees an upsell on the SQL mode. */
export const SqlModeUpsell: Story = {
  args: {
    sqlModeGate: {
      kind: "upsell",
      reason: "SQL filters are available on a higher plan.",
      onUpgrade: fn(),
    },
  },
};
