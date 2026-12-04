import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * The last height `ref`'s element had while `active` (#1212), else `seed`.
 *
 * A chart or map gate swaps its widget for a placeholder when it scrolls far
 * out of view (#271), and the placeholder must keep the widget's whole
 * height (the figure's title, summary and controls, not just the drawing),
 * or the conversation jumps. The gate measures the element it renders: while
 * the widget is live (`active`), each resize records its height; while the
 * placeholder shows, nothing is recorded, so the placeholder never measures
 * itself. A zero height (not laid out yet) is ignored. Where ResizeObserver
 * doesn't exist, the seed stays.
 */
export function useLiveHeight<T extends HTMLElement>(
  ref: RefObject<T | null>,
  active: boolean,
  seed: number
): number {
  const [height, setHeight] = useState(seed);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !active || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next = el.offsetHeight;
      if (next > 0) setHeight(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, active]);

  return height;
}
