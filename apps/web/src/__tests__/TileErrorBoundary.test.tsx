/**
 * #1081: catches a render error in one dashboard tile so the others keep
 * rendering; the tile shows its own error and Retry remounts it.
 */
import type React from "react";

import { jest } from "@jest/globals";

const { expectNoAxeViolations, render, screen } = await import("./test-utils");
const { TileErrorBoundary } =
  await import("../components/TileErrorBoundary.component");

let shouldThrow = true;
const Boom: React.FC = () => {
  if (shouldThrow) throw new Error("render failed");
  return <p>Recovered</p>;
};

let consoleError: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
  shouldThrow = true;
  // React logs every caught render error; only the boundary's log is checked.
  consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => consoleError.mockRestore());

describe("TileErrorBoundary", () => {
  it("renders its children", async () => {
    shouldThrow = false;
    const { container } = render(
      <TileErrorBoundary resetKey={0} onError={jest.fn()}>
        <Boom />
      </TileErrorBoundary>
    );
    expect(screen.getByText("Recovered")).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("reports a throwing child once, renders nothing for it, and leaves siblings alone", () => {
    const onError = jest.fn();
    render(
      <div>
        <TileErrorBoundary resetKey={0} onError={onError}>
          <Boom />
        </TileErrorBoundary>
        <p>Next tile</p>
      </div>
    );
    expect(onError).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Recovered")).toBeNull();
    expect(screen.getByText("Next tile")).toBeInTheDocument();
  });

  it("remounts its children when resetKey changes", () => {
    const onError = jest.fn();
    const { rerender } = render(
      <TileErrorBoundary resetKey={0} onError={onError}>
        <Boom />
      </TileErrorBoundary>
    );
    shouldThrow = false;
    rerender(
      <TileErrorBoundary resetKey={1} onError={onError}>
        <Boom />
      </TileErrorBoundary>
    );
    expect(screen.getByText("Recovered")).toBeInTheDocument();
  });

  it("logs the error without the component's props", () => {
    render(
      <TileErrorBoundary resetKey={0} onError={jest.fn()}>
        <Boom />
      </TileErrorBoundary>
    );
    const own = consoleError.mock.calls.filter(
      ([first]: unknown[]) => first === "A pinned result failed to render"
    );
    expect(own).toHaveLength(1);
    expect(own[0]).toHaveLength(2);
    expect((own[0][1] as Error).message).toBe("render failed");
  });
});
