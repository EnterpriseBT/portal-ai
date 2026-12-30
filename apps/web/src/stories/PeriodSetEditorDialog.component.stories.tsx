import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { PeriodSetEditorDialogUI } from "../components/PeriodSetEditorDialog.component";
import { editKeyThenLabel, typeLabel } from "./key-follows-label.play";
import {
  ENDED_SPRINTS,
  FEB_CONTEXT,
  FEB_FISCAL_YEAR,
  FISCAL_QUARTERS,
  GOAL_WINDOW,
  PREVIEW_DATE,
  RETAIL_445,
  SPRINTS,
} from "./period-sets-fixtures";

/** Adding or editing a period set (#1350), with a live preview. */
const meta = {
  title: "Components/PeriodSetEditorDialog",
  component: PeriodSetEditorDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    editing: null,
    fiscalYear: FEB_CONTEXT,
    previewDate: PREVIEW_DATE,
    isPending: false,
    serverError: null,
    onSubmit: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof PeriodSetEditorDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A new set: quarters that follow a Feb-1 fiscal year by default. */
export const Add: Story = {};

/** #1481: typing "2024 Café Sales" fills in `f_2024_cafe_sales`. */
export const KeyFollowsName: Story = { play: typeLabel(/^Name/) };

/** #1481: after the key is edited, more typing in the name leaves it alone. */
export const KeyEdited: Story = {
  play: editKeyThenLabel(/^Name/, /^Key/),
};

/** #1481: a built-in's name gets `_set` ("Fiscal year" → `fiscal_year_set`). */
export const ReservedKey: Story = { play: typeLabel(/^Name/, "Fiscal year") };

/** #1481: the key is taken; the user can change it in place. */
export const KeyTaken: Story = {
  args: {
    serverError: {
      message: "A set with this key already exists.",
      code: "PERIOD_SET_KEY_TAKEN",
    },
  },
  play: typeLabel(/^Name/, "Team sprints"),
};

export const EditQuarters: Story = { args: { editing: FISCAL_QUARTERS } };

/** The fiscal year itself: it must stay a pattern of whole years. */
export const EditFiscalYear: Story = { args: { editing: FEB_FISCAL_YEAR } };

/** A 4-4-5 retail year; the preview's year has 53 weeks. */
export const Retail445: Story = {
  args: { editing: RETAIL_445, previewDate: "2023-06-01" },
};

/** A week pattern outside the common ones shows as Custom, with its text field. */
export const CustomWeekPattern: Story = {
  args: {
    editing: {
      ...RETAIL_445,
      definition: {
        ...RETAIL_445.definition,
        periodWeeks: [4, 4, 5, 4, 4, 5],
      } as typeof RETAIL_445.definition,
    },
    previewDate: "2023-06-01",
  },
};

export const TwoWeekSprints: Story = { args: { editing: SPRINTS } };

export const SprintsWithEndDate: Story = {
  args: { editing: ENDED_SPRINTS, previewDate: "2024-06-01" },
};

export const ListedGoalWindow: Story = { args: { editing: GOAL_WINDOW } };

export const Saving: Story = {
  args: { editing: FISCAL_QUARTERS, isPending: true },
};

export const Refused: Story = {
  args: {
    editing: FISCAL_QUARTERS,
    serverError: {
      message: "A set with this key already exists.",
      code: "PERIOD_SET_KEY_TAKEN",
    },
  },
};

/** A weeks set following a fiscal year of months: the preview says why it
 *  can't, before the user saves. */
export const CantFollowFiscalYear: Story = {
  args: {
    editing: {
      ...RETAIL_445,
      definition: { ...RETAIL_445.definition, anchor: { type: "fiscal_year" } },
    } as typeof RETAIL_445,
  },
};
