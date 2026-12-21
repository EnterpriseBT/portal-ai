import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  EditOrganizationTimezoneDialogUI,
  type EditOrganizationTimezoneDialogUIProps,
} from "../components/EditOrganizationTimezoneDialog.component";

/** Settings → Organization → Time zone (#1407). */
const meta = {
  title: "Components/EditOrganizationTimezoneDialog",
  component: EditOrganizationTimezoneDialogUI,
  parameters: {
    layout: "centered",
  },
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    onSubmit: fn(),
    isPending: false,
    currentTimeZone: "America/New_York",
    serverError: null,
  },
} satisfies Meta<typeof EditOrganizationTimezoneDialogUI>;

export default meta;
type Story = StoryObj<EditOrganizationTimezoneDialogUIProps>;

export const Default: Story = {
  args: {},
};

export const Saving: Story = {
  args: {
    isPending: true,
  },
};

export const PermissionDenied: Story = {
  args: {
    serverError: {
      message: "You don't have permission to edit the organization.",
      code: "PERMISSION_DENIED",
    },
  },
};
