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
  const observerRef = useRef<IntersectionObserver | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollTopRef = useRef(0);
  const initialFetchDone = useRef(false);

  const doFetch = useCallback(
    async (search: string, pg: number, reset: boolean) => {
      if (loadingRef.current) return;
      loadingRef.current = true;
      setLoading(true);
      try {
        const result = await fetchPage({ search, page: pg, pageSize });
        hasMoreRef.current = result.hasMore;
        setOptions((prev) =>
          reset ? result.options : [...prev, ...result.options]
        );
        pageRef.current = pg;
      } finally {
        loadingRef.current = false;
        setLoading(false);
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
      if (searchRef.current === inputValue) return;
      searchRef.current = inputValue;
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
