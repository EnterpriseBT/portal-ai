import React from "react";
import {
  render,
  screen,
  waitFor,
  act,
  fireEvent,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { jest } from "@jest/globals";
import { SearchableSelect } from "../../ui/searchable-select/SearchableSelect";
import { AsyncSearchableSelect } from "../../ui/searchable-select/AsyncSearchableSelect";
import { InfiniteScrollSelect } from "../../ui/searchable-select/InfiniteScrollSelect";
import type {
  FetchPageParams,
  SelectOption,
} from "../../ui/searchable-select/types";
import { expectNoAxeViolations } from "../axe.util";

const OPTIONS: SelectOption[] = [
  { value: "apple", label: "Apple" },
  { value: "banana", label: "Banana" },
  { value: "cherry", label: "Cherry" },
  { value: "date", label: "Date" },
  { value: "elderberry", label: "Elderberry" },
];

// ── SearchableSelect (synchronous) ────────────────────────────────────────────

describe("SearchableSelect", () => {
  it("renders with the provided options", async () => {
    render(
      <SearchableSelect
        label="Fruit"
        options={OPTIONS}
        value={null}
        onChange={() => {}}
      />
    );

    await userEvent.click(screen.getByRole("combobox"));
    expect(screen.getByText("Apple")).toBeInTheDocument();
    expect(screen.getByText("Banana")).toBeInTheDocument();
    expect(screen.getByText("Cherry")).toBeInTheDocument();
  });

  it("filters options when the user types", async () => {
    render(
      <SearchableSelect
        label="Fruit"
        options={OPTIONS}
        value={null}
        onChange={() => {}}
      />
    );

    const input = screen.getByRole("combobox");
    await userEvent.type(input, "an");

    expect(screen.getByText("Banana")).toBeInTheDocument();
    expect(screen.queryByText("Apple")).not.toBeInTheDocument();
  });

  it("calls onChange with the option value when an option is selected", async () => {
    const handleChange = jest.fn();
    render(
      <SearchableSelect
        label="Fruit"
        options={OPTIONS}
        value={null}
        onChange={handleChange}
      />
    );

    await userEvent.click(screen.getByRole("combobox"));
    await userEvent.click(screen.getByText("Cherry"));

    expect(handleChange).toHaveBeenCalledWith("cherry");
  });

  it("calls onChange(null) when the selection is cleared", async () => {
    const handleChange = jest.fn();
    render(
      <SearchableSelect
        label="Fruit"
        options={OPTIONS}
        value="apple"
        onChange={handleChange}
      />
    );

    const clearButton = screen.getByTitle("Clear");
    await userEvent.click(clearButton);

    expect(handleChange).toHaveBeenCalledWith(null);
  });
});

// ── AsyncSearchableSelect (search-on-type) ────────────────────────────────────

describe("AsyncSearchableSelect", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.runOnlyPendingTimers();
    jest.useRealTimers();
  });

  it("calls onSearch('') on mount to load initial options", async () => {
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue(OPTIONS);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={onSearch}
        />
      );
    });

    expect(onSearch).toHaveBeenCalledWith("");
  });

  it("debounces search after user types (does not fire synchronously)", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={onSearch}
          debounceMs={300}
        />
      );
    });

    const initialCallCount = onSearch.mock.calls.length; // from mount
    const input = screen.getByRole("combobox");
    await user.type(input, "ban");

    // Debounce not yet elapsed — no additional onSearch call
    expect(onSearch).toHaveBeenCalledTimes(initialCallCount);
  });

  it("calls onSearch with query after debounce delay", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([{ value: "banana", label: "Banana" }]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={onSearch}
          debounceMs={300}
        />
      );
    });

    const input = screen.getByRole("combobox");
    await user.type(input, "ban");

    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => {
      expect(onSearch).toHaveBeenCalledWith("ban");
    });
  });

  it("replaces options with each new search result", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    let callCount = 0;
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockImplementation(async () => {
        callCount++;
        // First call is initial load, second is "b", third is "c"
        if (callCount <= 2) return [{ value: "banana", label: "Banana" }];
        return [{ value: "cherry", label: "Cherry" }];
      });

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={onSearch}
          debounceMs={300}
        />
      );
    });

    const input = screen.getByRole("combobox");

    // First user search
    await user.type(input, "b");
    act(() => {
      jest.advanceTimersByTime(300);
    });
    await waitFor(() => expect(screen.getByText("Banana")).toBeInTheDocument());

    await user.clear(input);
    await user.type(input, "c");
    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => {
      expect(screen.queryByText("Banana")).not.toBeInTheDocument();
      expect(screen.getByText("Cherry")).toBeInTheDocument();
    });
  });

  it("shows a loading indicator while the search is in-flight", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    let resolveSearch!: (options: SelectOption[]) => void;
    let callCount = 0;
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockImplementation(() => {
        callCount++;
        if (callCount === 1) return Promise.resolve([]); // initial load resolves fast
        return new Promise<SelectOption[]>((resolve) => {
          resolveSearch = resolve;
        });
      });

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={onSearch}
          debounceMs={300}
        />
      );
    });

    const input = screen.getByRole("combobox");
    await user.type(input, "ban");
    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => expect(onSearch).toHaveBeenCalledWith("ban"));

    expect(screen.getByRole("progressbar")).toBeInTheDocument();

    await act(async () => {
      resolveSearch([{ value: "banana", label: "Banana" }]);
    });
  });

  it("retains search text in input after results are loaded", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([{ value: "banana", label: "Banana" }]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={onSearch}
          debounceMs={300}
        />
      );
    });

    const input = screen.getByRole("combobox");
    await user.type(input, "ban");
    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => expect(screen.getByText("Banana")).toBeInTheDocument());

    // Input must show the search text, not the option label
    expect(input).toHaveValue("ban");
  });

  it("displays selected value as a Chip above the input when value is set", async () => {
    const loadSelectedOption = jest
      .fn<() => Promise<SelectOption | null>>()
      .mockResolvedValue({ value: "banana", label: "Banana" });
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="banana"
          onChange={() => {}}
          onSearch={onSearch}
          loadSelectedOption={loadSelectedOption}
        />
      );
    });

    expect(screen.getByText("Banana")).toBeInTheDocument();
    // Input should be empty (search query), not showing the selected label
    expect(screen.getByRole("combobox")).toHaveValue("");
  });

  it("clears selection when Chip delete icon is clicked", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const onChange = jest.fn();
    const loadSelectedOption = jest
      .fn<() => Promise<SelectOption | null>>()
      .mockResolvedValue({ value: "banana", label: "Banana" });
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="banana"
          onChange={onChange}
          onSearch={onSearch}
          loadSelectedOption={loadSelectedOption}
        />
      );
    });

    // Click the chip's delete button (MUI Chip renders a button with role)
    const chip = screen.getByText("Banana").closest(".MuiChip-root")!;
    const deleteButton = chip.querySelector(".MuiChip-deleteIcon")!;
    await user.click(deleteButton);

    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("calls loadSelectedOption on mount when value is set", async () => {
    const loadSelectedOption = jest
      .fn<() => Promise<SelectOption | null>>()
      .mockResolvedValue({ value: "id-123", label: "Loaded by ID" });
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="id-123"
          onChange={() => {}}
          onSearch={onSearch}
          loadSelectedOption={loadSelectedOption}
        />
      );
    });

    expect(loadSelectedOption).toHaveBeenCalledWith("id-123");
    expect(screen.getByText("Loaded by ID")).toBeInTheDocument();
  });

  it("retains loaded option label after debounce fires on mount", async () => {
    let resolveLoad!: (opt: SelectOption) => void;
    const loadSelectedOption = jest
      .fn<() => Promise<SelectOption | null>>()
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveLoad = resolve;
          })
      );
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([{ value: "common-1", label: "Common One" }]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Column"
          value="slow-id"
          onChange={() => {}}
          onSearch={onSearch}
          loadSelectedOption={loadSelectedOption}
          debounceMs={200}
        />
      );
    });

    // loadSelectedOption is in-flight; advance past debounce delay
    act(() => {
      jest.advanceTimersByTime(200);
    });

    // Now resolve loadSelectedOption after the debounce window
    await act(async () => {
      resolveLoad({ value: "slow-id", label: "Slow Column" });
    });

    // Chip should show the resolved label, not the raw ID
    await waitFor(() => {
      expect(screen.getByText("Slow Column")).toBeInTheDocument();
    });
  });

  it("preserves selected option label after a subsequent search replaces options", async () => {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    const loadSelectedOption = jest
      .fn<() => Promise<SelectOption | null>>()
      .mockResolvedValue({ value: "rare-id", label: "Rare Array Column" });
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([
        { value: "common-1", label: "Common One" },
        { value: "common-2", label: "Common Two" },
      ]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Column"
          value="rare-id"
          onChange={() => {}}
          onSearch={onSearch}
          loadSelectedOption={loadSelectedOption}
          debounceMs={300}
        />
      );
    });

    // Selected option label should be visible in chip after mount
    const chipLabel = () => {
      const labels = document.querySelectorAll(".MuiChip-label");
      return Array.from(labels).find(
        (el) => el.textContent === "Rare Array Column"
      );
    };
    expect(chipLabel()).toBeTruthy();

    // Type a search that returns results NOT including the selected option
    const input = screen.getByRole("combobox");
    await user.type(input, "common");
    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => expect(onSearch).toHaveBeenCalledWith("common"));

    // The chip should still show the resolved label, not the raw ID
    await waitFor(() => expect(chipLabel()).toBeTruthy());
  });

  it("does not call loadSelectedOption when value is null", async () => {
    const loadSelectedOption = jest
      .fn<() => Promise<SelectOption | null>>()
      .mockResolvedValue(null);
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([]);

    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={onSearch}
          loadSelectedOption={loadSelectedOption}
        />
      );
    });

    expect(loadSelectedOption).not.toHaveBeenCalled();
    // Should have called default onSearch('') instead
    expect(onSearch).toHaveBeenCalledWith("");
  });

  /**
   * A rejected search used to surface as an unhandled rejection while the
   * component kept rendering its previous options — so a failed search was
   * indistinguishable from an empty one. Options are now cleared on every
   * rejection, and `onSearchError` lets the owner say why.
   */
  describe("search failure", () => {
    async function renderAndFailSearch(
      onSearchError?: (error: unknown) => void
    ) {
      const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
      const boom = new Error("no drive");
      let callCount = 0;
      const onSearch = jest
        .fn<() => Promise<SelectOption[]>>()
        .mockImplementation(async () => {
          callCount++;
          // Mount load succeeds so there ARE stale options to clear.
          if (callCount === 1) return [{ value: "banana", label: "Banana" }];
          throw boom;
        });

      await act(async () => {
        render(
          <AsyncSearchableSelect
            label="Fruit"
            value={null}
            onChange={() => {}}
            onSearch={onSearch}
            debounceMs={300}
            {...(onSearchError ? { onSearchError } : {})}
          />
        );
      });

      const input = screen.getByRole("combobox");
      await user.type(input, "b");
      await act(async () => {
        jest.advanceTimersByTime(300);
      });
      return { boom, onSearch };
    }

    it("calls onSearchError once with the rejection", async () => {
      const onSearchError = jest.fn();
      const { boom } = await renderAndFailSearch(
        onSearchError as (error: unknown) => void
      );
      expect(onSearchError).toHaveBeenCalledTimes(1);
      expect(onSearchError).toHaveBeenCalledWith(boom);
    });

    it("clears stale options so a failed search never reads as results", async () => {
      await renderAndFailSearch(jest.fn() as (error: unknown) => void);
      expect(screen.queryByText("Banana")).not.toBeInTheDocument();
    });

    it("clears the loading state on rejection", async () => {
      await renderAndFailSearch(jest.fn() as (error: unknown) => void);
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    });

    it("swallows the rejection when no onSearchError is given, still clearing options", async () => {
      // No callback passed: a missing error channel must never break the
      // feature that raised it.
      await expect(renderAndFailSearch()).resolves.toBeDefined();
      expect(screen.queryByText("Banana")).not.toBeInTheDocument();
    });

    it("reports a rejected initial onSearch('')", async () => {
      const onSearchError = jest.fn();
      const onSearch = jest
        .fn<() => Promise<SelectOption[]>>()
        .mockRejectedValue(new Error("boom"));

      await act(async () => {
        render(
          <AsyncSearchableSelect
            label="Fruit"
            value={null}
            onChange={() => {}}
            onSearch={onSearch}
            onSearchError={onSearchError as (error: unknown) => void}
          />
        );
      });

      expect(onSearchError).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    });

    it("reports a rejected loadSelectedOption", async () => {
      const onSearchError = jest.fn();
      const loadSelectedOption = jest
        .fn<() => Promise<SelectOption | null>>()
        .mockRejectedValue(new Error("boom"));

      await act(async () => {
        render(
          <AsyncSearchableSelect
            label="Fruit"
            value="banana"
            onChange={() => {}}
            onSearch={jest
              .fn<() => Promise<SelectOption[]>>()
              .mockResolvedValue([])}
            loadSelectedOption={loadSelectedOption}
            onSearchError={onSearchError as (error: unknown) => void}
          />
        );
      });

      expect(onSearchError).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    });
  });
});

// ── InfiniteScrollSelect (search + paginated scroll) ──────────────────────────

describe("InfiniteScrollSelect", () => {
  let observerCallback: IntersectionObserverCallback;
  let mockObserver: {
    observe: jest.Mock;
    disconnect: jest.Mock;
    unobserve: jest.Mock;
  };

  beforeEach(() => {
    mockObserver = {
      observe: jest.fn(),
      disconnect: jest.fn(),
      unobserve: jest.fn(),
    };

    globalThis.IntersectionObserver = jest.fn(
      (cb: IntersectionObserverCallback) => {
        observerCallback = cb;
        return mockObserver;
      }
    ) as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("calls fetchPage on open with page 0", async () => {
    const fetchPage = jest
      .fn<() => Promise<{ options: SelectOption[]; hasMore: boolean }>>()
      .mockResolvedValue({ options: OPTIONS, hasMore: false });

    render(
      <InfiniteScrollSelect
        label="Fruit"
        value={null}
        onChange={() => {}}
        fetchPage={fetchPage}
        pageSize={5}
      />
    );

    await userEvent.click(screen.getByRole("combobox"));

    await waitFor(() => {
      expect(fetchPage).toHaveBeenCalledWith({
        search: "",
        page: 0,
        pageSize: 5,
      });
    });
  });

  it("appends results when the scroll sentinel enters the viewport", async () => {
    const page0 = OPTIONS.slice(0, 3).map((o) => ({ ...o }));
    const page1 = OPTIONS.slice(3).map((o) => ({ ...o }));

    const fetchPage = jest
      .fn<() => Promise<{ options: SelectOption[]; hasMore: boolean }>>()
      .mockResolvedValueOnce({ options: page0, hasMore: true })
      .mockResolvedValueOnce({ options: page1, hasMore: false });

    render(
      <InfiniteScrollSelect
        label="Fruit"
        value={null}
        onChange={() => {}}
        fetchPage={fetchPage}
        pageSize={3}
      />
    );

    // Open dropdown — triggers page 0
    await userEvent.click(screen.getByRole("combobox"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));

    expect(screen.getByText("Apple")).toBeInTheDocument();

    // Simulate sentinel entering viewport to trigger page 1
    await act(async () => {
      observerCallback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        mockObserver as unknown as IntersectionObserver
      );
    });

    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
    expect(fetchPage).toHaveBeenLastCalledWith({
      search: "",
      page: 1,
      pageSize: 3,
    });
  });

  it("resets options and refetches on search input change", async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

    const fetchPage = jest
      .fn<() => Promise<{ options: SelectOption[]; hasMore: boolean }>>()
      .mockResolvedValue({
        options: [{ value: "apple", label: "Apple" }],
        hasMore: false,
      });

    render(
      <InfiniteScrollSelect
        label="Fruit"
        value={null}
        onChange={() => {}}
        fetchPage={fetchPage}
        pageSize={20}
        debounceMs={300}
      />
    );

    await user.click(screen.getByRole("combobox"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));

    const input = screen.getByRole("combobox");
    await user.type(input, "app");

    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
    expect(fetchPage).toHaveBeenLastCalledWith({
      search: "app",
      page: 0,
      pageSize: 20,
    });

    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
  });

  it("retains input value after search results are loaded", async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

    const fetchPage = jest
      .fn<() => Promise<{ options: SelectOption[]; hasMore: boolean }>>()
      .mockResolvedValue({
        options: [{ value: "apple", label: "Apple" }],
        hasMore: false,
      });

    render(
      <InfiniteScrollSelect
        label="Fruit"
        value={null}
        onChange={() => {}}
        fetchPage={fetchPage}
        pageSize={20}
        debounceMs={300}
      />
    );

    await user.click(screen.getByRole("combobox"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));

    const input = screen.getByRole("combobox");
    await user.type(input, "app");
    act(() => {
      jest.advanceTimersByTime(300);
    });

    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByText("Apple")).toBeInTheDocument());

    // Input must not be reset by MUI's internal "reset" event when options load
    expect(input).toHaveValue("app");

    act(() => {
      jest.runOnlyPendingTimers();
    });
    jest.useRealTimers();
  });

  it("does not fetch the next page when hasMore is false", async () => {
    const fetchPage = jest
      .fn<() => Promise<{ options: SelectOption[]; hasMore: boolean }>>()
      .mockResolvedValue({ options: OPTIONS, hasMore: false });

    render(
      <InfiniteScrollSelect
        label="Fruit"
        value={null}
        onChange={() => {}}
        fetchPage={fetchPage}
        pageSize={5}
      />
    );

    await userEvent.click(screen.getByRole("combobox"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));

    // Simulate sentinel intersection — hasMore is false, so no additional fetch
    await act(async () => {
      observerCallback(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        mockObserver as unknown as IntersectionObserver
      );
    });

    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  // #1464: callers pass an inline fetchPage, so every parent render brings a
  // new function. A failed load must not retry on its own across renders.
  it("doesn't retry a failed load on re-render; reopening tries once more", async () => {
    const attempts = jest.fn();
    const failing = () => async (params: unknown) => {
      attempts(params);
      throw new Error("network down");
    };
    const renderSelect = () => (
      <InfiniteScrollSelect
        label="Fruit"
        value={null}
        onChange={() => {}}
        fetchPage={failing()}
        debounceMs={10}
      />
    );

    const { rerender } = render(renderSelect());
    await userEvent.click(screen.getByRole("combobox"));
    await waitFor(() => expect(attempts).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 3; i++) {
      rerender(renderSelect());
      await act(async () => {
        await new Promise((r) => setTimeout(r, 30));
      });
    }
    expect(attempts).toHaveBeenCalledTimes(1);

    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("combobox"));
    await waitFor(() => expect(attempts).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(attempts).toHaveBeenCalledTimes(2);
  });

  it("recovers on reopen after the first load fails", async () => {
    const fetchPage = jest
      .fn<
        (
          params: FetchPageParams
        ) => Promise<{ options: SelectOption[]; hasMore: boolean }>
      >()
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValue({ options: OPTIONS, hasMore: false });

    render(
      <InfiniteScrollSelect
        label="Fruit"
        value={null}
        onChange={() => {}}
        fetchPage={(params) => fetchPage(params)}
        debounceMs={10}
      />
    );

    await userEvent.click(screen.getByRole("combobox"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(1));
    expect(screen.queryByText("Apple")).not.toBeInTheDocument();

    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("combobox"));
    expect(await screen.findByText("Apple")).toBeInTheDocument();
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });
});

// ── #793: the selection and loading reach assistive tech ─────────────────────

describe("AsyncSearchableSelect accessibility (#793)", () => {
  const renderSelected = async (props: { required?: boolean } = {}) => {
    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="banana"
          onChange={() => {}}
          onSearch={async () => OPTIONS}
          loadSelectedOption={async () => OPTIONS[1] ?? null}
          {...props}
        />
      );
    });
    await screen.findByText("Banana");
  };

  it("describes the combobox with its current selection", async () => {
    await renderSelected();
    expect(
      screen.getByRole("combobox", { name: "Fruit" })
    ).toHaveAccessibleDescription("Selected: Banana");
  });

  it("keeps the helper text in the description", async () => {
    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="banana"
          helperText="Pick one"
          onChange={() => {}}
          onSearch={async () => OPTIONS}
          loadSelectedOption={async () => OPTIONS[1] ?? null}
        />
      );
    });
    await screen.findByText("Banana");
    expect(
      screen.getByRole("combobox", { name: "Fruit" })
    ).toHaveAccessibleDescription("Selected: Banana Pick one");
  });

  it("is required while nothing is selected", async () => {
    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          required
          onChange={() => {}}
          onSearch={async () => OPTIONS}
        />
      );
    });
    expect(screen.getByRole("combobox", { name: /Fruit/ })).toBeRequired();
  });

  it("removes the selection from its chip with Delete, which it describes", async () => {
    const onChange = jest.fn();
    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="banana"
          onChange={onChange}
          onSearch={async () => OPTIONS}
          loadSelectedOption={async () => OPTIONS[1] ?? null}
        />
      );
    });
    const chip = await screen.findByRole("button", { name: "Banana" });
    expect(chip).toHaveAccessibleDescription(
      "Press Backspace or Delete to remove"
    );
    await act(async () => {
      fireEvent.click(chip);
    });
    // A click on the chip itself doesn't clear it.
    expect(onChange).not.toHaveBeenCalled();
    chip.focus();
    await act(async () => {
      fireEvent.keyDown(chip, { key: "Delete" });
      fireEvent.keyUp(chip, { key: "Delete" });
    });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("moves focus to the field when its chip is removed, keeping the consumer's inputRef", async () => {
    const inputRef = React.createRef<HTMLInputElement>();
    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="banana"
          onChange={() => {}}
          onSearch={async () => OPTIONS}
          loadSelectedOption={async () => OPTIONS[1] ?? null}
          inputRef={inputRef}
        />
      );
    });
    const chip = await screen.findByRole("button", { name: "Banana" });
    chip.focus();
    await act(async () => {
      fireEvent.keyDown(chip, { key: "Backspace" });
      fireEvent.keyUp(chip, { key: "Backspace" });
    });
    const combobox = screen.getByRole("combobox", { name: "Fruit" });
    expect(screen.queryByRole("button", { name: "Banana" })).toBeNull();
    expect(combobox).toHaveFocus();
    expect(inputRef.current).toBe(combobox);
  });

  it("stays required with a selection (the asterisk doesn't flicker)", async () => {
    await renderSelected({ required: true });
    expect(screen.getByRole("combobox", { name: /Fruit/ })).toBeRequired();
  });

  it("announces loading in the open list", async () => {
    await act(async () => {
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value={null}
          onChange={() => {}}
          onSearch={() => new Promise<SelectOption[]>(() => {})}
        />
      );
    });
    await act(async () => {
      fireEvent.mouseDown(screen.getByRole("combobox", { name: "Fruit" }));
    });
    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
  });

  it("has no axe violations with a selection", async () => {
    const { container } = await act(async () =>
      render(
        <AsyncSearchableSelect
          label="Fruit"
          value="banana"
          onChange={() => {}}
          onSearch={async () => OPTIONS}
          loadSelectedOption={async () => OPTIONS[1] ?? null}
        />
      )
    );
    await screen.findByText("Banana");
    await expectNoAxeViolations(container);
  });
});

describe("AsyncSearchableSelect option icons (#1115)", () => {
  it("leads each option, and the picked value's chip, with its icon", async () => {
    const user = userEvent.setup();
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([
        {
          value: "finance",
          label: "Finance",
          icon: <span data-testid="icon-finance" />,
        },
        { value: "ops", label: "Ops" },
      ]);
    render(
      <AsyncSearchableSelect
        label="Tag"
        value={null}
        onChange={() => {}}
        onSearch={onSearch}
      />
    );
    await user.click(screen.getByRole("combobox"));
    const option = await screen.findByRole("option", { name: "Finance" });
    expect(option).toContainElement(screen.getByTestId("icon-finance"));
    expect(screen.getByRole("option", { name: "Ops" })).toBeInTheDocument();
    await expectNoAxeViolations(document.body);

    await user.click(option);
    expect(screen.getByTestId("icon-finance")).toBeInTheDocument();
  });
});

describe("AsyncSearchableSelect non-element icons (#1115)", () => {
  it("picks an option whose icon is text, leaving its chip without one", async () => {
    const user = userEvent.setup();
    const onSearch = jest
      .fn<() => Promise<SelectOption[]>>()
      .mockResolvedValue([{ value: "star", label: "Starred", icon: "★" }]);
    render(
      <AsyncSearchableSelect
        label="Pick"
        value={null}
        onChange={() => {}}
        onSearch={onSearch}
      />
    );
    await user.click(screen.getByRole("combobox"));
    await user.click(await screen.findByRole("option", { name: "★ Starred" }));
    const chip = screen
      .getByText("Starred", { selector: ".MuiChip-label" })
      .closest(".MuiChip-root") as HTMLElement;
    expect(chip.querySelector(".MuiChip-icon")).toBeNull();
  });
});

// MUI keys an option by its label unless told otherwise, so two equal labels
// shared a React key: React logged it, and could drop or duplicate one.
describe("options with the same label (#986)", () => {
  const SAME_LABEL: SelectOption[] = [
    { value: "region", label: "Enum" },
    { value: "segment", label: "Enum" },
  ];
  let consoleError: jest.SpiedFunction<typeof console.error>;
  const realObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    globalThis.IntersectionObserver = jest.fn(() => ({
      observe: jest.fn(),
      disconnect: jest.fn(),
      unobserve: jest.fn(),
    })) as unknown as typeof IntersectionObserver;
  });

  afterEach(() => {
    consoleError.mockRestore();
    globalThis.IntersectionObserver = realObserver;
  });

  const duplicateKeyErrors = () =>
    consoleError.mock.calls.filter((args) =>
      args.some((a) => String(a).includes("same key"))
    );

  const cases: [
    string,
    (onChange: (v: string | null) => void) => React.ReactElement,
  ][] = [
    [
      "SearchableSelect",
      (onChange) => (
        <SearchableSelect
          label="Field"
          options={SAME_LABEL}
          value={null}
          onChange={onChange}
        />
      ),
    ],
    [
      "AsyncSearchableSelect",
      (onChange) => (
        <AsyncSearchableSelect
          label="Field"
          value={null}
          onChange={onChange}
          onSearch={async () => SAME_LABEL}
          debounceMs={0}
        />
      ),
    ],
    [
      "InfiniteScrollSelect",
      (onChange) => (
        <InfiniteScrollSelect
          label="Field"
          value={null}
          onChange={onChange}
          fetchPage={async () => ({ options: SAME_LABEL, hasMore: false })}
          debounceMs={0}
        />
      ),
    ],
  ];

  it.each(cases)(
    "%s lists both, keys them apart, and picks the second",
    async (_name, renderSelect) => {
      const onChange = jest.fn<(v: string | null) => void>();
      render(renderSelect(onChange));

      await userEvent.click(screen.getByRole("combobox"));
      const options = await screen.findAllByRole("option", { name: "Enum" });
      expect(options).toHaveLength(2);
      expect(duplicateKeyErrors()).toHaveLength(0);

      await userEvent.click(options[1]);
      expect(onChange).toHaveBeenCalledWith("segment");
    }
  );
});
