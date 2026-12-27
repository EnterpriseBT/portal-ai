import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { BulkFailuresTableBlockUI } =
  await import("../components/BulkFailuresTableBlock.component");

const content = {
  jobId: "job-1",
  failures: [
    {
      sourceKey: "row-7",
      error: { code: "BAD", message: "Bad value", recommendation: "Fix it" },
    },
  ],
};

// #794: a named table whose detail toggles report their state.
describe("BulkFailuresTableBlockUI", () => {
  it("names the table and the toggle column", () => {
    render(
      <BulkFailuresTableBlockUI
        content={content}
        onRetryFailedOnly={jest.fn()}
      />
    );
    expect(
      screen.getByRole("table", { name: "Failed records" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("columnheader", { name: "Details" })
    ).toBeInTheDocument();
  });

  it("toggles a row's details, reporting aria-expanded under a stable name", async () => {
    render(
      <BulkFailuresTableBlockUI
        content={content}
        onRetryFailedOnly={jest.fn()}
      />
    );
    const toggle = screen.getByRole("button", { name: "Details for row-7" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const details = document.getElementById(
      toggle.getAttribute("aria-controls") ?? ""
    );
    expect(details).toHaveTextContent("Fix it");
  });

  it("has no axe violations", async () => {
    const { container } = render(
      <BulkFailuresTableBlockUI
        content={content}
        onRetryFailedOnly={jest.fn()}
      />
    );
    await expectNoAxeViolations(container);
  });

  // #1421: the retry renders from its gate.
  it("renders Retry failed only from its gate", () => {
    const onRetry = jest.fn();
    const { rerender } = render(
      <BulkFailuresTableBlockUI content={content} onRetryFailedOnly={onRetry} />
    );
    const retry = screen.getByRole("button", { name: "Retry failed only" });
    expect(retry).not.toHaveAttribute("aria-disabled");

    rerender(
      <BulkFailuresTableBlockUI
        content={content}
        onRetryFailedOnly={onRetry}
        retryGate={{ kind: "disable", reason: "Retrying…" }}
      />
    );
    expect(
      screen.getByRole("button", { name: "Retry failed only" })
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("button", { name: "Retry failed only" })
    ).toHaveAccessibleDescription("Retrying…");

    rerender(
      <BulkFailuresTableBlockUI
        content={content}
        onRetryFailedOnly={onRetry}
        retryGate={{ kind: "hide" }}
      />
    );
    expect(
      screen.queryByRole("button", { name: "Retry failed only" })
    ).not.toBeInTheDocument();
  });

  it("sends every failed key on Retry", async () => {
    const onRetry = jest.fn();
    render(
      <BulkFailuresTableBlockUI content={content} onRetryFailedOnly={onRetry} />
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Retry failed only" })
    );
    expect(onRetry).toHaveBeenCalledWith(["row-7"]);
  });

  it("leaves keys a number column can't compare out of Retry, unless another failure can be retried", async () => {
    const invalid = (sourceKey: string) => ({
      sourceKey,
      error: { code: "BULK_TRANSFORM_KEY_INVALID", message: "Not a number" },
    });
    const onRetry = jest.fn();
    const { unmount } = render(
      <BulkFailuresTableBlockUI
        content={{
          ...content,
          failures: [
            invalid("L2"),
            invalid("L9"),
            // L9 also failed on another target for a reason a retry can clear.
            {
              sourceKey: "L9",
              error: { code: "TOOL_ERROR", message: "Timed out" },
            },
            ...content.failures,
          ],
        }}
        onRetryFailedOnly={onRetry}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Retry failed only" })
    );
    expect(onRetry).toHaveBeenCalledWith(["L9", "row-7"]);
    unmount();

    render(
      <BulkFailuresTableBlockUI
        content={{ ...content, failures: [invalid("L2"), invalid("L3")] }}
        onRetryFailedOnly={onRetry}
      />
    );
    expect(
      screen.queryByRole("button", { name: "Retry failed only" })
    ).not.toBeInTheDocument();
  });

  it("leaves blank keys out of Retry, and hides it when every key is blank", async () => {
    const missing = {
      sourceKey: "",
      error: { code: "BULK_TRANSFORM_KEY_MISSING", message: "No key" },
    };
    const onRetry = jest.fn();
    const { unmount } = render(
      <BulkFailuresTableBlockUI
        content={{ ...content, failures: [missing, ...content.failures] }}
        onRetryFailedOnly={onRetry}
      />
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Retry failed only" })
    );
    expect(onRetry).toHaveBeenCalledWith(["row-7"]);
    // A blank-key row's toggle still has a name of its own.
    expect(
      screen.getByRole("button", { name: "Details for failure 1 (no key)" })
    ).toBeInTheDocument();
    unmount();

    render(
      <BulkFailuresTableBlockUI
        content={{ ...content, failures: [missing, { ...missing }] }}
        onRetryFailedOnly={onRetry}
      />
    );
    expect(
      screen.queryByRole("button", { name: "Retry failed only" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Details for failure 2 (no key)" })
    ).toBeInTheDocument();
  });

  it("has no axe violations with the retry disabled", async () => {
    const { container } = render(
      <BulkFailuresTableBlockUI
        content={content}
        onRetryFailedOnly={jest.fn()}
        retryGate={{
          kind: "disable",
          reason: "Wait for the current answer to finish.",
        }}
      />
    );
    await expectNoAxeViolations(container);
  });
});
