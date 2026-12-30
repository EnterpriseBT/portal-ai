import type { Meta, StoryObj } from "@storybook/react";
import { fn, screen, userEvent } from "@storybook/test";

import { NewEntityDialogUI } from "../NewEntityDialog.component";

const meta = {
  title: "Modules/RegionEditor/NewEntityDialogUI",
  component: NewEntityDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    onSubmit: fn(),
    existingKeys: [],
  },
} satisfies Meta<typeof NewEntityDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  name: "Default — key follows the label",
  args: { initialLabel: "Header only contacts" },
};

/**
 * #1480: the key the user chose is already used by another connector's
 * entity in the organization. Submitting names that connector inline.
 */
export const KeyInUseByOtherConnector: Story = {
  name: "Key in use by another connector — named inline",
  args: {
    initialLabel: "Sheet1",
    validateKey: async () => ({ ok: false, ownedBy: "Sales 2024" }),
  },
  play: async () => {
    await userEvent.click(
      await screen.findByRole("button", { name: "Create" })
    );
    await screen.findByText(/already used by Sales 2024/);
  },
};
