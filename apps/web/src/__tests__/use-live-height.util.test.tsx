import React, { useRef } from "react";

import { render, screen, act } from "@testing-library/react";

import { useLiveHeight } from "../utils/use-live-height.util";

// #1212: a chart or map gate swaps its widget for a placeholder offscreen.
// The placeholder must keep the widget's whole height (the figure's title,
// summary and controls included), so the gate measures what it renders while
// the widget is live.

type Callback = () => void;
const observers: { cb: Callback; el: Element | null; disconnected: boolean }[] =
  [];
const OriginalRO = global.ResizeObserver;

beforeEach(() => {
  observers.length = 0;
  global.ResizeObserver = class {
    private entry: (typeof observers)[number];
    constructor(cb: Callback) {
      this.entry = { cb, el: null, disconnected: false };
      observers.push(this.entry);
    }
    observe(el: Element) {
      this.entry.el = el;
    }
    unobserve() {}
    disconnect() {
      this.entry.disconnected = true;
    }
  } as unknown as typeof ResizeObserver;
});
afterAll(() => {
  global.ResizeObserver = OriginalRO;
});

/** Give the measured element a height and fire the live observers. */
const resizeTo = (height: number) => {
  const el = screen.getByTestId("measured");
  Object.defineProperty(el, "offsetHeight", {
    configurable: true,
    value: height,
  });
  act(() => {
    observers
      .filter((o) => !o.disconnected && o.el === el)
      .forEach((o) => o.cb());
  });
};

const Probe: React.FC<{ active: boolean }> = ({ active }) => {
  const ref = useRef<HTMLDivElement>(null);
  const height = useLiveHeight(ref, active, 360);
  return (
    <div ref={ref} data-testid="measured">
      <span data-testid="height">{height}</span>
    </div>
  );
};

describe("useLiveHeight (#1212)", () => {
  it("returns the seed before anything is measured", () => {
    render(<Probe active={true} />);
    expect(screen.getByTestId("height")).toHaveTextContent("360");
  });

  it("records the measured height while active", () => {
    render(<Probe active={true} />);
    resizeTo(475);
    expect(screen.getByTestId("height")).toHaveTextContent("475");
  });

  it("ignores resizes while inactive (the placeholder's own height)", () => {
    const { rerender } = render(<Probe active={true} />);
    resizeTo(475);
    rerender(<Probe active={false} />);
    resizeTo(364);
    expect(screen.getByTestId("height")).toHaveTextContent("475");
  });

  it("ignores a zero height (an element not laid out yet)", () => {
    render(<Probe active={true} />);
    resizeTo(475);
    resizeTo(0);
    expect(screen.getByTestId("height")).toHaveTextContent("475");
  });

  it("disconnects on unmount", () => {
    const { unmount } = render(<Probe active={true} />);
    const live = observers.filter((o) => !o.disconnected);
    expect(live.length).toBeGreaterThan(0);
    unmount();
    expect(observers.every((o) => o.disconnected)).toBe(true);
  });

  it("works without ResizeObserver (keeps the seed, doesn't throw)", () => {
    global.ResizeObserver = undefined as unknown as typeof ResizeObserver;
    render(<Probe active={true} />);
    expect(screen.getByTestId("height")).toHaveTextContent("360");
  });
});
