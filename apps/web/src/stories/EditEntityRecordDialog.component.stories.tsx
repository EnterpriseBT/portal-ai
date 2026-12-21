import type { Meta, StoryObj } from "@storybook/react";
import { fn, userEvent, within } from "@storybook/test";

import type { ResolvedColumn } from "@portalai/core/contracts";

import { EditEntityRecordDialog } from "../components/EditEntityRecordDialog.component";

const column = (
  key: string,
  label: string,
  type: ResolvedColumn["type"],
  required = false
): ResolvedColumn => ({
  key,
  normalizedKey: key,
  label,
  type,
  required,
  enumValues: null,
  defaultValue: null,
  validationPattern: null,
  canonicalFormat: null,
  format: null,
});

const columns = [
  column("name", "Name", "string", true),
  column("due", "Due", "date"),
  column("amount", "Amount", "number"),
  column("notes", "Notes", "string"),
];

/**
 * #1410: the stored Due and Amount couldn't be read as a date and a number,
 * so they arrive null with a validation error each.
 */
const normalizedData = {
  name: "Invoice 1042",
  due: null,
  amount: null,
  notes: "",
};

const validationErrors = [
  { field: "due", error: "Expected a valid date" },
  { field: "amount", error: "Expected a number" },
];

const clear = (name: string) => async () => {
  const body = within(document.body);
  await userEvent.click(
    await body.findByRole("button", { name: `Clear stored value of ${name}` })
  );
};

const meta = {
  title: "Components/EditEntityRecordDialog",
  component: EditEntityRecordDialog,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    open: true,
    columns,
    zone: { timeZone: "America/New_York", fallback: false },
    normalizedData,
    validationErrors,
    isPending: false,
    serverError: null,
    onSubmit: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof EditEntityRecordDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Unreadable date and number: each says why it's empty and offers Clear. */
export const UnreadableValues: Story = {};

/** After Clear on Due: Save will send it as empty; Keep takes it back. */
export const UnreadableDateCleared: Story = { play: clear("Due") };

/** After Clear on Amount. */
export const UnreadableNumberCleared: Story = { play: clear("Amount") };

/** A required field with an unreadable value: the hint, but no Clear. */
export const UnreadableRequired: Story = {
  args: {
    columns: [column("due", "Due", "date", true), columns[3]],
    normalizedData: { due: null, notes: "" },
    validationErrors: [{ field: "due", error: "Expected a valid date" }],
  },
};

/** A record whose values all read: no hints. */
export const AllReadable: Story = {
  args: {
    normalizedData: {
      name: "Invoice 1042",
      due: "2026-12-31",
      amount: 125,
      notes: "",
    },
    validationErrors: null,
  },
};
