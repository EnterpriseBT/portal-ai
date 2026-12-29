import { useState, useEffect, useRef, useCallback } from "react";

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
 * A failed `fetchPage` leaves the list as it was and clears `loading`; when
 * it was a first page, a visible sentinel is observed again for one retry,
 * the next scroll asks for page 0, the same search text runs again, and an
 * unsearched first page loads again on the next open.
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
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const searchFailedRef = useRef(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollTopRef = useRef(0);
  const initialFetchDone = useRef(false);

  const doFetch = useCallback(
    async (search: string, pg: number, reset: boolean) => {
      // A next-page load waits for the running request; a reset replaces it.
      if (!reset && loadingRef.current) return;
      const request = ++requestRef.current;
      const isLatest = () => request === requestRef.current;
      let reobserve = false;
      loadingRef.current = true;
      setLoading(true);
      try {
        const result = await fetchPage({ search, page: pg, pageSize });
        if (!isLatest()) return;
        hasMoreRef.current = result.hasMore;
        setOptions((prev) =>
          reset ? result.options : [...prev, ...result.options]
        );
        pageRef.current = pg;
        searchFailedRef.current = false;
        if (pg === 0 && search === "") initialFetchDone.current = true;
      } catch {
        // The list keeps what it had; the next scroll or search tries again.
        if (isLatest() && pg === 0) {
          // No page is loaded: the next scroll asks for page 0, the same
          // search text runs again, and a failed first open lets the next
          // open try again.
          pageRef.current = -1;
          searchFailedRef.current = true;
          if (search === "") initialFetchDone.current = false;
          // An empty list leaves the sentinel visible, so it won't report a
          // scroll again; observing it anew retries once. The retry is a
          // next-page load, which never re-observes, so this can't loop.
          reobserve = reset;
        }
      } finally {
        if (isLatest()) {
          loadingRef.current = false;
          setLoading(false);
          if (reobserve && observerRef.current && sentinelRef.current) {
            observerRef.current.disconnect();
            observerRef.current.observe(sentinelRef.current);
          }
        }
      }
    },
    [fetchPage, pageSize]
  );

  useEffect(() => {
    if (open && !initialFetchDone.current) {
      initialFetchDone.current = true;
      doFetch("", 0, true);
    }
  }, [open, doFetch]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    debounceRef.current = setTimeout(() => {
      if (searchRef.current === inputValue && !searchFailedRef.current) return;
      searchRef.current = inputValue;
      searchFailedRef.current = false;
      setOptions([]);
      pageRef.current = 0;
      hasMoreRef.current = true;
      scrollTopRef.current = 0;
      initialFetchDone.current = true;
      doFetch(inputValue, 0, true);
    }, debounceMs);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [inputValue, debounceMs, doFetch]);

  const setSentinelRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      sentinelRef.current = el;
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
    setInputValue,
    scrollTopRef,
    setSentinelRef,
  };
}
