import type { Meta, StoryObj } from "@storybook/react";
import { fn, screen, userEvent } from "@storybook/test";

import {
  PinAccessDialogUI,
  type PinAccessDialogUIProps,
} from "../components/PinAccessDialog.component";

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

const ALL = [
  { region: "West", customer: "Acme", invoice_total: 12400, status: "paid" },
  { region: "East", customer: "Birch Co", invoice_total: 8900, status: "open" },
  { region: "West", customer: "Cobalt", invoice_total: 3100, status: "open" },
  {
    region: "North",
    customer: "Dune LLC",
    invoice_total: 22000,
    status: "paid",
  },
];
const WEST = ALL.filter((r) => r.region === "West");

const meta = {
  title: "Components/PinAccessDialog",
  component: PinAccessDialogUI,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    mode: "user",
    definerName: "Ana Ruiz",
    viewerIsDefiner: true,
    canPublish: true,
    canWrite: true,
    onSearchGroups: searchGroups,
    onReview: fn(),
    preview: null,
    onConfirm: fn(),
    isPending: false,
    serverError: null,
  },
} satisfies Meta<typeof PinAccessDialogUI>;

export default meta;
type Story = StoryObj<PinAccessDialogUIProps>;

/** Opened from the pin's Data access action: the caller's own pin. */
export const Choose: Story = {};

/** Someone else's pin, which the caller may change. */
export const SomeoneElsesAccess: Story = {
  args: { viewerIsDefiner: false },
};

/** Published as a group. */
export const PublishedAsGroup: Story = {
  args: {
    mode: "group",
    definerName: "Finance analysts",
    definerGroupId: "g-1",
    viewerIsDefiner: false,
  },
};

/** Already runs as each viewer. */
export const EachViewer: Story = {
  args: { mode: "viewer", definerName: null },
};

/** A group chosen: search the caller's groups. */
export const ChoosingAGroup: Story = {
  play: async () => {
    await userEvent.click(
      await screen.findByRole("radio", { name: "A group" })
    );
  },
};

/** Without publish: only Each viewer is offered. */
export const WithoutPublish: Story = {
  args: { canPublish: false, viewerIsDefiner: false },
};

/** Each viewer can't be chosen, with its reason. */
export const EachViewerUnavailable: Story = {
  args: {
    viewerUnavailableReason:
      "This pin was made before pins kept their query, so it can't run as each viewer. Re-pin it to choose.",
  },
};

/** The group it ran as was deleted; choose again. */
export const GroupDeleted: Story = {
  args: {
    mode: "group",
    definerName: null,
    groupDeleted: true,
    viewerIsDefiner: false,
  },
};

const review = (choice: string) => async () => {
  await userEvent.click(await screen.findByRole("radio", { name: choice }));
  await userEvent.click(screen.getByRole("button", { name: "Review" }));
};

/** Step two: a sample of the data now and as each viewer. */
export const Review: Story = {
  args: {
    preview: {
      before: { kind: "rows", rows: ALL, truncated: false },
      after: { kind: "rows", rows: WEST, truncated: false },
    },
  },
  play: review("Each viewer"),
};

/** Step two, loading: Confirm waits for the sample. */
export const ReviewLoading: Story = {
  args: { preview: { before: null, after: null } },
  play: review("Each viewer"),
};

/** Step two: the new access would read nothing. */
export const ReviewUnavailable: Story = {
  args: {
    preview: {
      before: { kind: "rows", rows: ALL, truncated: false },
      after: { kind: "unavailable", code: "PORTAL_RESULT_DATA_UNAVAILABLE" },
    },
  },
  play: review("Each viewer"),
};

/** Step two for a map pin: no table to sample. */
export const ReviewMap: Story = {
  args: { preview: { before: { kind: "map" }, after: { kind: "map" } } },
  play: review("Each viewer"),
};

/** Saving the change. */
export const Saving: Story = {
  args: {
    preview: {
      before: { kind: "rows", rows: ALL, truncated: false },
      after: { kind: "rows", rows: WEST, truncated: false },
    },
    isPending: true,
  },
  play: review("Each viewer"),
};

/** Refused: the group reads a view the caller can't. */
export const Refused: Story = {
  args: {
    viewerIsDefiner: false,
    serverError: {
      message:
        "West region sales can read views you can't (Pipeline forecast), so you can't publish this pin as it.",
      code: "PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER",
    },
  },
};
