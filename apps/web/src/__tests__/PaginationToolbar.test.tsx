import { StrictMode } from "react";

import { jest } from "@jest/globals";
import {
  render,
  screen,
  renderHook,
  act,
  within,
  expectNoAxeViolations,
} from "./test-utils";
import userEvent from "@testing-library/user-event";
import {
  PaginationToolbar,
  usePagination,
  PaginationToolbarProps,
  FilterConfig,
  SortFieldConfig,
} from "../components/PaginationToolbar.component";

// --- Test Data ---

const selectFilter: FilterConfig = {
  type: "select",
  field: "category",
  label: "Category",
  options: [
    { label: "CRM", value: "crm" },
    { label: "Marketing", value: "marketing" },
  ],
};

const booleanFilter: FilterConfig = {
  type: "boolean",
  field: "isActive",
  label: "Active",
};

const numberFilter: FilterConfig = {
  type: "number",
  field: "minConnections",
  label: "Min Connections",
  min: 0,
  max: 100,
  placeholder: "e.g. 10",
};

const textFilter: FilterConfig = {
  type: "text",
  field: "tag",
  label: "Tag",
  placeholder: "Enter a tag",
};

const searchableSelectFilter: FilterConfig = {
  type: "searchable-select",
  field: "status",
  label: "Status",
  options: [
    { label: "Active", value: "active" },
    { label: "Inactive", value: "inactive" },
    { label: "Pending", value: "pending" },
  ],
};

const multiSelectFilter: FilterConfig = {
  type: "multi-select",
  field: "tagIds",
  label: "Tags",
  options: [
    { label: "Frontend", value: "tag-1" },
    { label: "Backend", value: "tag-2" },
    { label: "DevOps", value: "tag-3" },
  ],
};

const allFilters: FilterConfig[] = [
  selectFilter,
  booleanFilter,
  numberFilter,
  textFilter,
  searchableSelectFilter,
  multiSelectFilter,
];

const sortFields: SortFieldConfig[] = [
  { field: "created", label: "Date Created" },
  { field: "display", label: "Name" },
];

function makeProps(
  overrides: Partial<PaginationToolbarProps> = {}
): PaginationToolbarProps {
  return {
    search: "",
    onSearchChange: jest.fn(),
    filterConfigs: [],
    filters: {},
    onFilterValueChange: jest.fn(),
    onFilterChange: jest.fn(),
    activeFilterCount: 0,
    sortFields: [],
    sortBy: "created",
    onSortByChange: jest.fn(),
    sortOrder: "asc",
    onSortOrderChange: jest.fn(),
    offset: 0,
    limit: 20,
    limitOptions: [10, 20, 50, 100],
    onLimitChange: jest.fn(),
    total: 95,
    currentPage: 1,
    totalPages: 5,
    onFirst: jest.fn(),
    onPrev: jest.fn(),
    onNext: jest.fn(),
    onLast: jest.fn(),
    ...overrides,
  };
}

describe("usePagination", () => {
  describe("defaults", () => {
    it("should return default state", () => {
      const { result } = renderHook(() => usePagination());

      expect(result.current.search).toBe("");
      expect(result.current.filters).toEqual({});
      expect(result.current.sortBy).toBe("created");
      expect(result.current.sortOrder).toBe("asc");
      expect(result.current.offset).toBe(0);
      expect(result.current.limit).toBe(10);
      expect(result.current.total).toBe(0);
    });

    it("should respect custom defaults", () => {
      const { result } = renderHook(() =>
        usePagination({
          defaultSortBy: "name",
          defaultSortOrder: "desc",
          limit: 50,
        })
      );

      expect(result.current.sortBy).toBe("name");
      expect(result.current.sortOrder).toBe("desc");
      expect(result.current.limit).toBe(50);
    });
  });

  // #1059: an empty list shows its explainer unless the caller filtered it.
  // A filter still at its configured default isn't the caller filtering:
  // the Catalog's default `isActive` filter made an empty catalog read as
  // filtered, so it never showed the explainer.
  describe("isFiltered", () => {
    const withDefault: FilterConfig[] = [
      {
        type: "boolean",
        field: "isActive",
        label: "Active",
        defaultValue: ["true"],
      },
      {
        type: "multi-select",
        field: "status",
        label: "Status",
        options: [{ label: "Active", value: "active" }],
      },
    ];

    it("is false with no search and every filter at its default", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: withDefault })
      );
      expect(result.current.filters.isActive).toEqual(["true"]);
      expect(result.current.isFiltered).toBe(false);
    });

    it("is true once a filter moves off its default", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: withDefault })
      );
      act(() => result.current.setFilter("isActive", ["false"]));
      expect(result.current.isFiltered).toBe(true);
      act(() => result.current.setFilter("isActive", []));
      expect(result.current.isFiltered).toBe(true);
    });

    it("is true for a filter without a default once it has a value", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: withDefault })
      );
      act(() => result.current.setFilter("status", ["active"]));
      expect(result.current.isFiltered).toBe(true);
    });

    it("is true while the search has text", () => {
      const { result } = renderHook(() => usePagination());
      act(() => result.current.setSearch("acme"));
      expect(result.current.isFiltered).toBe(true);
    });
  });

  describe("search", () => {
    // #433 made the search debounced: the input updates immediately, the
    // query waits for typing to settle. These two assert the same behaviour
    // as before, once the debounce has elapsed.
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    it("should update search and reset offset", () => {
      const { result } = renderHook(() => usePagination());

      act(() => result.current.setOffset(40));
      expect(result.current.offset).toBe(40);

      act(() => result.current.setSearch("test"));
      expect(result.current.search).toBe("test");

      act(() => jest.advanceTimersByTime(300));
      expect(result.current.offset).toBe(0);
    });

    it("should include search in queryParams when non-empty", () => {
      const { result } = renderHook(() => usePagination());

      expect(result.current.queryParams.search).toBeUndefined();

      act(() => result.current.setSearch("hello"));
      act(() => jest.advanceTimersByTime(300));
      expect(result.current.queryParams.search).toBe("hello");
    });
  });

  describe("filters", () => {
    it("should set filter values and reset offset", () => {
      const { result } = renderHook(() => usePagination());

      act(() => result.current.setOffset(20));
      act(() => result.current.setFilter("category", ["crm", "marketing"]));

      expect(result.current.filters.category).toEqual(["crm", "marketing"]);
      expect(result.current.offset).toBe(0);
    });

    it("should set single filter value for boolean/number/text", () => {
      const { result } = renderHook(() => usePagination());

      act(() => result.current.setFilterValue("isActive", "true"));
      expect(result.current.filters.isActive).toEqual(["true"]);

      act(() => result.current.setFilterValue("isActive", ""));
      expect(result.current.filters.isActive).toEqual([]);
    });
  });

  describe("queryParams", () => {
    it("should include base pagination params", () => {
      const { result } = renderHook(() => usePagination());

      expect(result.current.queryParams).toEqual({
        limit: 10,
        offset: 0,
        sortBy: "created",
        sortOrder: "asc",
      });
    });

    it("should include select filter as string", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: [selectFilter] })
      );

      act(() => result.current.setFilterValue("category", "crm"));
      expect(result.current.queryParams.category).toBe("crm");
    });

    it("should convert boolean filter to actual boolean", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: [booleanFilter] })
      );

      act(() => result.current.setFilterValue("isActive", "true"));
      expect(result.current.queryParams.isActive).toBe(true);
    });

    it("should convert number filter to actual number", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: [numberFilter] })
      );

      act(() => result.current.setFilterValue("minConnections", "42"));
      expect(result.current.queryParams.minConnections).toBe(42);
    });

    it("should include text filter as string", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: [textFilter] })
      );

      act(() => result.current.setFilterValue("tag", "enterprise"));
      expect(result.current.queryParams.tag).toBe("enterprise");
    });

    it("should include searchable-select filter as string", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: [searchableSelectFilter] })
      );

      act(() => result.current.setFilterValue("status", "active"));
      expect(result.current.queryParams.status).toBe("active");
    });

    it("should serialize multi-select filter as comma-separated string", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: [multiSelectFilter] })
      );

      act(() => result.current.setFilter("tagIds", ["tag-1", "tag-2"]));
      expect(result.current.queryParams.tagIds).toBe("tag-1,tag-2");
    });

    it("should skip empty filter arrays", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: [booleanFilter] })
      );

      act(() => result.current.setFilterValue("isActive", ""));
      expect(result.current.queryParams).not.toHaveProperty("isActive");
    });
  });

  describe("sorting", () => {
    it("should update sortBy", () => {
      const { result } = renderHook(() => usePagination());

      act(() => result.current.setSortBy("name"));
      expect(result.current.sortBy).toBe("name");
    });

    it("should update sortOrder", () => {
      const { result } = renderHook(() => usePagination());

      act(() => result.current.setSortOrder("desc"));
      expect(result.current.sortOrder).toBe("desc");
    });

    it("should toggle sortOrder", () => {
      const { result } = renderHook(() => usePagination());

      expect(result.current.sortOrder).toBe("asc");
      act(() => result.current.toggleSortOrder());
      expect(result.current.sortOrder).toBe("desc");
      act(() => result.current.toggleSortOrder());
      expect(result.current.sortOrder).toBe("asc");
    });
  });

  describe("pagination navigation", () => {
    it("should compute currentPage and totalPages from toolbarProps", () => {
      const { result } = renderHook(() => usePagination({ limit: 10 }));

      act(() => result.current.setTotal(95));

      expect(result.current.toolbarProps.currentPage).toBe(1);
      expect(result.current.toolbarProps.totalPages).toBe(10);
    });

    it("should advance offset on next page via toolbarProps.onNext", () => {
      const { result } = renderHook(() => usePagination({ limit: 10 }));

      act(() => result.current.setTotal(50));
      act(() => result.current.toolbarProps.onNext());

      expect(result.current.offset).toBe(10);
      expect(result.current.toolbarProps.currentPage).toBe(2);
    });

    it("should go to previous page via toolbarProps.onPrev", () => {
      const { result } = renderHook(() => usePagination({ limit: 10 }));

      act(() => result.current.setTotal(50));
      act(() => result.current.setOffset(20));
      act(() => result.current.toolbarProps.onPrev());

      expect(result.current.offset).toBe(10);
    });

    it("should go to first page via toolbarProps.onFirst", () => {
      const { result } = renderHook(() => usePagination({ limit: 10 }));

      act(() => result.current.setTotal(50));
      act(() => result.current.setOffset(30));
      act(() => result.current.toolbarProps.onFirst());

      expect(result.current.offset).toBe(0);
    });

    it("should go to last page via toolbarProps.onLast", () => {
      const { result } = renderHook(() => usePagination({ limit: 10 }));

      act(() => result.current.setTotal(50));
      act(() => result.current.toolbarProps.onLast());

      expect(result.current.offset).toBe(40);
    });

    it("should not go below 0 on prev", () => {
      const { result } = renderHook(() => usePagination({ limit: 10 }));

      act(() => result.current.setTotal(50));
      act(() => result.current.toolbarProps.onPrev());

      expect(result.current.offset).toBe(0);
    });

    it("should not exceed last page on next", () => {
      const { result } = renderHook(() => usePagination({ limit: 10 }));

      act(() => result.current.setTotal(50));
      act(() => result.current.setOffset(40));
      act(() => result.current.toolbarProps.onNext());

      expect(result.current.offset).toBe(40);
    });
  });

  describe("limit", () => {
    it("should update limit and reset offset", () => {
      const { result } = renderHook(() => usePagination());

      act(() => result.current.setOffset(40));
      act(() => result.current.setLimit(50));

      expect(result.current.limit).toBe(50);
      expect(result.current.offset).toBe(0);
    });
  });

  describe("activeFilterCount", () => {
    it("should count active filter values", () => {
      const { result } = renderHook(() => usePagination());

      act(() => result.current.setFilterValue("category", "crm"));
      act(() => result.current.setFilterValue("isActive", "true"));

      expect(result.current.toolbarProps.activeFilterCount).toBe(2);
    });
  });

  describe("toolbarProps", () => {
    it("should pass through filter and sort configs", () => {
      const { result } = renderHook(() =>
        usePagination({ filters: allFilters, sortFields })
      );

      expect(result.current.toolbarProps.filterConfigs).toBe(allFilters);
      expect(result.current.toolbarProps.sortFields).toBe(sortFields);
    });

    it("should pass limitOptions", () => {
      const { result } = renderHook(() =>
        usePagination({ limitOptions: [5, 25] })
      );

      expect(result.current.toolbarProps.limitOptions).toEqual([5, 25]);
    });
  });
});

describe("PaginationToolbar", () => {
  // #794: changes made through the toolbar are spoken once they settle.
  describe("result announcements", () => {
    afterEach(() => jest.useRealTimers());

    it("holds an empty status from mount, and says nothing on arrival", () => {
      jest.useFakeTimers();
      render(<PaginationToolbar {...makeProps()} />);
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      expect(screen.getByRole("status")).toBeEmptyDOMElement();
    });

    it("announces the count after a search settles", async () => {
      jest.useFakeTimers();
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(
        <PaginationToolbar {...makeProps({ total: 12, totalPages: 1 })} />
      );
      await user.type(screen.getByRole("textbox", { name: "Search" }), "ac");
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(screen.getByRole("status")).toHaveTextContent("12 results");
    });

    it("announces the page after paging", async () => {
      jest.useFakeTimers();
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      render(
        <PaginationToolbar {...makeProps({ currentPage: 2, totalPages: 5 })} />
      );
      await user.click(screen.getByRole("button", { name: "Next page" }));
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(screen.getByRole("status")).toHaveTextContent(
        "95 results, page 2 of 5"
      );
    });
  });

  describe("search", () => {
    // #988: autoFocus here took focus from the page h1 the route announcer
    // had just focused (#797), on every list page.
    it("doesn't take focus when it renders", () => {
      render(<PaginationToolbar {...makeProps()} />);
      expect(document.body).toHaveFocus();
    });

    it('names the search field "Search" by default (#988)', () => {
      render(<PaginationToolbar {...makeProps()} />);
      expect(
        screen.getByRole("textbox", { name: "Search" })
      ).toBeInTheDocument();
    });

    it("names the search field from a custom placeholder (#988)", () => {
      render(
        <PaginationToolbar
          {...makeProps({ searchPlaceholder: "Search text columns" })}
        />
      );
      expect(
        screen.getByRole("textbox", { name: "Search text columns" })
      ).toBeInTheDocument();
    });

    it("should render search input", () => {
      render(<PaginationToolbar {...makeProps()} />);
      expect(screen.getByPlaceholderText("Search...")).toBeInTheDocument();
    });

    it("should display search value", () => {
      render(<PaginationToolbar {...makeProps({ search: "hello" })} />);
      expect(screen.getByPlaceholderText("Search...")).toHaveValue("hello");
    });

    it("should call onSearchChange on input", async () => {
      const onSearchChange = jest.fn();
      const user = userEvent.setup();
      render(<PaginationToolbar {...makeProps({ onSearchChange })} />);

      await user.type(screen.getByPlaceholderText("Search..."), "a");
      expect(onSearchChange).toHaveBeenCalledWith("a");
    });

    it("should show clear button when search has value", () => {
      render(<PaginationToolbar {...makeProps({ search: "test" })} />);
      const input = screen.getByPlaceholderText("Search...");
      const container = input.closest(".MuiTextField-root")!;
      expect(
        within(container as HTMLElement).getByTestId("CloseIcon")
      ).toBeInTheDocument();
    });

    it("should not show clear button when search is empty", () => {
      render(<PaginationToolbar {...makeProps({ search: "" })} />);
      expect(screen.queryByTestId("CloseIcon")).not.toBeInTheDocument();
    });

    it("should call onSearchChange with empty string when clear is clicked", async () => {
      const onSearchChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ search: "test", onSearchChange })} />
      );

      const closeIcon = screen.getByTestId("CloseIcon");
      await user.click(closeIcon);
      expect(onSearchChange).toHaveBeenCalledWith("");
    });
  });

  describe("filter button", () => {
    it("should not render filter button when no filterConfigs", () => {
      render(<PaginationToolbar {...makeProps({ filterConfigs: [] })} />);
      expect(screen.queryByText("Filter")).not.toBeInTheDocument();
    });

    it("should render filter button when filterConfigs provided", () => {
      render(
        <PaginationToolbar {...makeProps({ filterConfigs: [selectFilter] })} />
      );
      expect(screen.getByText("Filter")).toBeInTheDocument();
    });

    it("should open filter popover on click", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ filterConfigs: [selectFilter] })} />
      );

      await user.click(screen.getByText("Filter"));
      expect(screen.getByText("Category")).toBeInTheDocument();
      expect(screen.getByText("CRM")).toBeInTheDocument();
      expect(screen.getByText("Marketing")).toBeInTheDocument();
    });

    it("should call onFilterValueChange when select option clicked", async () => {
      const onFilterValueChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ filterConfigs: [selectFilter], onFilterValueChange })}
        />
      );

      await user.click(screen.getByText("Filter"));
      await user.click(screen.getByText("CRM"));
      expect(onFilterValueChange).toHaveBeenCalledWith("category", "crm");
    });

    it("should render boolean filter as switch", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ filterConfigs: [booleanFilter] })} />
      );

      await user.click(screen.getByText("Filter"));
      expect(screen.getByText("No")).toBeInTheDocument();
    });

    it("should call onFilterValueChange for boolean toggle", async () => {
      const onFilterValueChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [booleanFilter],
            onFilterValueChange,
          })}
        />
      );

      await user.click(screen.getByText("Filter"));
      await user.click(screen.getByText("No"));
      expect(onFilterValueChange).toHaveBeenCalledWith("isActive", "true");
    });

    it("should render number filter input", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ filterConfigs: [numberFilter] })} />
      );

      await user.click(screen.getByText("Filter"));
      expect(screen.getByPlaceholderText("e.g. 10")).toBeInTheDocument();
    });

    it("should render text filter input", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ filterConfigs: [textFilter] })} />
      );

      await user.click(screen.getByText("Filter"));
      expect(screen.getByPlaceholderText("Enter a tag")).toBeInTheDocument();
    });

    it("should render multi-select filter in popover", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ filterConfigs: [multiSelectFilter] })}
        />
      );

      await user.click(screen.getByText("Filter"));
      expect(screen.getByText("Tags")).toBeInTheDocument();
      expect(screen.getByPlaceholderText("Select tags...")).toBeInTheDocument();
    });

    it("should call onFilterChange when multi-select option selected", async () => {
      const onFilterChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [multiSelectFilter],
            onFilterChange,
          })}
        />
      );

      await user.click(screen.getByText("Filter"));
      const searchInput = screen.getByPlaceholderText("Select tags...");
      await user.click(searchInput);
      await user.click(screen.getByText("Frontend"));
      expect(onFilterChange).toHaveBeenCalledWith("tagIds", ["tag-1"]);
    });

    it("should render searchable-select filter in popover", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ filterConfigs: [searchableSelectFilter] })}
        />
      );

      await user.click(screen.getByText("Filter"));
      expect(screen.getByText("Status")).toBeInTheDocument();
      expect(
        screen.getByPlaceholderText("Select status...")
      ).toBeInTheDocument();
    });

    it("should call onFilterValueChange when searchable-select option selected", async () => {
      const onFilterValueChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [searchableSelectFilter],
            onFilterValueChange,
          })}
        />
      );

      await user.click(screen.getByText("Filter"));
      await user.click(screen.getByRole("combobox"));
      await user.click(screen.getByText("Active"));
      expect(onFilterValueChange).toHaveBeenCalledWith("status", "active");
    });

    it("should call onFilterValueChange for text input", async () => {
      const onFilterValueChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ filterConfigs: [textFilter], onFilterValueChange })}
        />
      );

      await user.click(screen.getByText("Filter"));
      await user.type(screen.getByPlaceholderText("Enter a tag"), "x");
      expect(onFilterValueChange).toHaveBeenCalledWith("tag", "x");
    });
  });

  describe("active filter chips", () => {
    it("should render select filter chips", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [selectFilter],
            filters: { category: ["crm"] },
          })}
        />
      );
      expect(screen.getByText("Category: CRM")).toBeInTheDocument();
    });

    it("should render boolean filter chip", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [booleanFilter],
            filters: { isActive: ["true"] },
          })}
        />
      );
      expect(screen.getByText("Active: Yes")).toBeInTheDocument();
    });

    it("should render number filter chip", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [numberFilter],
            filters: { minConnections: ["42"] },
          })}
        />
      );
      expect(screen.getByText("Min Connections: 42")).toBeInTheDocument();
    });

    it("should render text filter chip", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [textFilter],
            filters: { tag: ["enterprise"] },
          })}
        />
      );
      expect(screen.getByText("Tag: enterprise")).toBeInTheDocument();
    });

    it("should render searchable-select filter chip with option label", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [searchableSelectFilter],
            filters: { status: ["active"] },
          })}
        />
      );
      expect(screen.getByText("Status: Active")).toBeInTheDocument();
    });

    it("should render searchable-select filter chip with labelMap value", () => {
      const asyncSearchableFilter: FilterConfig = {
        type: "searchable-select",
        field: "ownerId",
        label: "Owner",
        onSearch: jest.fn(() => Promise.resolve([])),
        labelMap: { "user-1": "Alice" },
      };
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [asyncSearchableFilter],
            filters: { ownerId: ["user-1"] },
          })}
        />
      );
      expect(screen.getByText("Owner: Alice")).toBeInTheDocument();
    });

    it("should clear searchable-select chip on delete", async () => {
      const onFilterValueChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [searchableSelectFilter],
            filters: { status: ["active"] },
            onFilterValueChange,
          })}
        />
      );

      const chip = screen.getByText("Status: Active").closest(".MuiChip-root")!;
      const deleteBtn = within(chip as HTMLElement).getByTestId("CancelIcon");
      await user.click(deleteBtn);
      expect(onFilterValueChange).toHaveBeenCalledWith("status", "");
    });

    it("should render one chip per multi-select value", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [multiSelectFilter],
            filters: { tagIds: ["tag-1", "tag-2"] },
            activeFilterCount: 2,
          })}
        />
      );
      expect(screen.getByText("Tags: Frontend")).toBeInTheDocument();
      expect(screen.getByText("Tags: Backend")).toBeInTheDocument();
    });

    it("should remove only the deleted value from multi-select chip", async () => {
      const onFilterChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [multiSelectFilter],
            filters: { tagIds: ["tag-1", "tag-2"] },
            activeFilterCount: 2,
            onFilterChange,
          })}
        />
      );

      const chip = screen.getByText("Tags: Frontend").closest(".MuiChip-root")!;
      const deleteBtn = within(chip as HTMLElement).getByTestId("CancelIcon");
      await user.click(deleteBtn);
      expect(onFilterChange).toHaveBeenCalledWith("tagIds", ["tag-2"]);
    });

    it("should not render chips for empty filter arrays", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [booleanFilter],
            filters: { isActive: [] },
          })}
        />
      );
      expect(screen.queryByText(/Active:/)).not.toBeInTheDocument();
    });
  });

  describe("sort button", () => {
    it("should not render sort button when no sortFields", () => {
      render(<PaginationToolbar {...makeProps({ sortFields: [] })} />);
      expect(screen.queryByText("Sort")).not.toBeInTheDocument();
    });

    it("should render sort button when sortFields provided", () => {
      render(<PaginationToolbar {...makeProps({ sortFields })} />);
      expect(screen.getByText("Sort")).toBeInTheDocument();
    });

    it("should open sort popover with fields and direction", async () => {
      const user = userEvent.setup();
      render(<PaginationToolbar {...makeProps({ sortFields })} />);

      await user.click(screen.getByText("Sort"));
      expect(screen.getByText("Date Created")).toBeInTheDocument();
      expect(screen.getByText("Name")).toBeInTheDocument();
      expect(screen.getByText("Asc")).toBeInTheDocument();
      expect(screen.getByText("Desc")).toBeInTheDocument();
    });

    it("should call onSortByChange when a sort field is selected", async () => {
      const onSortByChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ sortFields, onSortByChange })} />
      );

      await user.click(screen.getByText("Sort"));
      await user.click(screen.getByText("Name"));
      expect(onSortByChange).toHaveBeenCalledWith("display");
    });

    it("should call onSortOrderChange when direction chip is clicked", async () => {
      const onSortOrderChange = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ sortFields, onSortOrderChange })} />
      );

      await user.click(screen.getByText("Sort"));
      await user.click(screen.getByText("Desc"));
      expect(onSortOrderChange).toHaveBeenCalledWith("desc");
    });
  });

  // #794: every toolbar control's role, state and name are complete.
  describe("control states and names", () => {
    it("exposes each popover button's state and the dialog it controls", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ sortFields, filterConfigs: [selectFilter] })}
        />
      );
      const filter = screen.getByRole("button", { name: "Filter" });
      expect(filter).toHaveAttribute("aria-haspopup", "dialog");
      expect(filter).toHaveAttribute("aria-expanded", "false");
      await user.click(filter);
      expect(filter).toHaveAttribute("aria-expanded", "true");
      const dialog = screen.getByRole("dialog", { name: "Filters" });
      expect(filter).toHaveAttribute("aria-controls", dialog.id);
      await user.keyboard("{Escape}");

      const sort = screen.getByRole("button", { name: "Sort" });
      expect(sort).toHaveAttribute("aria-haspopup", "dialog");
      await user.click(sort);
      expect(sort).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("dialog", { name: "Sort" }).id).toBe(
        sort.getAttribute("aria-controls")
      );
    });

    it("puts the active filter count in the Filter button's name", () => {
      render(
        <PaginationToolbar
          {...makeProps({
            filterConfigs: [selectFilter],
            activeFilterCount: 2,
          })}
        />
      );
      expect(
        screen.getByRole("button", { name: "Filter, 2 active" })
      ).toBeInTheDocument();
    });

    it("names the sort-by group and exposes the direction as pressed buttons", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ sortFields, sortOrder: "desc" })} />
      );
      await user.click(screen.getByRole("button", { name: "Sort" }));
      expect(
        screen.getByRole("radiogroup", { name: "Sort by" })
      ).toBeInTheDocument();
      const direction = screen.getByRole("group", { name: "Sort direction" });
      expect(
        within(direction).getByRole("button", { name: "Descending" })
      ).toHaveAttribute("aria-pressed", "true");
      expect(
        within(direction).getByRole("button", { name: "Ascending" })
      ).toHaveAttribute("aria-pressed", "false");
    });

    it("names each filter's option group by its label", async () => {
      const user = userEvent.setup();
      render(
        <PaginationToolbar {...makeProps({ filterConfigs: [selectFilter] })} />
      );
      await user.click(screen.getByRole("button", { name: "Filter" }));
      expect(
        screen.getByRole("radiogroup", { name: "Category" })
      ).toBeInTheDocument();
    });

    it("has no axe violations with the sort popover open", async () => {
      const user = userEvent.setup();
      render(<PaginationToolbar {...makeProps({ sortFields })} />);
      await user.click(screen.getByRole("button", { name: "Sort" }));
      await expectNoAxeViolations(screen.getByRole("dialog", { name: "Sort" }));
    });
  });

  describe("pagination controls", () => {
    it("should display current page and total", () => {
      render(
        <PaginationToolbar
          {...makeProps({ currentPage: 3, totalPages: 5, total: 95 })}
        />
      );
      expect(screen.getByText("3 of 5 (95)")).toBeInTheDocument();
    });

    it("should disable first and prev buttons on first page", () => {
      render(
        <PaginationToolbar {...makeProps({ currentPage: 1, totalPages: 5 })} />
      );

      const firstBtn = screen.getByTestId("FirstPageIcon").closest("button")!;
      const prevBtn = screen.getByTestId("ChevronLeftIcon").closest("button")!;
      expect(firstBtn).toBeDisabled();
      expect(prevBtn).toBeDisabled();
    });

    it("should disable next and last buttons on last page", () => {
      render(
        <PaginationToolbar {...makeProps({ currentPage: 5, totalPages: 5 })} />
      );

      const nextBtn = screen.getByTestId("ChevronRightIcon").closest("button")!;
      const lastBtn = screen.getByTestId("LastPageIcon").closest("button")!;
      expect(nextBtn).toBeDisabled();
      expect(lastBtn).toBeDisabled();
    });

    it("should enable all buttons on middle page", () => {
      render(
        <PaginationToolbar {...makeProps({ currentPage: 3, totalPages: 5 })} />
      );

      const firstBtn = screen.getByTestId("FirstPageIcon").closest("button")!;
      const prevBtn = screen.getByTestId("ChevronLeftIcon").closest("button")!;
      const nextBtn = screen.getByTestId("ChevronRightIcon").closest("button")!;
      const lastBtn = screen.getByTestId("LastPageIcon").closest("button")!;
      expect(firstBtn).not.toBeDisabled();
      expect(prevBtn).not.toBeDisabled();
      expect(nextBtn).not.toBeDisabled();
      expect(lastBtn).not.toBeDisabled();
    });

    it("should call onFirst when first button is clicked", async () => {
      const onFirst = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ currentPage: 3, totalPages: 5, onFirst })}
        />
      );

      await user.click(screen.getByTestId("FirstPageIcon").closest("button")!);
      expect(onFirst).toHaveBeenCalledTimes(1);
    });

    it("should call onPrev when prev button is clicked", async () => {
      const onPrev = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ currentPage: 3, totalPages: 5, onPrev })}
        />
      );

      await user.click(
        screen.getByTestId("ChevronLeftIcon").closest("button")!
      );
      expect(onPrev).toHaveBeenCalledTimes(1);
    });

    it("should call onNext when next button is clicked", async () => {
      const onNext = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ currentPage: 3, totalPages: 5, onNext })}
        />
      );

      await user.click(
        screen.getByTestId("ChevronRightIcon").closest("button")!
      );
      expect(onNext).toHaveBeenCalledTimes(1);
    });

    it("should call onLast when last button is clicked", async () => {
      const onLast = jest.fn();
      const user = userEvent.setup();
      render(
        <PaginationToolbar
          {...makeProps({ currentPage: 3, totalPages: 5, onLast })}
        />
      );

      await user.click(screen.getByTestId("LastPageIcon").closest("button")!);
      expect(onLast).toHaveBeenCalledTimes(1);
    });
  });

  describe("snapshot", () => {
    it("should match snapshot with all features", () => {
      const { container } = render(
        <PaginationToolbar
          {...makeProps({
            search: "test",
            filterConfigs: allFilters,
            filters: { category: ["crm"], isActive: ["true"] },
            activeFilterCount: 2,
            sortFields,
            currentPage: 2,
            totalPages: 5,
            total: 95,
          })}
        />
      );
      expect(container.firstChild).toMatchSnapshot();
    });

    it("#649: shows a custom search placeholder when given one", () => {
      render(
        <PaginationToolbar
          {...makeProps({ searchPlaceholder: "Search text columns" })}
        />
      );
      expect(
        screen.getByPlaceholderText("Search text columns")
      ).toBeInTheDocument();
    });
  });
});

// =============================================================================
// #433 — debounced search + keyset mode
// =============================================================================

describe("usePagination — debounced search (#433)", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("updates the input immediately but the query only after the delay", () => {
    // The input must stay responsive; it is the *query* that waits. Before
    // this, every keystroke fired a full-scan list request — typing a
    // 6-character term queued six multi-second queries against a pool of 10.
    const { result } = renderHook(() => usePagination());

    act(() => result.current.setSearch("bos"));
    expect(result.current.search).toBe("bos");
    expect(result.current.queryParams.search).toBeUndefined();

    act(() => jest.advanceTimersByTime(300));
    expect(result.current.queryParams.search).toBe("bos");
  });

  it("collapses rapid keystrokes into a single query change", () => {
    const { result } = renderHook(() => usePagination());

    for (const term of ["b", "bo", "bos", "bost", "bosto", "boston"]) {
      act(() => {
        result.current.setSearch(term);
        jest.advanceTimersByTime(50);
      });
      // Still nothing committed — each keystroke restarted the timer.
      expect(result.current.queryParams.search).toBeUndefined();
    }

    act(() => jest.advanceTimersByTime(300));
    expect(result.current.queryParams.search).toBe("boston");
  });

  it("resets to the first page when the search commits, not per keystroke", () => {
    const { result } = renderHook(() => usePagination());

    act(() => result.current.setOffset(40));
    act(() => result.current.setSearch("test"));
    // Resetting the offset before the term commits would refetch page 1 of
    // the *previous* search — a wasted request per keystroke.
    expect(result.current.offset).toBe(40);

    act(() => jest.advanceTimersByTime(300));
    expect(result.current.offset).toBe(0);
  });

  it("honours a custom debounce interval", () => {
    const { result } = renderHook(() =>
      usePagination({ searchDebounceMs: 1000 })
    );

    act(() => result.current.setSearch("x"));
    act(() => jest.advanceTimersByTime(500));
    expect(result.current.queryParams.search).toBeUndefined();

    act(() => jest.advanceTimersByTime(500));
    expect(result.current.queryParams.search).toBe("x");
  });

  it("commits synchronously when the debounce is disabled", () => {
    const { result } = renderHook(() => usePagination({ searchDebounceMs: 0 }));

    act(() => result.current.setSearch("now"));
    expect(result.current.queryParams.search).toBe("now");
  });
});

describe("usePagination — offset mode is unchanged (#433)", () => {
  // The regression guard for the 14 consumers that did not opt into keyset.
  it("emits offset and never a cursor by default", () => {
    const { result } = renderHook(() => usePagination());

    expect(result.current.queryParams.offset).toBe(0);
    expect(result.current.queryParams.cursor).toBeUndefined();

    act(() => result.current.setOffset(20));
    expect(result.current.queryParams.offset).toBe(20);
    expect(result.current.queryParams.cursor).toBeUndefined();
  });

  it("still paginates by offset through the toolbar handlers", () => {
    const { result } = renderHook(() => usePagination({ limit: 10 }));
    act(() => result.current.setTotal(35));

    act(() => result.current.toolbarProps.onNext());
    expect(result.current.offset).toBe(10);
    expect(result.current.toolbarProps.currentPage).toBe(2);

    act(() => result.current.toolbarProps.onLast());
    expect(result.current.offset).toBe(30);
  });
});

describe("usePagination — keyset mode (#433)", () => {
  const setup = (total = 35, limit = 10) => {
    const view = renderHook(() => usePagination({ mode: "keyset", limit }));
    act(() => view.result.current.setTotal(total));
    return view;
  };

  it("emits a cursor instead of an offset", () => {
    const { result } = setup();

    expect(result.current.queryParams.offset).toBeUndefined();
    expect(result.current.queryParams.cursor).toBeUndefined(); // page 1

    act(() => result.current.setNextCursor("cur-1"));
    act(() => result.current.toolbarProps.onNext());

    expect(result.current.queryParams.cursor).toBe("cur-1");
    expect(result.current.queryParams.offset).toBeUndefined();
  });

  it("counts pages forward and back across a cursor walk", () => {
    const { result } = setup();

    act(() => result.current.setNextCursor("cur-1"));
    act(() => result.current.toolbarProps.onNext());
    expect(result.current.toolbarProps.currentPage).toBe(2);

    act(() => result.current.setNextCursor("cur-2"));
    act(() => result.current.toolbarProps.onNext());
    expect(result.current.toolbarProps.currentPage).toBe(3);
    expect(result.current.queryParams.cursor).toBe("cur-2");
  });

  it("returns to the exact previous page by popping the cursor stack", () => {
    const { result } = setup();

    act(() => result.current.setNextCursor("cur-1"));
    act(() => result.current.toolbarProps.onNext());
    act(() => result.current.setNextCursor("cur-2"));
    act(() => result.current.toolbarProps.onNext());

    act(() => result.current.toolbarProps.onPrev());
    expect(result.current.toolbarProps.currentPage).toBe(2);
    expect(result.current.queryParams.cursor).toBe("cur-1");

    act(() => result.current.toolbarProps.onPrev());
    expect(result.current.toolbarProps.currentPage).toBe(1);
    expect(result.current.queryParams.cursor).toBeUndefined();
  });

  // #1495: StrictMode runs state updaters twice, so a page change made inside
  // one counted double and the label drifted from the rows.
  describe("under StrictMode", () => {
    const setupStrict = () => {
      const view = renderHook(
        () => usePagination({ mode: "keyset", limit: 10 }),
        { wrapper: StrictMode }
      );
      act(() => view.result.current.setTotal(35));
      const position = () => ({
        page: view.result.current.toolbarProps.currentPage,
        cursor: view.result.current.queryParams.cursor,
      });
      const follow = (cursor: string, press: "onNext" | "onPrev") => {
        act(() => view.result.current.setNextCursor(cursor));
        act(() => view.result.current.toolbarProps[press]());
      };
      return { ...view, position, follow };
    };

    it("steps back one page at a time to page 1", () => {
      const { result, position, follow } = setupStrict();
      follow("cur-1", "onNext");
      follow("cur-2", "onNext");
      follow("cur-3", "onNext");
      expect(position()).toEqual({ page: 4, cursor: "cur-3" });

      const seen = [1, 2, 3].map(() => {
        act(() => result.current.toolbarProps.onPrev());
        return position();
      });

      expect(seen).toEqual([
        { page: 3, cursor: "cur-2" },
        { page: 2, cursor: "cur-1" },
        { page: 1, cursor: undefined },
      ]);
    });

    it("steps forward one page at a time back to the last page", () => {
      const { result, position, follow } = setupStrict();
      act(() => result.current.toolbarProps.onLast());
      follow("inv-1", "onPrev");
      follow("inv-2", "onPrev");
      expect(position()).toEqual({ page: 2, cursor: "inv-2" });

      const seen = [1, 2].map(() => {
        act(() => result.current.toolbarProps.onNext());
        return position();
      });

      expect(seen).toEqual([
        { page: 3, cursor: "inv-1" },
        { page: 4, cursor: undefined },
      ]);
    });
  });

  it("clears the walk when jumping to the first page", () => {
    const { result } = setup();

    act(() => result.current.setNextCursor("cur-1"));
    act(() => result.current.toolbarProps.onNext());
    act(() => result.current.toolbarProps.onFirst());

    expect(result.current.toolbarProps.currentPage).toBe(1);
    expect(result.current.queryParams.cursor).toBeUndefined();
  });

  it("serves the last page by inverting the sort rather than seeking to it", () => {
    // The Last button is one click to the deepest offset in the table — the
    // 39s measurement on app-dev. Inverting the sort makes it page one.
    const { result } = setup(35, 10);

    act(() => result.current.toolbarProps.onLast());

    expect(result.current.toolbarProps.currentPage).toBe(4);
    expect(result.current.queryParams.cursor).toBeUndefined();
    // #649: the sort is kept and the server walks its exact mirror. Flipping
    // sortOrder kept NULLs last, so a nullable sort showed the wrong rows.
    expect(result.current.queryParams.sortOrder).toBe("asc");
    expect(result.current.queryParams.reverse).toBe("true");
    // 35 rows, 10 per page → the last page holds 5. Asking for exactly that
    // many keeps the server's nextCursor anchored on the right row.
    expect(result.current.queryParams.limit).toBe(5);
  });

  it("reverses the inverted page back into display order", () => {
    const { result } = setup(35, 10);

    expect(result.current.transformPage([1, 2, 3])).toEqual([1, 2, 3]);

    act(() => result.current.toolbarProps.onLast());
    expect(result.current.transformPage([35, 34, 33, 32, 31])).toEqual([
      31, 32, 33, 34, 35,
    ]);
  });

  it("walks backward from the last page and keeps page numbers right", () => {
    const { result } = setup(35, 10);

    act(() => result.current.toolbarProps.onLast());
    expect(result.current.toolbarProps.currentPage).toBe(4);

    act(() => result.current.setNextCursor("inv-1"));
    act(() => result.current.toolbarProps.onPrev());

    expect(result.current.toolbarProps.currentPage).toBe(3);
    expect(result.current.queryParams.cursor).toBe("inv-1");
    expect(result.current.queryParams.sortOrder).toBe("asc");
    expect(result.current.queryParams.reverse).toBe("true"); // still inverted
    expect(result.current.queryParams.limit).toBe(10); // full page now
  });

  it("leaves the inverted walk when returning to the first page", () => {
    const { result } = setup(35, 10);

    act(() => result.current.toolbarProps.onLast());
    act(() => result.current.toolbarProps.onFirst());

    expect(result.current.toolbarProps.currentPage).toBe(1);
    expect(result.current.queryParams.sortOrder).toBe("asc");
    expect(result.current.queryParams.reverse).toBeUndefined();
    expect(result.current.queryParams.limit).toBe(10);
    expect(result.current.transformPage([1, 2, 3])).toEqual([1, 2, 3]);
  });

  it("keeps the total and page count reading exactly as before", () => {
    const { result } = setup(35, 10);

    expect(result.current.total).toBe(35);
    expect(result.current.toolbarProps.totalPages).toBe(4);
  });

  it.each([
    [
      "sort field",
      (r: ReturnType<typeof usePagination>) => r.setSortBy("name"),
    ],
    [
      "sort order",
      (r: ReturnType<typeof usePagination>) => r.setSortOrder("desc"),
    ],
    ["page size", (r: ReturnType<typeof usePagination>) => r.setLimit(25)],
    [
      "filter",
      (r: ReturnType<typeof usePagination>) => r.setFilter("status", ["open"]),
    ],
  ])("restarts the walk when the %s changes", (_label, mutate) => {
    const { result } = setup();

    act(() => result.current.setNextCursor("cur-1"));
    act(() => result.current.toolbarProps.onNext());
    expect(result.current.toolbarProps.currentPage).toBe(2);

    act(() => mutate(result.current));

    // A cursor names a position in one ordering; carrying it across a change
    // would be meaningless. The server would fail open to page 1 anyway, so
    // the page counter has to follow.
    expect(result.current.toolbarProps.currentPage).toBe(1);
    expect(result.current.queryParams.cursor).toBeUndefined();
  });
});

describe("PaginationToolbar — toolbar toggles (#1072)", () => {
  const quick: FilterConfig = {
    type: "boolean",
    field: "starred",
    label: "Starred only",
    placement: "toolbar",
  };

  it("renders the toggle in the toolbar, not in the Filter popover", async () => {
    const user = userEvent.setup();
    render(
      <PaginationToolbar
        {...makeProps({ filterConfigs: [quick, selectFilter] })}
      />
    );
    const toggle = screen.getByRole("button", { name: "Starred only" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");

    await user.click(screen.getByRole("button", { name: "Filter" }));
    const dialog = screen.getByRole("dialog", { name: "Filters" });
    expect(within(dialog).queryByText("Starred only")).not.toBeInTheDocument();
    expect(within(dialog).getByText("Category")).toBeInTheDocument();
  });

  it("leads a toggle with its icon, keeping the label as its name", () => {
    render(
      <PaginationToolbar
        {...makeProps({
          filterConfigs: [
            { ...quick, icon: <span data-testid="quick-icon" aria-hidden /> },
          ],
        })}
      />
    );
    const toggle = screen.getByRole("button", { name: "Starred only" });
    expect(within(toggle).getByTestId("quick-icon")).toBeInTheDocument();
  });

  it("hides the Filter button when every filter is a toolbar toggle", () => {
    render(<PaginationToolbar {...makeProps({ filterConfigs: [quick] })} />);
    expect(
      screen.queryByRole("button", { name: /^Filter/ })
    ).not.toBeInTheDocument();
  });

  it("sets true when pressed and clears (never false) when unpressed", async () => {
    const user = userEvent.setup();
    const onFilterValueChange = jest.fn();
    const { rerender } = render(
      <PaginationToolbar
        {...makeProps({ filterConfigs: [quick], onFilterValueChange })}
      />
    );
    await user.click(screen.getByRole("button", { name: "Starred only" }));
    expect(onFilterValueChange).toHaveBeenLastCalledWith("starred", "true");

    rerender(
      <PaginationToolbar
        {...makeProps({
          filterConfigs: [quick],
          filters: { starred: ["true"] },
          onFilterValueChange,
        })}
      />
    );
    // The active chip is a button too; the toggle is the pressed one.
    const pressed = screen.getByRole("button", {
      name: "Starred only",
      pressed: true,
    });
    expect(pressed).toHaveAttribute("aria-pressed", "true");
    await user.click(pressed);
    expect(onFilterValueChange).toHaveBeenLastCalledWith("starred", "");
    expect(onFilterValueChange).not.toHaveBeenCalledWith("starred", "false");
  });

  it("shows an active chip named by its label, whose delete clears it", async () => {
    const user = userEvent.setup();
    const onFilterValueChange = jest.fn();
    render(
      <PaginationToolbar
        {...makeProps({
          filterConfigs: [quick],
          filters: { starred: ["true"] },
          onFilterValueChange,
        })}
      />
    );
    const chip = screen.getByText("Starred only", {
      selector: ".MuiChip-label",
    });
    expect(chip).toBeInTheDocument();
    expect(screen.queryByText("Starred only: Yes")).not.toBeInTheDocument();
    const deleteIcon = chip.parentElement!.querySelector(
      ".MuiChip-deleteIcon"
    )!;
    await user.click(deleteIcon);
    expect(onFilterValueChange).toHaveBeenCalledWith("starred", "");
  });

  it("leaves the popover badge to the popover's own filters", () => {
    render(
      <PaginationToolbar
        {...makeProps({
          filterConfigs: [quick, selectFilter],
          filters: { starred: ["true"], category: ["crm"] },
          activeFilterCount: 2,
        })}
      />
    );
    expect(
      screen.getByRole("button", { name: "Filter, 1 active" })
    ).toBeInTheDocument();
  });

  it("announces the results after a toggle", async () => {
    jest.useFakeTimers();
    try {
      const user = userEvent.setup({
        advanceTimers: jest.advanceTimersByTime,
      });
      render(
        <PaginationToolbar
          {...makeProps({ filterConfigs: [quick], total: 3, totalPages: 1 })}
        />
      );
      await user.click(screen.getByRole("button", { name: "Starred only" }));
      act(() => {
        jest.advanceTimersByTime(1000);
      });
      expect(screen.getByRole("status")).toHaveTextContent("3 results");
    } finally {
      jest.useRealTimers();
    }
  });

  it("counts as filtering and round-trips through usePagination", () => {
    const { result } = renderHook(() => usePagination({ filters: [quick] }));
    expect(result.current.isFiltered).toBe(false);
    act(() =>
      result.current.toolbarProps.onFilterValueChange("starred", "true")
    );
    expect(result.current.isFiltered).toBe(true);
    expect(result.current.queryParams).toMatchObject({ starred: true });
    act(() => result.current.toolbarProps.onFilterValueChange("starred", ""));
    expect(result.current.isFiltered).toBe(false);
    expect(result.current.queryParams).not.toHaveProperty("starred");
  });

  it("reports a toggle as the only filter only when nothing else narrows", () => {
    const tags: FilterConfig = {
      type: "multi-select",
      field: "tagIds",
      label: "Tags",
      options: [{ label: "Q4", value: "q4" }],
    };
    const preset: FilterConfig = {
      type: "boolean",
      field: "isActive",
      label: "Active",
      defaultValue: ["true"],
    };
    const { result } = renderHook(() =>
      usePagination({ filters: [quick, tags, preset] })
    );
    expect(result.current.isOnlyFilter("starred")).toBe(false);
    act(() =>
      result.current.toolbarProps.onFilterValueChange("starred", "true")
    );
    // A filter still at its default isn't narrowing.
    expect(result.current.isOnlyFilter("starred")).toBe(true);
    act(() => result.current.setFilter("tagIds", ["q4"]));
    expect(result.current.isOnlyFilter("starred")).toBe(false);
    act(() => result.current.setFilter("tagIds", []));
    act(() =>
      result.current.setAdvancedFilters({
        combinator: "and",
        conditions: [{ field: "name", operator: "eq", value: "x" }],
      } as never)
    );
    expect(result.current.isOnlyFilter("starred")).toBe(false);
  });

  it("has no axe violations, pressed or not", async () => {
    const { container, rerender } = render(
      <PaginationToolbar {...makeProps({ filterConfigs: [quick] })} />
    );
    await expectNoAxeViolations(container);
    rerender(
      <PaginationToolbar
        {...makeProps({
          filterConfigs: [quick],
          filters: { starred: ["true"] },
        })}
      />
    );
    await expectNoAxeViolations(container);
  });
});

describe("usePagination — incomplete filter dates (#1398)", () => {
  const due = (value: string | string[]) =>
    ({
      combinator: "and",
      conditions: [{ field: "due", operator: "gt", value }],
    }) as never;
  const decode = (encoded: unknown) =>
    JSON.parse(Buffer.from(String(encoded), "base64").toString("utf8"));

  const columnDefinitions = [
    { key: "due", normalizedKey: "due", label: "Due", type: "date" },
  ] as never;

  it("keeps applying the last valid filter while a date is incomplete", () => {
    const onPersist = jest.fn();
    const { result } = renderHook(() =>
      usePagination({ onPersist, columnDefinitions })
    );
    act(() => result.current.setAdvancedFilters(due("2025-01-15")));
    const applied = result.current.queryParams.filters;
    onPersist.mockClear();
    act(() => result.current.setAdvancedFilters(due("invalid")));
    // The builder shows what's being typed; the request doesn't change.
    expect(result.current.advancedFilters).toEqual(due("invalid"));
    expect(result.current.queryParams.filters).toBe(applied);
    expect(decode(applied).conditions[0].value).toBe("2025-01-15");
    expect(onPersist).not.toHaveBeenCalled();
  });

  // #1398 smoke: picking a date column sent its empty value, a 500.
  it("doesn't apply a date condition that has no value yet", () => {
    const { result } = renderHook(() => usePagination({ columnDefinitions }));
    act(() => result.current.setAdvancedFilters(due("2025-01-15")));
    const applied = result.current.queryParams.filters;
    act(() => result.current.setAdvancedFilters(due("")));
    expect(result.current.advancedFilters).toEqual(due(""));
    expect(result.current.queryParams.filters).toBe(applied);
    act(() => result.current.setAdvancedFilters(due(["2025-01-01", ""])));
    expect(result.current.queryParams.filters).toBe(applied);
  });

  // #1398 review: only a date column's "invalid" is an incomplete date.
  it("applies the word invalid on a text column", () => {
    const { result } = renderHook(() =>
      usePagination({
        columnDefinitions: [
          { key: "name", normalizedKey: "name", label: "Name", type: "string" },
        ] as never,
      })
    );
    const byName = {
      combinator: "and",
      conditions: [{ field: "name", operator: "eq", value: "invalid" }],
    } as never;
    act(() => result.current.setAdvancedFilters(byName));
    expect(decode(result.current.queryParams.filters).conditions[0].value).toBe(
      "invalid"
    );
  });

  it("applies the next valid edit", () => {
    const { result } = renderHook(() => usePagination({ columnDefinitions }));
    act(() => result.current.setAdvancedFilters(due("invalid")));
    expect(result.current.queryParams.filters).toBeUndefined();
    act(() => result.current.setAdvancedFilters(due("2025-02-01")));
    expect(decode(result.current.queryParams.filters).conditions[0].value).toBe(
      "2025-02-01"
    );
  });

  it("seeds both the shown and the applied filter from restored state", () => {
    const { result } = renderHook(() =>
      usePagination({
        initialValue: {
          search: "",
          filters: {},
          sortBy: "created",
          sortOrder: "asc",
          limit: 20,
          advancedFilters: due("2025-01-15"),
        },
      })
    );
    expect(result.current.advancedFilters).toEqual(due("2025-01-15"));
    expect(decode(result.current.queryParams.filters).conditions[0].value).toBe(
      "2025-01-15"
    );
  });

  it("clears both", () => {
    const { result } = renderHook(() => usePagination({ columnDefinitions }));
    act(() => result.current.setAdvancedFilters(due("2025-01-15")));
    act(() => result.current.setAdvancedFilters(due("invalid")));
    act(() => result.current.clearAdvancedFilters());
    expect(result.current.advancedFilters.conditions).toEqual([]);
    expect(result.current.queryParams.filters).toBeUndefined();
  });
});

describe("PaginationToolbar — advanced filter dates (#1398)", () => {
  // #1398 adversarial: the chips showed a held-back incomplete date as
  // "invalid" while the list applied the last valid one.
  it("names the applied filter in its chips, not the builder's draft", () => {
    render(
      <PaginationToolbar
        {...makeProps({
          advancedFilters: {
            combinator: "and",
            conditions: [{ field: "due", operator: "gt", value: "invalid" }],
          },
          appliedAdvancedFilters: {
            combinator: "and",
            conditions: [{ field: "due", operator: "gt", value: "2025-01-15" }],
          },
          onAdvancedFiltersChange: jest.fn(),
          advancedFilterConditionCount: 1,
        })}
      />
    );
    expect(screen.getByText("due > 2025-01-15")).toBeInTheDocument();
    expect(screen.queryByText(/invalid/)).not.toBeInTheDocument();
  });

  it("closes only the calendar on Escape, never the filter popover", async () => {
    const user = userEvent.setup();
    render(
      <PaginationToolbar
        {...makeProps({
          advancedFilters: {
            combinator: "and",
            conditions: [{ field: "due", operator: "gt", value: "2025-01-15" }],
          },
          onAdvancedFiltersChange: jest.fn(),
          advancedFilterConditionCount: 1,
          columnDefinitions: [
            {
              key: "due",
              normalizedKey: "due",
              label: "Due",
              type: "date",
              required: false,
              enumValues: null,
              defaultValue: null,
              validationPattern: null,
              canonicalFormat: null,
              format: null,
            },
          ],
        })}
      />
    );
    await user.click(screen.getByRole("button", { name: /Advanced Filters/ }));
    await user.click(
      await screen.findByRole("button", { name: /Choose date/ })
    );
    await screen.findByRole("grid");
    await user.keyboard("{Escape}");
    await screen.findByRole("dialog", { name: "Advanced filters" });
    expect(screen.queryByRole("grid")).not.toBeInTheDocument();
    expect(
      screen.getByRole("dialog", { name: "Advanced filters" })
    ).toBeInTheDocument();
  });
});
