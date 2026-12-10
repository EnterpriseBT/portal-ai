import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { AiModelPickerUI } from "../components/AiModelPicker.component";
import { HAIKU, OLD_SONNET, OPUS, SONNET } from "./ai-models-fixtures";

const meta = {
  title: "Components/AiModelPicker",
  component: AiModelPickerUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  args: {
    label: "Portal agent model",
    value: null,
    defaultOption: SONNET,
    choices: [SONNET, HAIKU, OLD_SONNET],
    excluded: [OPUS],
    readOnly: false,
    onChange: fn(),
  },
} satisfies Meta<typeof AiModelPickerUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** "Default (…)" first, the plan's choices, then excluded models disabled. */
export const Default: Story = {};

export const ChoiceSelected: Story = { args: { value: HAIKU.modelId } };

export const ReadOnly: Story = { args: { readOnly: true } };
