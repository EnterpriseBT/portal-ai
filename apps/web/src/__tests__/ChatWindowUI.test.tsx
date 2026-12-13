import React from "react";
import { jest } from "@jest/globals";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  expectNoAxeViolations,
} from "./test-utils";
import {
  ChatWindowUI,
  CHAT_INPUT_PLACEHOLDER,
  type ChatWindowHandle,
} from "../components/ChatWindow.component";
import { useScrollRoot } from "../utils/scroll-root.context";

const mockBreakpoint = (breakpoint: "mobile" | "desktop") => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => {
      let matches = false;
      if (breakpoint === "mobile") {
        matches = query.includes("max-width") && !query.includes("min-width");
      } else if (breakpoint === "desktop") {
        matches = query.includes("min-width") && !query.includes("max-width");
      }
      return {
        matches,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      };
    },
  });
};

const resetMatchMedia = () => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
};

const createProps = (overrides = {}) => ({
  onSubmit: jest.fn(),
  onReset: jest.fn(),
  onCancel: jest.fn(),
  onExit: jest.fn(),
  ...overrides,
});

function ScrollRootProbe() {
  const root = useScrollRoot();
  return (
    <div data-testid="scroll-root-probe">{root ? root.tagName : "none"}</div>
  );
}

describe("ChatWindowUI", () => {
  beforeEach(() => {
    mockBreakpoint("desktop");
  });

  // #271: the scroll container is exposed to descendants via ScrollRootContext
  // so a lazy-mounting viz widget can use it as its IntersectionObserver root.
  describe("scroll-root provider (#271)", () => {
    it("provides its scroll container element to descendants once mounted", async () => {
      render(
        <ChatWindowUI {...createProps()}>
          <ScrollRootProbe />
        </ChatWindowUI>
      );
      await waitFor(() =>
        expect(screen.getByTestId("scroll-root-probe")).not.toHaveTextContent(
          "none"
        )
      );
    });
  });

  // #279: the tool activity strip mounts here as an OVERLAY, not as a row in
  // the composer's box. The distinction is the whole point — a row that
  // appears when a tool starts would move the text input under a user who may
  // be typing into it, and re-measure the feed's scroll viewport mid-stream.
  describe("status strip slot (#279)", () => {
    const STRIP = <div data-testid="strip-probe">Building the chart</div>;

    // The strip and the inline feed indicator show identical text, so showing
    // both at once reads as a duplicate. The strip exists for the case the
    // inline one can't cover — the user having scrolled away from the bottom —
    // so it renders only then, keyed off the same signal as the jump button.
    const scrolledAwayFromBottom = (el: HTMLElement) => {
      Object.defineProperty(el, "scrollHeight", {
        value: 1000,
        configurable: true,
      });
      Object.defineProperty(el, "clientHeight", {
        value: 300,
        configurable: true,
      });
      Object.defineProperty(el, "scrollTop", { value: 0, configurable: true });
      fireEvent.scroll(el);
    };

    it("hides the status strip while the feed is at the bottom", () => {
      render(<ChatWindowUI {...createProps()} statusStrip={STRIP} />);
      // Default jsdom geometry is a zero-height, unscrollable box — i.e. at
      // the bottom, where the inline indicator is already visible.
      expect(screen.queryByTestId("strip-probe")).not.toBeInTheDocument();
    });

    it("renders the status strip once the feed is scrolled away from the bottom", async () => {
      const { container } = render(
        <ChatWindowUI {...createProps()} statusStrip={STRIP}>
          <div style={{ height: 1000 }}>tall feed</div>
        </ChatWindowUI>
      );
      const scroller = container.querySelector("[class*='MuiBox-root']")!;
      const el = Array.from(container.querySelectorAll("div")).find(
        (d) => getComputedStyle(d).overflow === "auto"
      ) as HTMLElement;
      expect(el ?? scroller).toBeTruthy();

      scrolledAwayFromBottom(el);

      await waitFor(() => {
        expect(screen.getByTestId("strip-probe")).toBeInTheDocument();
      });
    });

    it("renders nothing when no status strip is provided", () => {
      render(<ChatWindowUI {...createProps()} />);
      expect(screen.queryByTestId("strip-probe")).not.toBeInTheDocument();
    });

    /** Render with the feed scrolled up so the strip is mounted. */
    const renderScrolledUp = async () => {
      const result = render(
        <ChatWindowUI {...createProps()} statusStrip={STRIP}>
          <div style={{ height: 1000 }}>tall feed</div>
        </ChatWindowUI>
      );
      const el = Array.from(result.container.querySelectorAll("div")).find(
        (d) => getComputedStyle(d).overflow === "auto"
      ) as HTMLElement;
      scrolledAwayFromBottom(el);
      await waitFor(() =>
        expect(
          result.container.querySelector("[data-testid='chat-status-strip']")
        ).not.toBeNull()
      );
      return result;
    };

    it("positions the strip absolutely so it occupies no layout space", async () => {
      const { container } = await renderScrolledUp();
      const wrapper = container.querySelector(
        "[data-testid='chat-status-strip']"
      );
      expect(getComputedStyle(wrapper as HTMLElement).position).toBe(
        "absolute"
      );
    });

    it("keeps the strip out of the composer box, above it", async () => {
      const { container } = await renderScrolledUp();
      const wrapper = container.querySelector(
        "[data-testid='chat-status-strip']"
      )!;
      const input = screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER);

      // Not a sibling/ancestor of the input's container — if the strip lived
      // in the composer box, the composer's height would change with it.
      expect(wrapper.contains(input)).toBe(false);
      const composerBox = input.closest("div")?.parentElement;
      expect(composerBox?.contains(wrapper)).toBe(false);
    });
  });

  afterEach(() => {
    resetMatchMedia();
  });

  describe("Desktop Layout", () => {
    it("renders the text input with placeholder", () => {
      render(<ChatWindowUI {...createProps()} />);
      expect(
        screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER)
      ).toBeInTheDocument();
    });

    it("renders Submit, Reset, Cancel, and Exit buttons", () => {
      render(<ChatWindowUI {...createProps()} />);
      expect(
        screen.getByRole("button", { name: /submit/i })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /reset/i })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /cancel/i })
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /exit/i })).toBeInTheDocument();
    });

    it("renders children in the content area", () => {
      render(
        <ChatWindowUI {...createProps()}>
          <div>Chat content</div>
        </ChatWindowUI>
      );
      expect(screen.getByText("Chat content")).toBeInTheDocument();
    });

    it("displays typed text in the text field", () => {
      render(<ChatWindowUI {...createProps()} />);
      const textarea = screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER);
      fireEvent.change(textarea, { target: { value: "Hello world" } });
      expect(screen.getByDisplayValue("Hello world")).toBeInTheDocument();
    });

    it("calls onSubmit with value when Submit button is clicked", () => {
      const props = createProps();
      render(<ChatWindowUI {...props} />);
      fireEvent.change(screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER), {
        target: { value: "hello" },
      });
      fireEvent.click(screen.getByRole("button", { name: /submit/i }));
      expect(props.onSubmit).toHaveBeenCalledWith("hello");
    });

    it("hides Reset when canReset is false (#1127)", () => {
      render(<ChatWindowUI {...createProps()} canReset={false} />);
      expect(
        screen.queryByRole("button", { name: "Reset" })
      ).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Exit" })).toBeInTheDocument();
    });

    it("calls onReset when Reset button is clicked", () => {
      const props = createProps();
      render(<ChatWindowUI {...props} />);
      fireEvent.click(screen.getByRole("button", { name: /reset/i }));
      expect(props.onReset).toHaveBeenCalledTimes(1);
    });

    it("calls onCancel when Cancel button is clicked", () => {
      const props = createProps({ disabled: true });
      render(<ChatWindowUI {...props} />);
      fireEvent.click(screen.getByRole("button", { name: /cancel/i }));
      expect(props.onCancel).toHaveBeenCalledTimes(1);
    });

    it("calls onExit when Exit button is clicked", () => {
      const props = createProps();
      render(<ChatWindowUI {...props} />);
      fireEvent.click(screen.getByRole("button", { name: /exit/i }));
      expect(props.onExit).toHaveBeenCalledTimes(1);
    });
  });

  describe("Disabled State", () => {
    it("disables the text field when disabled", () => {
      render(<ChatWindowUI {...createProps({ disabled: true })} />);
      expect(
        screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER)
      ).toBeDisabled();
    });

    it("disables Submit when disabled is true", () => {
      render(<ChatWindowUI {...createProps({ disabled: true })} />);
      expect(screen.getByRole("button", { name: /submit/i })).toBeDisabled();
    });

    it("disables Submit when value is empty", () => {
      render(<ChatWindowUI {...createProps()} />);
      expect(screen.getByRole("button", { name: /submit/i })).toBeDisabled();
    });

    it("enables Submit when value is non-empty and not disabled", () => {
      render(<ChatWindowUI {...createProps()} />);
      fireEvent.change(screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER), {
        target: { value: "hello" },
      });
      expect(screen.getByRole("button", { name: /submit/i })).toBeEnabled();
    });

    it("disables Cancel when not disabled (nothing to cancel)", () => {
      render(<ChatWindowUI {...createProps({ disabled: false })} />);
      expect(screen.getByRole("button", { name: /cancel/i })).toBeDisabled();
    });

    it("enables Cancel when disabled (request in progress)", () => {
      render(<ChatWindowUI {...createProps({ disabled: true })} />);
      expect(screen.getByRole("button", { name: /cancel/i })).toBeEnabled();
    });
  });

  describe("Locked by a running job (#690)", () => {
    const reason = "1 bulk operation running — input unlocks when it finishes.";

    it("says why the input is locked, under the input", () => {
      render(
        <ChatWindowUI
          {...createProps({
            disabled: true,
            isStreaming: false,
            lockedReason: reason,
          })}
        />
      );
      expect(screen.getByText(reason)).toBeInTheDocument();
      expect(
        screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER)
      ).toBeDisabled();
      expect(screen.getByRole("button", { name: /submit/i })).toBeDisabled();
    });

    it("keeps Cancel disabled while locked but not streaming (nothing to cancel)", () => {
      render(
        <ChatWindowUI
          {...createProps({
            disabled: true,
            isStreaming: false,
            lockedReason: reason,
          })}
        />
      );
      expect(screen.getByRole("button", { name: /cancel/i })).toBeDisabled();
    });

    it("enables Cancel while a response streams", () => {
      render(
        <ChatWindowUI {...createProps({ disabled: true, isStreaming: true })} />
      );
      expect(screen.getByRole("button", { name: /cancel/i })).toBeEnabled();
    });

    // #1244: a cancel waits for the server to stop the turn.
    it("reads Cancelling… and does nothing more while a cancel is in flight", () => {
      const props = createProps({
        disabled: true,
        isStreaming: true,
        isCancelling: true,
      });
      render(<ChatWindowUI {...props} />);
      const cancel = screen.getByRole("button", { name: "Cancelling…" });
      expect(cancel).toHaveAttribute("aria-disabled", "true");
      fireEvent.click(cancel);
      expect(props.onCancel).not.toHaveBeenCalled();
    });

    it("shows no lock note without a reason", () => {
      render(<ChatWindowUI {...createProps({ disabled: true })} />);
      expect(screen.queryByText(/bulk operation/)).toBeNull();
    });
  });

  describe("Keyboard Interaction", () => {
    it("calls onSubmit with value when Enter is pressed without Shift", () => {
      const props = createProps();
      render(<ChatWindowUI {...props} />);
      const textarea = screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER);
      fireEvent.change(textarea, { target: { value: "hello" } });
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });
      expect(props.onSubmit).toHaveBeenCalledWith("hello");
    });

    it("does not call onSubmit when Shift+Enter is pressed", () => {
      const props = createProps();
      render(<ChatWindowUI {...props} />);
      const textarea = screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER);
      fireEvent.change(textarea, { target: { value: "hello" } });
      fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
      expect(props.onSubmit).not.toHaveBeenCalled();
    });
  });

  describe("Mobile Layout", () => {
    beforeEach(() => {
      mockBreakpoint("mobile");
    });

    it("renders icon buttons instead of text buttons", () => {
      render(<ChatWindowUI {...createProps()} />);
      expect(screen.queryByText("Submit")).not.toBeInTheDocument();
      expect(screen.queryByText("Cancel")).not.toBeInTheDocument();
    });

    it("marks the Cancel icon unavailable while a cancel is in flight (#1244)", () => {
      const props = createProps({
        disabled: true,
        isStreaming: true,
        isCancelling: true,
      });
      render(<ChatWindowUI {...props} />);
      const cancel = screen.getByRole("button", { name: "Cancel" });
      expect(cancel).toHaveAttribute("aria-disabled", "true");
      expect(cancel).toHaveAccessibleDescription("Cancelling…");
      fireEvent.click(cancel);
      expect(props.onCancel).not.toHaveBeenCalled();
    });

    it("calls onSubmit on mobile submit icon click", () => {
      const props = createProps();
      const { container } = render(<ChatWindowUI {...props} />);
      fireEvent.change(screen.getByPlaceholderText(CHAT_INPUT_PLACEHOLDER), {
        target: { value: "hello" },
      });
      const sendIcon = container.querySelector("[data-testid='SendIcon']")!;
      fireEvent.click(sendIcon.closest("button")!);
      expect(props.onSubmit).toHaveBeenCalledWith("hello");
    });

    it("hides the mobile Reset icon when canReset is false (#1127)", () => {
      render(<ChatWindowUI {...createProps()} canReset={false} />);
      expect(
        screen.queryByRole("button", { name: "Reset" })
      ).not.toBeInTheDocument();
    });

    it("calls onReset on mobile reset icon click", () => {
      const props = createProps();
      const { container } = render(<ChatWindowUI {...props} />);
      const refreshIcon = container.querySelector(
        "[data-testid='RefreshIcon']"
      )!;
      fireEvent.click(refreshIcon.closest("button")!);
      expect(props.onReset).toHaveBeenCalledTimes(1);
    });

    it("calls onExit on mobile exit icon click", () => {
      const props = createProps();
      const { container } = render(<ChatWindowUI {...props} />);
      const backIcon = container.querySelector(
        "[data-testid='ArrowBackIcon']"
      )!;
      fireEvent.click(backIcon.closest("button")!);
      expect(props.onExit).toHaveBeenCalledTimes(1);
    });
  });

  describe("accessibility (#797)", () => {
    it("presents the feed as a log named Conversation", () => {
      render(
        <ChatWindowUI {...createProps()}>
          <p>Hello</p>
        </ChatWindowUI>
      );
      const log = screen.getByRole("log", { name: "Conversation" });
      expect(log).toHaveTextContent("Hello");
      expect(log).toHaveAttribute("aria-busy", "false");
    });

    it("marks the feed busy while a reply streams", () => {
      render(
        <ChatWindowUI {...createProps({ disabled: true, isStreaming: true })} />
      );
      expect(screen.getByRole("log")).toHaveAttribute("aria-busy", "true");
    });

    it("labels the composer Message without a label element, keeping its placeholder", () => {
      const { container } = render(<ChatWindowUI {...createProps()} />);
      const box = screen.getByRole("textbox", { name: "Message" });
      expect(box).toHaveAttribute("placeholder");
      // A floating label would hide the placeholder and notch the outline.
      expect(container.querySelector("label")).toBeNull();
    });

    it("describes a locked composer by its reason", () => {
      render(
        <ChatWindowUI
          {...createProps({
            disabled: true,
            lockedReason: "Import is running.",
          })}
        />
      );
      expect(
        screen.getByRole("textbox", { name: "Message" })
      ).toHaveAccessibleDescription("Import is running.");
    });

    it("has no axe violations", async () => {
      const { container } = render(
        <ChatWindowUI {...createProps()}>
          <p>Hello</p>
        </ChatWindowUI>
      );
      await expectNoAxeViolations(container);
    });
  });
});

// #793: the composer doesn't grab focus on mount. On arrival, focus follows
// the app's route announcer to the page heading (#797); one Tab reaches the
// composer.
describe("ChatWindowUI focus on mount (#793)", () => {
  it("doesn't auto-focus the composer", async () => {
    render(<ChatWindowUI {...createProps()} />);
    const box = screen.getByRole("textbox", { name: "Message" });
    await new Promise((r) => setTimeout(r, 100));
    expect(box).not.toHaveFocus();
  });
});

// #1079: a question the turn limit refused on create comes back into the
// composer, ready to send again.
describe("ChatWindowUI setDraft (#1079)", () => {
  it("fills the composer and focuses it with the caret at the end", async () => {
    const ref = React.createRef<ChatWindowHandle>();
    render(<ChatWindowUI ref={ref} {...createProps()} />);

    act(() => ref.current!.setDraft("How many orders shipped?"));

    const box = screen.getByRole<HTMLTextAreaElement>("textbox", {
      name: "Message",
    });
    expect(box).toHaveValue("How many orders shipped?");
    await waitFor(() => expect(box).toHaveFocus());
    expect(box.selectionStart).toBe("How many orders shipped?".length);
    expect(screen.getByRole("button", { name: /submit/i })).toBeEnabled();
  });
});
