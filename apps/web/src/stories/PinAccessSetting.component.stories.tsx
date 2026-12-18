import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  PinAccessSettingUI,
  type PinAccessSettingUIProps,
} from "../components/PinAccessSetting.component";

/** The groups the caller belongs to, searched as they type. */
const GROUPS = [
  { value: "g-1", label: "Finance analysts" },
  { value: "g-2", label: "Field operations" },
  { value: "g-3", label: "West region sales" },
];
const searchGroups = (q: string) =>
  Promise.resolve(
    GROUPS.filter((g) => g.label.toLowerCase().includes(q.toLowerCase()))
  );

const meta = {
  title: "Components/PinAccessSetting",
  component: PinAccessSettingUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  args: {
    mode: "user",
    definerName: "Ana Ruiz",
    viewerIsDefiner: true,
    canPublish: true,
    canWrite: true,
    onSearchGroups: searchGroups,
    onReview: fn(),
  },
} satisfies Meta<typeof PinAccessSettingUI>;

export default meta;
type Story = StoryObj<PinAccessSettingUIProps>;

/** The caller's own pin, running with their access. Pick a choice, then
 *  Review change opens the before-and-after preview. */
export const MyAccess: Story = {};

/** Someone else's pin: readers see Ana's data. */
export const SomeoneElsesAccess: Story = {
  args: { viewerIsDefiner: false },
};

/** Published as a group: readers see what the group can read. */
export const PublishedAsGroup: Story = {
  args: {
    mode: "group",
    definerName: "Finance analysts",
    definerGroupId: "g-1",
    viewerIsDefiner: false,
  },
};

/** Each reader sees only what they can read. */
export const EachViewer: Story = {
  args: { mode: "viewer", definerName: null },
};

/** Without publish: only each viewer can be chosen. */
export const WithoutPublish: Story = {
  args: { canPublish: false, viewerIsDefiner: false },
};

/** Neither publish nor write: how the pin runs, and nothing to change. */
export const ReadOnly: Story = {
  args: { canPublish: false, canWrite: false, viewerIsDefiner: false },
};

/** Each viewer can't be chosen, with its reason. */
export const EachViewerUnavailable: Story = {
  args: {
    viewerUnavailableReason:
      "This pin was made before pins kept their query, so it can't run as each viewer. Re-pin it to choose.",
  },
};

/** The group it ran as was deleted; someone with publish chooses again. */
export const GroupDeleted: Story = {
  args: {
    mode: "group",
    definerName: null,
    groupDeleted: true,
    viewerIsDefiner: false,
  },
};

/** A change is being previewed. */
export const Reviewing: Story = {
  args: { pending: true },
};
