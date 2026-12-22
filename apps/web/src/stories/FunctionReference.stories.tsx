import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { FUNCTION_LIBRARY, isLibraryFunction } from "@portalai/core/registries";

import {
  FunctionReferenceUI,
  type FunctionReferenceUIProps,
} from "../components/FunctionReference.component";

const LIBRARY = FUNCTION_LIBRARY.filter(isLibraryFunction);

const meta = {
  title: "Components/FunctionReference",
  component: FunctionReferenceUI,
  tags: ["autodocs"],
  args: {
    entries: LIBRARY,
    groupByFamily: true,
    expandedSlugs: new Set<string>(),
    onToggleEntry: fn(),
  },
} satisfies Meta<typeof FunctionReferenceUI>;

export default meta;
type Story = StoryObj<FunctionReferenceUIProps>;

/** #1370: the whole library, under family headings. */
export const Library: Story = {};

/** An open entry: signature, arguments, example and the NULL rule. */
export const PmtOpen: Story = {
  args: { expandedSlugs: new Set(["pmt", "period-of", "today"]) },
};

/** A search result keeps the ranking's order, without headings. */
export const SearchResult: Story = {
  args: {
    entries: LIBRARY.filter((e) => ["DSCR", "PMT", "IRR"].includes(e.name)),
    groupByFamily: false,
  },
};
