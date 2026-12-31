import type { Meta, StoryObj } from "@storybook/react";
import { fn, screen, userEvent, within } from "@storybook/test";

import { NewEntityDialogUI } from "../NewEntityDialog.component";
import {
  editKeyThenLabel,
  typeLabel,
} from "../../../stories/key-follows-label.play";

/** Creating an entity from the region editor's entity picker (#1481: the
 *  key follows the label). */
const meta = {
  title: "Modules/RegionEditor/NewEntityDialogUI",
  component: NewEntityDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    onSubmit: fn(),
    existingKeys: ["contacts"],
  },
} satisfies Meta<typeof NewEntityDialogUI>;

export default meta;

const clickCreate = () =>
  userEvent.click(
    within(document.body).getByRole("button", { name: "Create" })
  );
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

/** Typing "2024 Café Sales" fills in `f_2024_cafe_sales`. */
export const KeyFollowsLabel: Story = { play: typeLabel(/^Label/) };

/** After the key is edited, more typing in the label leaves it alone. */
export const KeyEdited: Story = {
  play: editKeyThenLabel(/^Label/, /^Key/),
};

/** Another entity in this import already has the key (shown on Create). */
export const KeyTaken: Story = {
  play: async () => {
    await typeLabel(/^Label/, "Contacts")();
    await clickCreate();
  },
};

/** Another connector in the organization owns the key (checked on Create). */
export const KeyOwnedElsewhere: Story = {
  args: {
    validateKey: async () => ({ ok: false, ownedBy: "Finance ERP" }),
  },
  play: async () => {
    await typeLabel(/^Label/, "Invoices")();
    await clickCreate();
  },
};

/** Opened with a sheet's name as the label: the key starts from it. */
export const FromSheetName: Story = { args: { initialLabel: "2024 Sheet" } };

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
