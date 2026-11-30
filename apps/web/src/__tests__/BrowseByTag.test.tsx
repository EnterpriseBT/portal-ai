import React, { useState } from "react";

import { jest } from "@jest/globals";

import type { TagMatch } from "../components/BrowseByTag.component";

// #1082: the container's two reads. The UI tests never touch them.
type Query = {
  data?: unknown;
  isLoading: boolean;
  isError: boolean;
  isSuccess: boolean;
  error: Error | null;
  refetch: () => void;
};
const mockTagsRefetch = jest.fn();
let mockTagsQuery: Query;
let mockObjectsQuery: Query;
const mockTagsList = jest.fn(
  (_params: unknown, _options?: unknown) => mockTagsQuery
);
const mockObjects = jest.fn(
  (_id: string, _params: unknown, _options?: unknown) => mockObjectsQuery
);

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: { entityTags: { list: mockTagsList, objects: mockObjects } },
}));

const { act, expectNoAxeViolations, render, screen, waitFor, within } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { BrowseByTag, BrowseByTagUI } =
  await import("../components/BrowseByTag.component");

const tags = [
  { tag: { id: "t1", name: "Finance", color: "#2e7d32" }, count: 2 },
  { tag: { id: "t2", name: "Field ops", color: null }, count: 1 },
];
const MATCHES: Record<string, TagMatch[]> = {
  t1: [
    { id: "s1", name: "Finance Close", type: "station", href: "/stations/s1" },
    { id: "v1", name: "GL accounts", type: "curated_view", href: "/views/v1" },
  ],
  t2: [
    {
      id: "c1",
      name: "Inspections CSV",
      type: "connector_instance",
      href: "/connectors/c1",
    },
  ],
};

/** Holds the selection the way the container will. */
const Stateful: React.FC = () => {
  const [selected, setSelected] = useState<string | null>(null);
  return (
    <BrowseByTagUI
      tags={tags}
      selectedTagId={selected}
      onSelectTag={setSelected}
      matches={selected ? MATCHES[selected] : undefined}
    />
  );
};

describe("BrowseByTagUI", () => {
  it("shows each match with its core type's icon and noun (#1082)", async () => {
    const all: TagMatch[] = [
      { id: "s1", name: "A", type: "station", href: "/stations/s1" },
      { id: "p1", name: "B", type: "pin", href: "/portal-results/p1" },
      { id: "v1", name: "C", type: "curated_view", href: "/views/v1" },
      {
        id: "c1",
        name: "D",
        type: "connector_instance",
        href: "/connectors/c1",
      },
      { id: "e1", name: "E", type: "entity", href: "/entities/e1" },
    ];
    const { container } = render(
      <BrowseByTagUI
        tags={tags}
        selectedTagId="t1"
        onSelectTag={jest.fn()}
        matches={all}
      />
    );
    const links = within(
      screen.getByRole("list", { name: "Tagged Finance" })
    ).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([
      "AStation",
      "BPinned result",
      "CView",
      "DConnector",
      "EEntity",
    ]);
    const item = (i: number) => links[i].closest("li") ?? links[i];
    expect(
      item(0).querySelector("[data-testid='SatelliteAltIcon']")
    ).not.toBeNull();
    expect(item(1).querySelector("[data-testid='PushPinIcon']")).not.toBeNull();
    expect(item(2).querySelector("[data-testid='LayersIcon']")).not.toBeNull();
    expect(
      item(4).querySelector("[data-testid='DataObjectIcon']")
    ).not.toBeNull();
    await expectNoAxeViolations(container);
  });

  it("lists each tag as a toggle with its count, in order", async () => {
    const { container } = render(<Stateful />);
    const list = screen.getByRole("list", { name: "Tags" });
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.textContent)
    ).toEqual(["Finance (2)", "Field ops (1)"]);
    expect(screen.queryByRole("list", { name: /^Tagged/ })).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("holds the list's place with a placeholder until a tag is pressed (#1150)", async () => {
    const { container } = render(<Stateful />);
    const placeholder = screen.getByRole("heading", {
      level: 3,
      name: "No tag picked",
    });
    expect(
      screen.getByText(
        "Press a tag to list everything you can see that has it."
      )
    ).toBeInTheDocument();
    expect(placeholder).toBeInTheDocument();
    // The same Help entry as the section's own empty state.
    expect(
      screen.getByRole("link", { name: "How do tags work?" })
    ).toHaveAttribute("href", "/help#faq-entry-how-do-tags-work");
    await expectNoAxeViolations(container);

    const finance = screen.getByRole("button", { name: "Finance (2)" });

    await userEvent.click(finance);
    expect(screen.queryByRole("heading", { name: "No tag picked" })).toBeNull();
    await userEvent.click(finance);
    expect(
      screen.getByRole("heading", { level: 3, name: "No tag picked" })
    ).toBeInTheDocument();
  });

  it("lists what has a tag when it's pressed, with each type, and hides it on a second press", async () => {
    const { container } = render(<Stateful />);
    const finance = screen.getByRole("button", { name: "Finance (2)" });
    await userEvent.click(finance);
    expect(finance).toHaveAttribute("aria-pressed", "true");
    const matches = screen.getByRole("list", { name: "Tagged Finance" });
    const links = within(matches).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([
      "Finance CloseStation",
      "GL accountsView",
    ]);
    expect(links[0]).toHaveAttribute("href", "/stations/s1");
    // The chip points at what it shows.
    expect(
      document.getElementById(finance.getAttribute("aria-controls") ?? "")
    ).toContainElement(matches);
    await expectNoAxeViolations(container);

    await userEvent.click(finance);
    expect(finance).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("list", { name: "Tagged Finance" })).toBeNull();
  });

  it("switches to another tag's matches", async () => {
    render(<Stateful />);
    await userEvent.click(screen.getByRole("button", { name: "Finance (2)" }));
    await userEvent.click(
      screen.getByRole("button", { name: "Field ops (1)" })
    );
    expect(screen.queryByRole("list", { name: "Tagged Finance" })).toBeNull();
    expect(
      within(screen.getByRole("list", { name: "Tagged Field ops" })).getByRole(
        "link",
        { name: /Inspections CSV/ }
      )
    ).toHaveAttribute("href", "/connectors/c1");
  });

  it.each([
    ["loading", "status", "Loading items tagged Finance…"],
    ["error", "alert", "Couldn't load the items tagged Finance."],
  ] as const)(
    "shows the %s state for the selected tag",
    async (status, role, text) => {
      const { container } = render(
        <BrowseByTagUI
          tags={tags}
          selectedTagId="t1"
          onSelectTag={jest.fn()}
          matchesStatus={status}
        />
      );
      expect(screen.getByRole(role)).toHaveTextContent(text);
      await expectNoAxeViolations(container);
    }
  );

  it("says when nothing visible has the tag", () => {
    render(
      <BrowseByTagUI
        tags={tags}
        selectedTagId="t1"
        onSelectTag={jest.fn()}
        matches={[]}
      />
    );
    expect(
      screen.getByText("Nothing you can see has this tag.")
    ).toBeInTheDocument();
  });

  it("shows the matches' search and paging only while a tag is selected", () => {
    const toolbar = <div data-testid="matches-toolbar" />;
    const { rerender } = render(
      <BrowseByTagUI
        tags={tags}
        selectedTagId={null}
        onSelectTag={jest.fn()}
        matchesToolbar={toolbar}
      />
    );
    expect(screen.queryByTestId("matches-toolbar")).toBeNull();
    rerender(
      <BrowseByTagUI
        tags={tags}
        selectedTagId="t1"
        onSelectTag={jest.fn()}
        matches={MATCHES.t1}
        matchesToolbar={toolbar}
      />
    );
    const finance = screen.getByRole("button", { name: "Finance (2)" });
    // The toolbar sits in the region the chip controls, above the list.
    const region = document.getElementById(
      finance.getAttribute("aria-controls") ?? ""
    );
    expect(region).toContainElement(screen.getByTestId("matches-toolbar"));
    expect(
      screen
        .getByTestId("matches-toolbar")
        .compareDocumentPosition(
          screen.getByRole("list", { name: "Tagged Finance" })
        ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("says when a search matched nothing, distinct from an empty tag", () => {
    render(
      <BrowseByTagUI
        tags={tags}
        selectedTagId="t1"
        onSelectTag={jest.fn()}
        matches={[]}
        matchesFiltered
      />
    );
    expect(
      screen.getByText("No items tagged Finance match your search.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Nothing you can see has this tag.")
    ).not.toBeInTheDocument();
  });

  it("clears a selected tag that's no longer listed", () => {
    const onSelectTag = jest.fn();
    render(
      <BrowseByTagUI
        tags={tags}
        selectedTagId="gone"
        onSelectTag={onSelectTag}
      />
    );
    expect(onSelectTag).toHaveBeenCalledWith(null);
    expect(screen.queryByRole("list", { name: /^Tagged/ })).toBeNull();
  });

  it("shows a teaching empty state", async () => {
    const { container } = render(
      <BrowseByTagUI tags={[]} selectedTagId={null} onSelectTag={jest.fn()} />
    );
    expect(
      screen.getByRole("heading", { level: 3, name: "No tags yet" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "How do tags work?" })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});

// ── Container (#1082) ────────────────────────────────────────────────

const ok = (data: unknown): Query => ({
  data,
  isLoading: false,
  isError: false,
  isSuccess: true,
  error: null,
  refetch: mockTagsRefetch,
});

const failed = (): Query => ({
  data: undefined,
  isLoading: false,
  isError: true,
  isSuccess: false,
  error: new Error("boom"),
  refetch: mockTagsRefetch,
});

const tagRow = (id: string, name: string, usage: Record<string, number>) => ({
  id,
  name,
  color: null,
  usage: {
    entity: 0,
    station: 0,
    pin: 0,
    connector_instance: 0,
    curated_view: 0,
    ...usage,
  },
});

const objectsPage = {
  objects: [
    { type: "station", id: "s1", name: "Finance Close" },
    { type: "curated_view", id: "v/1", name: "GL accounts" },
  ],
  total: 2,
  limit: 10,
  offset: 0,
};

/** The objects call made for `tagId`, most recent last. */
const objectsCalls = (tagId: string) =>
  mockObjects.mock.calls.filter(
    ([id, , options]) =>
      id === tagId &&
      (options as { enabled?: boolean } | undefined)?.enabled !== false
  );

describe("BrowseByTag (#1082)", () => {
  beforeEach(() => {
    mockTagsList.mockClear();
    mockObjects.mockClear();
    mockTagsRefetch.mockClear();
    mockTagsQuery = ok({
      entityTags: [
        tagRow("t1", "Finance", { station: 1, curated_view: 1 }),
        tagRow("t2", "Unused", {}),
      ],
      total: 2,
      limit: 24,
      offset: 0,
    });
    mockObjectsQuery = ok(objectsPage);
  });

  it("asks for the first 24 tags by name with usage, and shows summed counts", async () => {
    const { container } = render(<BrowseByTag />);
    expect(mockTagsList).toHaveBeenCalledWith(
      {
        include: "usage",
        sortBy: "name",
        sortOrder: "asc",
        limit: 24,
        offset: 0,
      },
      expect.anything()
    );
    const chips = within(screen.getByRole("list", { name: "Tags" }))
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(chips).toEqual(["Finance (2)", "Unused (0)"]);
    // Nothing selected: the objects read stays off.
    expect(objectsCalls("t1")).toHaveLength(0);
    await expectNoAxeViolations(container);
  });

  it("lists only the pressed tag's objects, linking each to its page", async () => {
    const user = userEvent.setup();
    const { container } = render(<BrowseByTag />);
    await user.click(screen.getByRole("button", { name: "Finance (2)" }));
    const [id, params] = objectsCalls("t1").at(-1)!;
    expect(id).toBe("t1");
    expect(params).toMatchObject({ offset: 0 });
    expect(params).not.toHaveProperty("search");
    expect(mockObjects.mock.calls.some(([id]) => id === "t2")).toBe(false);
    const links = within(
      screen.getByRole("list", { name: "Tagged Finance" })
    ).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual([
      "/stations/s1",
      "/views/v%2F1",
    ]);
    await expectNoAxeViolations(container);
  });

  // Smoke §4: objects renamed, deleted or tagged on other pages don't
  // invalidate tag keys, so both reads refetch on the dashboard rather than
  // reuse a cached copy still inside the stale window.
  it("refetches the chips on every visit and a tag's objects on every press", () => {
    render(<BrowseByTag />);
    expect(mockTagsList.mock.calls.at(-1)![1]).toMatchObject({
      refetchOnMount: "always",
    });
    // The objects query mounts disabled and a press only changes its key,
    // so refetchOnMount alone never fires: it must be stale at once.
    expect(mockObjects.mock.calls.at(-1)![2]).toMatchObject({ staleTime: 0 });
  });

  it("keeps the chips usable while the objects load", async () => {
    const user = userEvent.setup();
    mockObjectsQuery = { ...ok(undefined), isLoading: true, isSuccess: false };
    render(<BrowseByTag />);
    await user.click(screen.getByRole("button", { name: "Finance (2)" }));
    expect(
      screen.getByText("Loading items tagged Finance…")
    ).toBeInTheDocument();
    const unused = screen.getByRole("button", { name: "Unused (0)" });
    expect(unused).not.toHaveAttribute("aria-disabled", "true");
    await user.click(unused);
    expect(unused).toHaveAttribute("aria-pressed", "true");
  });

  it("sends the search, and starts the next tag without it", async () => {
    const user = userEvent.setup();
    render(<BrowseByTag />);
    await user.click(screen.getByRole("button", { name: "Finance (2)" }));
    await user.type(screen.getByRole("textbox", { name: /search/i }), "gl");
    await waitFor(() =>
      expect(objectsCalls("t1").at(-1)![1]).toMatchObject({ search: "gl" })
    );

    await user.click(screen.getByRole("button", { name: "Unused (0)" }));
    expect(screen.getByRole("textbox", { name: /search/i })).toHaveValue("");
    // Not even the first request for the new tag carries the old search,
    // though the cleared search commits only after the debounce.
    const t2 = objectsCalls("t2");
    expect(t2.length).toBeGreaterThan(0);
    for (const [, params] of t2) {
      expect(params).not.toHaveProperty("search");
      expect(params).toMatchObject({ offset: 0 });
    }
  });

  it("steps back to the last page when objects leave from under it", async () => {
    const user = userEvent.setup();
    mockObjectsQuery = ok({ ...objectsPage, total: 25 });
    const { rerender } = render(<BrowseByTag />);
    await user.click(screen.getByRole("button", { name: "Finance (2)" }));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    expect(objectsCalls("t1").at(-1)![1]).toMatchObject({ offset: 20 });

    // Six were untagged elsewhere: page three is now past the end.
    mockObjectsQuery = ok({ objects: [], total: 19, limit: 10, offset: 20 });
    rerender(<BrowseByTag />);
    await waitFor(() =>
      expect(objectsCalls("t1").at(-1)![1]).toMatchObject({ offset: 10 })
    );
  });

  it("keeps a page turned right after pressing a tag", async () => {
    const user = userEvent.setup();
    mockObjectsQuery = ok({ ...objectsPage, total: 25 });
    render(<BrowseByTag />);
    await user.click(screen.getByRole("button", { name: "Finance (2)" }));
    await user.click(screen.getByRole("button", { name: "Next page" }));
    // Past the search debounce: nothing returns the list to page one.
    await act(() => new Promise((resolve) => setTimeout(resolve, 400)));
    expect(objectsCalls("t1").at(-1)![1]).toMatchObject({ offset: 10 });
  });

  it("shows a failed objects read in the list, and the chips still work", async () => {
    const user = userEvent.setup();
    mockObjectsQuery = failed();
    render(<BrowseByTag />);
    await user.click(screen.getByRole("button", { name: "Finance (2)" }));
    expect(
      screen.getByText("Couldn't load the items tagged Finance.")
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Finance (2)" }));
    expect(
      screen.queryByText("Couldn't load the items tagged Finance.")
    ).not.toBeInTheDocument();
  });

  it("offers Retry when the tags can't load", async () => {
    const user = userEvent.setup();
    mockTagsQuery = failed();
    const { container } = render(<BrowseByTag />);
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(mockTagsRefetch).toHaveBeenCalled();
    await expectNoAxeViolations(container);
  });
});
