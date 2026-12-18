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
/** What the new access reads: the West rows both see, plus one only it
 *  reads, so the table shows all three colours. */
const WEST = [
  ...ALL.filter((r) => r.region === "West"),
  { region: "West", customer: "Elm Inc", invoice_total: 5600, status: "draft" },
];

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

const SAMPLES = {
  before: { kind: "rows" as const, rows: ALL, truncated: false },
  after: { kind: "rows" as const, rows: WEST, truncated: false },
};

/** Step two, to a group: one table, each row tinted by where it shows. */
export const ReviewAsGroup: Story = {
  args: { preview: SAMPLES },
  play: async () => {
    await userEvent.click(
      await screen.findByRole("radio", { name: "A group" })
    );
    await userEvent.type(
      screen.getByRole("combobox", { name: "Group" }),
      "West"
    );
    await userEvent.click(
      await screen.findByRole("option", { name: "West region sales" })
    );
    await userEvent.click(screen.getByRole("button", { name: "Review" }));
  },
};

/** Step two, to each viewer: the sample is what the caller would see. */
export const ReviewEachViewer: Story = {
  args: { preview: SAMPLES },
  play: review("Each viewer"),
};

/** Step two, loading: Confirm waits for the samples. */
export const ReviewLoading: Story = {
  args: { preview: { before: null, after: null } },
  play: review("Each viewer"),
};

/** Step two, a big result: each sample is its first rows. */
export const ReviewTruncated: Story = {
  args: {
    preview: {
      before: { ...SAMPLES.before, truncated: true },
      after: { ...SAMPLES.after, truncated: true },
    },
  },
  play: review("Each viewer"),
};

/** Step two: the caller's own access would show no data, so Confirm is
 *  held. */
export const ReviewShowsNothing: Story = {
  args: {
    viewerIsDefiner: false,
    preview: {
      before: SAMPLES.before,
      after: { kind: "unavailable", code: "PORTAL_RESULT_DATA_UNAVAILABLE" },
    },
  },
  play: review("Mine"),
};

/** Step two, to each viewer, when the caller reads none of it: readers
 *  who can still see theirs, so Confirm stays. */
export const ReviewEachViewerCallerReadsNothing: Story = {
  args: {
    preview: {
      before: SAMPLES.before,
      after: { kind: "unavailable", code: "PORTAL_RESULT_DATA_UNAVAILABLE" },
    },
  },
  play: review("Each viewer"),
};

/** Step two for a map pin: no table to compare. */
export const ReviewMap: Story = {
  args: { preview: { before: { kind: "map" }, after: { kind: "map" } } },
  play: review("Each viewer"),
};

/** Saving the change. */
export const Saving: Story = {
  args: { preview: SAMPLES, isPending: true },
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
