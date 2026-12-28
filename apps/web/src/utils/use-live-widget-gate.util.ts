import { useCallback, useRef, useState } from "react";

import { useScrollRoot } from "./scroll-root.context";
import { useInView } from "./use-in-view.util";
import { useLiveHeight } from "./use-live-height.util";

/**
 * When a widget gate shows its live widget, and how tall its placeholder is
 * (#271): live only near the viewport of the chat's scroll container.
 * `seedHeight` is the placeholder's height before the widget has ever drawn.
 */
export function useLiveWidgetGate(seedHeight: number) {
  const frameRef = useRef<HTMLDivElement>(null);
  const root = useScrollRoot();
  const inView = useInView(frameRef, { root });
  // #1212: the whole live widget's height, measured while it's in view, so
  // the placeholder (and the Suspense fallback) keeps it when swapped in.
  // Measured only once the live widget has drawn, so a remount's short
  // loading state never overwrites the drawn height (#1212 code review).
  // Leaving view unmounts the widget, so its readiness resets with it
  // (adjusted during render, React's pattern for state derived from a prop).
  const [ready, setReady] = useState(false);
  const [wasInView, setWasInView] = useState(inView);
  if (wasInView !== inView) {
    setWasInView(inView);
    if (!inView) setReady(false);
  }
  const markReady = useCallback(() => setReady(true), []);
  const lastHeight = useLiveHeight(frameRef, inView && ready, seedHeight);

  return { frameRef, inView, markReady, lastHeight };
}
