import { useState } from "react";

import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  TransformEditorUI,
  type TransformEditorUIProps,
} from "../TransformEditor.component";

/** Holds the expression, so typing works. */
function Interactive(args: TransformEditorUIProps) {
  const [value, setValue] = useState(args.value);
  return (
    <TransformEditorUI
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
  title: "Workflows/RestApiConnector/TransformEditor",
  component: TransformEditorUI,
  render: (args) => <Interactive {...args} />,
  args: { value: "", onChange: fn() },
  decorators: [(Story) => <div style={{ maxWidth: 640 }}>{Story()}</div>],
} satisfies Meta<typeof TransformEditorUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The placeholder is the workflow's example transform. */
export const Empty: Story = {};

/** #1220: highlighted as JSONata (no Format: JSONata has no formatter). */
export const Expression: Story = {
  args: {
    value:
      '/* one record per issue */\ndata.repository.issues.edges.node.{\n  "id": id,\n  "title": title,\n  "labels": $join(labels.nodes.name, ", "),\n  "open": state = "OPEN" and $not(locked)\n}',
  },
};

export const WithServerError: Story = {
  args: {
    value: "data.items.{",
    serverError: {
      kind: "parse",
      message: "Expected '}' before end of expression",
    },
  },
};
