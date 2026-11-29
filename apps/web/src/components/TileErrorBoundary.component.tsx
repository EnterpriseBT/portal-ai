import React from "react";

export interface TileErrorBoundaryProps {
  /** Called once when a child throws while rendering. */
  onError: () => void;
  /** Changing it clears a caught error and remounts `children` (Retry). */
  resetKey: number;
  children: React.ReactNode;
}

interface TileErrorBoundaryState {
  failed: boolean;
}

/**
 * Contains a render error in one dashboard tile (#1081), so the other tiles
 * keep rendering. It renders nothing once failed: its owner shows the error
 * and offers Retry, which changes `resetKey`.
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
    // The error only: a tile's props can carry the pin's content.
    console.error("Dashboard tile failed to render", error);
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
