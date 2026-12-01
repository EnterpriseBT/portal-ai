import type { Meta, StoryObj } from "@storybook/react";

import { Markdown } from "../ui/Markdown";
import { MARKDOWN_ALL_ELEMENTS, MARKDOWN_SAMPLES } from "./markdown-fixtures";

/**
 * #1138: agent and help prose, rendered through themed MUI elements. Switch
 * the toolbar's Theme to check each element in Brand and Brand Dark.
 */
const meta = {
  title: "Components/Markdown",
  component: Markdown,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  argTypes: {
    density: { control: "inline-radio", options: ["default", "compact"] },
    tone: { control: "inline-radio", options: ["default", "example"] },
    headingBase: { control: "select", options: [2, 3, 4, 5, 6] },
  },
  args: { source: MARKDOWN_ALL_ELEMENTS },
} satisfies Meta<typeof Markdown>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Every element in one answer. */
export const AllElements: Story = {};

export const Headings: Story = { args: { source: MARKDOWN_SAMPLES.headings } };

/** Headings in a dashboard pin tile start one level lower. */
export const HeadingsInPinTile: Story = {
  args: { source: MARKDOWN_SAMPLES.headings, headingBase: 3 },
};

export const Paragraphs: Story = {
  args: { source: MARKDOWN_SAMPLES.paragraphs },
};

export const Emphasis: Story = { args: { source: MARKDOWN_SAMPLES.emphasis } };

/** External links open in a new tab and say so to assistive tech. */
export const Links: Story = { args: { source: MARKDOWN_SAMPLES.links } };

/** Images are links to the image: nothing loads. */
export const Images: Story = { args: { source: MARKDOWN_SAMPLES.images } };

export const UnorderedList: Story = {
  args: { source: MARKDOWN_SAMPLES.unorderedList },
};

export const OrderedList: Story = {
  args: { source: MARKDOWN_SAMPLES.orderedList },
};

/** Checked state shows, and can't be toggled. */
export const TaskList: Story = { args: { source: MARKDOWN_SAMPLES.taskList } };

export const Blockquote: Story = {
  args: { source: MARKDOWN_SAMPLES.blockquote },
};

/** Core's own code block. The web app highlights these (see the web story). */
export const CodeBlocks: Story = {
  args: { source: MARKDOWN_SAMPLES.codeBlocks },
};

/** A wide table scrolls inside its own region. */
export const Table: Story = { args: { source: MARKDOWN_SAMPLES.table } };

export const ThematicBreak: Story = {
  args: { source: MARKDOWN_SAMPLES.thematicBreak },
};

export const Footnotes: Story = {
  args: { source: MARKDOWN_SAMPLES.footnotes },
};

/** Raw HTML is shown as text, never rendered. */
export const RawHtml: Story = { args: { source: MARKDOWN_SAMPLES.rawHtml } };

/** Unsafe URLs render as their text. */
export const UnsafeUrls: Story = {
  args: { source: MARKDOWN_SAMPLES.unsafeUrls },
};

/** Partial markdown, as a streaming answer often is mid-fence. */
export const Malformed: Story = {
  args: { source: MARKDOWN_SAMPLES.malformed },
};

/** The Help glossary's density. */
export const Compact: Story = {
  args: {
    source:
      "A **station** groups the views and connectors a portal session uses. Run `npm test` to check.",
    density: "compact",
  },
};

/** The glossary's italic example line. */
export const ExampleTone: Story = {
  args: {
    source: 'Share the "Q3 Pipeline" station read-only with the sales team.',
    density: "compact",
    tone: "example",
  },
};

/** A narrow column: tables and code scroll, the page doesn't. */
export const PhoneWidth: Story = {
  parameters: { viewport: { defaultViewport: "mobile1" } },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 360 }}>
        <Story />
      </div>
    ),
  ],
};
