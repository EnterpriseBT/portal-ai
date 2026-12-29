import {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
} from "react";

import type {
  SelectOption,
  FetchPageParams,
  FetchPageResult,
} from "./types.js";

export interface UseInfiniteOptionsConfig {
  fetchPage: (params: FetchPageParams) => Promise<FetchPageResult>;
  pageSize: number;
  debounceMs: number;
}

/**
 * The paged options behind the infinite-scroll selects: the first page loads
 * on open, the next when the list's sentinel scrolls into view, and a search
 * change starts again from page 0 after `debounceMs`.
 *
 * A search replaces a page load that is still running: every request is
 * numbered, and only the latest one's answer (or failure) is applied (#1464).
 * A failed `fetchPage` leaves the list as it was and clears `loading`, and
 * nothing retries by itself. After a failed first page the user's next
 * action tries again: reopening (unsearched), typing (even the same text),
 * or a scroll, which asks for page 0.
 */
export function useInfiniteOptions({
  fetchPage,
  pageSize,
  debounceMs,
}: UseInfiniteOptionsConfig) {
  const [options, setOptions] = useState<SelectOption[]>([]);
  const [inputValue, setInputValue] = useState("");
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);

  const searchRef = useRef("");
  const pageRef = useRef(0);
  const hasMoreRef = useRef(true);
  const loadingRef = useRef(false);
  const requestRef = useRef(0);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const searchFailedRef = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollTopRef = useRef(0);
  const initialFetchDone = useRef(false);

  // Callers pass inline functions; reading the latest through a ref keeps
  // doFetch and setSentinelRef stable, so a re-render never re-runs a load.
  const fetchPageRef = useRef(fetchPage);
  useLayoutEffect(() => {
    fetchPageRef.current = fetchPage;
  }, [fetchPage]);

  const doFetch = useCallback(
    async (search: string, pg: number, reset: boolean) => {
      // A next-page load waits for the running request; a reset replaces it.
      if (!reset && loadingRef.current) return;
      const request = ++requestRef.current;
      const isLatest = () => request === requestRef.current;
      loadingRef.current = true;
      setLoading(true);
      try {
        const result = await fetchPageRef.current({
          search,
          page: pg,
          pageSize,
        });
        if (!isLatest()) return;
        hasMoreRef.current = result.hasMore;
        setOptions((prev) =>
          reset ? result.options : [...prev, ...result.options]
        );
        pageRef.current = pg;
        searchFailedRef.current = false;
        if (pg === 0 && search === "") initialFetchDone.current = true;
      } catch {
        // The list keeps what it had. Nothing retries by itself: the user's
        // next action does.
        if (isLatest() && pg === 0) {
          // No page is loaded: a scroll asks for page 0, typing the same
          // search text runs it again, and a failed first open lets the
          // next open try again.
          pageRef.current = -1;
          searchFailedRef.current = true;
          if (search === "") initialFetchDone.current = false;
        }
      } finally {
        if (isLatest()) {
          loadingRef.current = false;
          setLoading(false);
        }
      }
    },
    [pageSize]
  );

  useEffect(() => {
    if (open && !initialFetchDone.current) {
      initialFetchDone.current = true;
      doFetch("", 0, true);
    }
  }, [open, doFetch]);

  // The search runs from the input's change event, not an effect, so only
  // the user's typing (even the same text again, after a failed search)
  // starts one; a re-render never does.
  const changeInput = useCallback(
    (value: string) => {
      setInputValue(value);
      if (debounceRef.current) clearTimeout(debounceRef.current);
      debounceRef.current = setTimeout(() => {
        if (searchRef.current === value && !searchFailedRef.current) return;
        searchRef.current = value;
        searchFailedRef.current = false;
        setOptions([]);
        pageRef.current = 0;
        hasMoreRef.current = true;
        scrollTopRef.current = 0;
        initialFetchDone.current = true;
        doFetch(value, 0, true);
      }, debounceMs);
    },
    [debounceMs, doFetch]
  );

  const setSentinelRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      if (!el) return;

      observerRef.current = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (
            entry?.isIntersecting &&
            hasMoreRef.current &&
            !loadingRef.current
          ) {
            const nextPage = pageRef.current + 1;
            doFetch(searchRef.current, nextPage, false);
          }
        },
        { threshold: 0.1 }
      );
      observerRef.current.observe(el);
    },
    [doFetch]
  );

  useEffect(() => {
    return () => {
      if (observerRef.current) observerRef.current.disconnect();
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  return {
    options,
    loading,
    open,
    setOpen,
    inputValue,
    setInputValue: changeInput,
    scrollTopRef,
    setSentinelRef,
  };
}
