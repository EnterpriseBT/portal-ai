import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import type { GrantView, ShareGranteeOption } from "@portalai/core/contracts";

import {
  ShareDialogUI,
  type ShareDialogUIProps,
} from "../components/ShareDialog.component";

/** #845: who the picker offers: the team, members, groups and roles. */
const OPTIONS: ShareGranteeOption[] = [
  { grantee: { type: "team" }, label: "The team" },
  { grantee: { type: "user", userId: "u-1" }, label: "ana@example.com" },
  { grantee: { type: "user", userId: "u-2" }, label: "raj@example.com" },
  { grantee: { type: "group", groupId: "g-1" }, label: "Finance analysts" },
  { grantee: { type: "group", groupId: "g-2" }, label: "Field operations" },
  { grantee: { type: "role", roleId: "r-1" }, label: "Finance lead" },
  { grantee: { type: "role", roleId: "r-2" }, label: "admin" },
];
const search = (q: string) =>
  Promise.resolve(
    OPTIONS.filter((o) => o.label.toLowerCase().includes(q.toLowerCase()))
  );

const SHARES: GrantView[] = [
  {
    id: "s-1",
    principalType: "role",
    principalId: "sysrole:o:member",
    principalLabel: "The team",
    access: "read",
  },
  {
    id: "s-2",
    principalType: "user",
    principalId: "u-1",
    principalLabel: "ana@example.com",
    access: "read-write",
  },
  {
    id: "s-3",
    principalType: "group",
    principalId: "g-1",
    principalLabel: "Finance analysts",
    access: "read",
  },
  {
    id: "s-4",
    principalType: "role",
    principalId: "r-1",
    principalLabel: "Finance lead",
    access: "read-write",
  },
];

const meta = {
  title: "Components/ShareDialog",
  component: ShareDialogUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    resourceLabel: "Q3 revenue plan",
    onSearchGrantees: search,
    grants: [],
    onShare: fn(),
    onRevoke: fn(),
    serverError: null,
  },
} satisfies Meta<typeof ShareDialogUI>;

export default meta;
type Story = StoryObj<ShareDialogUIProps>;

/** Opens on the team; type to find a member, group or role. */
export const TeamDefault: Story = {};

/** Shared with the team, a member, a group and a role, each said by kind. */
export const SharedWithGroupsAndRoles: Story = {
  args: { grants: SHARES },
};

/** A group or role the viewer can't read, and one that was deleted. */
export const HiddenAndRemovedRows: Story = {
  args: {
    grants: [
      ...SHARES.slice(0, 2),
      {
        id: "s-5",
        principalType: "group",
        principalId: "g-9",
        principalLabel: "Hidden group",
        access: "read",
      },
      {
        id: "s-6",
        principalType: "role",
        principalId: "r-9",
        principalLabel: "Removed role",
        access: "read",
      },
    ],
  },
};

/** Sharing a station also offers its attached views, with the same grantee. */
export const StationWithViews: Story = {
  args: {
    attachedViews: [
      { id: "v-1", label: "NE accounts" },
      { id: "v-2", label: "Pipeline by region" },
    ],
  },
};

/** The search couldn't reach the server. */
export const SearchError: Story = {
  args: {
    onSearchGrantees: () => Promise.reject(new Error("offline")),
  },
};

/** The share was refused. */
export const ServerError: Story = {
  args: {
    serverError: {
      message: "You can't share more access than you have.",
      code: "RBAC_GRANT_EXCEEDS_BOUNDARY",
    },
  },
};

export const Sharing: Story = {
  args: { isPending: true },
};
