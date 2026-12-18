import type { Meta, StoryObj } from "@storybook/react";

import {
  PinAccessChipUI,
  type PinAccessChipUIProps,
} from "../components/PinAccessChip.component";

const meta = {
  title: "Components/PinAccessChip",
  component: PinAccessChipUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: { kind: "user", name: "Yours", prefix: "Current:" },
} satisfies Meta<typeof PinAccessChipUI>;

export default meta;
type Story = StoryObj<PinAccessChipUIProps>;

/** #1248: the caller's own access. */
export const Yours: Story = {};

/** Someone else's. */
export const APerson: Story = { args: { name: "Ana Ruiz's" } };

/** A group's. */
export const AGroup: Story = {
  args: { kind: "group", name: "Finance analysts (group)" },
};

/** Each viewer's own. */
export const EachViewer: Story = {
  args: { kind: "viewer", name: "Each viewer" },
};

/** A group that was deleted. */
export const DeletedGroup: Story = {
  args: { kind: "group", name: "A deleted group (no data)", warning: true },
};
