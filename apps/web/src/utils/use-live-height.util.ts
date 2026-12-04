import { useEffect, useState, type RefObject } from "react";

/**
 * The last height `ref`'s element had while `active` (#1212), else `seed`.
 *
 * A chart or map gate swaps its widget for a placeholder when it scrolls far
 * out of view (#271), and the placeholder must keep the widget's whole
 * height (the figure's title, summary and controls, not just the drawing),
 * or the conversation jumps. The gate measures the element it renders: while
 * the widget is live and has drawn (`active`: the gate passes in view AND
 * ready, so a remount's short loading state never overwrites the drawn
 * height), each resize records its height; while the placeholder shows,
 * nothing is recorded, so the placeholder never measures itself. The height
 * is the unrounded `getBoundingClientRect` height, so the placeholder matches
 * to the subpixel. A zero height (not laid out yet) is ignored. The
 * observer's first callback takes the initial size, so activating forces no
 * synchronous layout. Where ResizeObserver doesn't exist, the seed stays.
 */
export function useLiveHeight<T extends HTMLElement>(
  ref: RefObject<T | null>,
  active: boolean,
  seed: number
): number {
  const [height, setHeight] = useState(seed);

  useEffect(() => {
    const el = ref.current;
    if (!el || !active || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      const next = el.getBoundingClientRect().height;
      if (next > 0) setHeight(next);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, active]);

  return height;
}
