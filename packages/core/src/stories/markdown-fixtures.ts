/**
 * #1138: markdown samples, one per element CommonMark + GFM can produce.
 * The `Markdown` stories preview each, and `Markdown.test.tsx` renders
 * `MARKDOWN_ALL_ELEMENTS` to prove every element it emits is one the
 * renderer and the theme account for.
 */
export const MARKDOWN_SAMPLES = {
  headings: [
    "# Heading 1 (renders as h2)",
    "## Heading 2",
    "### Heading 3",
    "#### Heading 4",
    "##### Heading 5",
    "###### Heading 6 (capped at h6)",
  ].join("\n\n"),
  paragraphs: [
    "A paragraph of body text, followed by another.",
    "A second paragraph with a hard line break  \nright here, and a soft one\nthat joins the line.",
  ].join("\n\n"),
  emphasis:
    "Text in *emphasis*, **strong**, ***both***, ~~strikethrough~~ and `inline code`.",
  links: [
    "An [internal link](/stations), a [same-page footnote-style anchor](#top),",
    "an [external link](https://docs.example.com/guide), and a bare URL: https://www.example.com/page.",
    "An email autolink: <someone@example.com>.",
  ].join(" "),
  images: [
    "![Revenue by region](https://img.example.com/revenue.png)",
    "![](https://img.example.com/no-alt.png)",
  ].join("\n\n"),
  unorderedList: "- First\n- Second\n  - Nested one\n  - Nested two\n- Third",
  orderedList: "3. Starts at three\n4. Four\n5. Five\n   1. Nested ordered",
  taskList: "- [x] Import the CSV\n- [ ] Build the view\n- [ ] Pin the chart",
  blockquote:
    "> A quoted passage, with **strong** text.\n>\n> > And a nested quote.",
  codeBlocks: [
    "```sql\nSELECT region, SUM(revenue) AS total\nFROM orders\nGROUP BY region\nORDER BY total DESC;\n```",
    "```\nA fence with no language.\n```",
    "    an indented code block",
    "```ts\nconst aVeryLongLineThatShouldScrollHorizontallyInsideItsOwnRegionRatherThanWideningThePage = true;\n```",
  ].join("\n\n"),
  table: [
    "| Region | Orders | Revenue |",
    "|:-------|:------:|--------:|",
    "| North  | 120    | $45,000 |",
    "| South  | 98     | $38,200 |",
    "| A region with a very long name that makes the table wide | 7 | $1,000 |",
  ].join("\n"),
  thematicBreak: "Above the rule.\n\n---\n\nBelow the rule.",
  footnotes:
    "A claim that needs a source.[^1] And another.[^note]\n\n[^1]: The first footnote.\n[^note]: A named footnote, with `code`.",
  rawHtml:
    'Raw HTML stays text: <b>not bold</b> <script>alert("x")</script> <img src="https://img.example.com/x.png">',
  unsafeUrls:
    "[A javascript: link](javascript:alert(1)) and ![an unsafe image](javascript:alert(1)).",
  malformed: [
    "| a | b | c |",
    "|---|---|---|",
    "| 1 |",
    "",
    "**unclosed strong and an unclosed fence:",
    "",
    "```js",
    "const partial = ",
  ].join("\n"),
} as const;

/** Every sample in one document (the order a reader would scan). */
export const MARKDOWN_ALL_ELEMENTS = [
  MARKDOWN_SAMPLES.headings,
  MARKDOWN_SAMPLES.paragraphs,
  MARKDOWN_SAMPLES.emphasis,
  MARKDOWN_SAMPLES.links,
  MARKDOWN_SAMPLES.images,
  MARKDOWN_SAMPLES.unorderedList,
  MARKDOWN_SAMPLES.orderedList,
  MARKDOWN_SAMPLES.taskList,
  MARKDOWN_SAMPLES.blockquote,
  MARKDOWN_SAMPLES.codeBlocks,
  MARKDOWN_SAMPLES.table,
  MARKDOWN_SAMPLES.thematicBreak,
  MARKDOWN_SAMPLES.footnotes,
  MARKDOWN_SAMPLES.rawHtml,
  MARKDOWN_SAMPLES.unsafeUrls,
].join("\n\n");
