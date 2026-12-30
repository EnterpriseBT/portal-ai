import { userEvent, within } from "@storybook/test";

/**
 * Story plays for the label+key forms (#1481), so product sees the key
 * follow the label in each one. Dialogs portal, so they search the body.
 */
const field = (name: RegExp) =>
  within(document.body).findByRole("textbox", { name });

/** Types a label; the key fills in as it goes. */
export const typeLabel =
  (label: RegExp, text = "2024 Café Sales") =>
  async () => {
    await userEvent.type(await field(label), text);
  };

/** Types a label, edits the key, then types more of the label: the key stays. */
export const editKeyThenLabel = (label: RegExp, key: RegExp) => async () => {
  await userEvent.type(await field(label), "Orders");
  const keyField = await field(key);
  await userEvent.clear(keyField);
  await userEvent.type(keyField, "my_orders");
  await userEvent.type(await field(label), " 2025");
};
