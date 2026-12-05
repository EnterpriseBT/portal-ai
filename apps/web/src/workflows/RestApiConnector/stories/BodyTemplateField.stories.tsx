import { useState } from "react";

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  BodyTemplateFieldUI,
  type BodyTemplateFieldUIProps,
} from "../BodyTemplateField.component";

/** Holds the text, so typing and Format work. */
function Interactive(args: BodyTemplateFieldUIProps) {
  const [value, setValue] = useState(args.value);
  return (
    <BodyTemplateFieldUI
      {...args}
      value={value}
      onChange={(next) => {
        setValue(next);
        args.onChange(next);
      }}
    />
  );
}

const meta = {
  title: "Workflows/RestApiConnector/BodyTemplateField",
  component: BodyTemplateFieldUI,
  render: (args) => <Interactive {...args} />,
  args: { value: "", onChange: fn(), onBlur: fn() },
  decorators: [(Story) => <div style={{ maxWidth: 640 }}>{Story()}</div>],
} satisfies Meta<typeof BodyTemplateFieldUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

/** #1220: Format keeps the unquoted {{pageNumber}} unquoted. */
export const MinifiedWithPlaceholders: Story = {
  args: {
    value:
      '{"page":{{pageNumber}},"size":50,"cursor":"{{cursor}}","filter":{"state":"open"}}',
  },
};

export const Invalid: Story = {
  args: {
    value: '{"page":{{pageNumber}},"size":}',
    error: "Body template must be valid JSON.",
    touched: true,
  },
};
