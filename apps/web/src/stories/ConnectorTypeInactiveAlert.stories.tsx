import type { Meta, StoryObj } from "@storybook/react";

import { ConnectorTypeInactiveAlertUI } from "../components/ConnectorTypeInactiveAlert.component";

/** #1276: shown on a connection whose type the install doesn't offer. */
const meta = {
  title: "Components/ConnectorTypeInactiveAlertUI",
  component: ConnectorTypeInactiveAlertUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
} satisfies Meta<typeof ConnectorTypeInactiveAlertUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
