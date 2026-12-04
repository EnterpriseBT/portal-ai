import React from "react";

export interface TileErrorBoundaryProps {
  /** Called once when a child throws while rendering. */
  onError: () => void;
  /** Changing it clears a caught error and remounts `children` (Retry). */
  resetKey: number;
  /** What the console says it caught (the error only, never props). */
  logMessage?: string;
  children: React.ReactNode;
}

interface TileErrorBoundaryState {
  failed: boolean;
}

/**
 * Contains a render error in a pinned result's content: one dashboard tile
 * (#1081), so the other tiles keep rendering, or a pin's detail page (#1144),
 * so its header and actions stay. The chart and map gates use it too (#1131),
 * so a widget whose lazy chunk fails to load doesn't take its page down. It renders nothing once failed: its owner
 * shows the error and offers Retry, which changes `resetKey`.
 *
 * A class because only a class can catch a render error. Pure: it reaches
 * nothing outside itself.
 */
export class TileErrorBoundary extends React.Component<
  TileErrorBoundaryProps,
  TileErrorBoundaryState
> {
  state: TileErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): TileErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: Error): void {
    // The error only: the props can carry the pin's content.
    console.error(
      this.props.logMessage ?? "A pinned result failed to render",
      error
    );
    this.props.onError();
  }

  componentDidUpdate(prev: TileErrorBoundaryProps): void {
    if (this.state.failed && prev.resetKey !== this.props.resetKey) {
      this.setState({ failed: false });
    }
  }

  render(): React.ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}
