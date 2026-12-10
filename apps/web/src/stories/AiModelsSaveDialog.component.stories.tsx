import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { AiModelsSaveDialogUI } from "../components/AiModelsSaveDialog.component";

const meta = {
  title: "Components/AiModelsSaveDialog",
  component: AiModelsSaveDialogUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    open: true,
    changes: [
      {
        role: "chart_codegen",
        name: "Chart builder",
        from: "Default (Claude Opus 4.8)",
        to: "Claude Sonnet 4.6",
      },
      {
        role: "view_filter_suggester",
        name: "View filter suggester",
        from: "Claude Sonnet 4.6",
        to: "Default (Claude Haiku 4.5)",
      },
    ],
    showContextWarning: false,
    isPending: false,
    serverError: null,
    onConfirm: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof AiModelsSaveDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** The agent moves to another provider. */
export const AgentProviderChange: Story = {
  args: {
    changes: [
      {
        role: "agent",
        name: "Portal agent",
        from: "Default (Claude Sonnet 4.6)",
        to: "GPT-5",
      },
    ],
    showContextWarning: true,
  },
};

export const Pending: Story = { args: { isPending: true } };

export const WithServerError: Story = {
  args: {
    serverError: {
      message: "Your plan doesn't include Claude Opus 4.8 for Portal agent.",
      code: "AI_MODEL_NOT_IN_PLAN",
    },
  },
};
