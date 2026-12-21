import { jest } from "@jest/globals";
import { formatInstant, resolveDisplayZone } from "@portalai/core/utils";
import type { UseMutationResult } from "@tanstack/react-query";
import type { PortalMessageResponse } from "@portalai/core/contracts";
import type { ToastApi } from "../utils/toast.context";

// ── Mocks ────────────────────────────────────────────────────────────

const mockPin = jest.fn();
const mockRemove = jest.fn<(vars: { id: string }) => Promise<unknown>>();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    // #690: PortalMessage gates Pin result on the caller's pin create (#708).
    organizations: {
      current: () => ({
        data: {
          resourcePermissions: {
            pin: { read: true, write: true, delete: true, create: true },
          },
        },
      }),
    },
    portalResults: {
      pin: () =>
        ({
          mutate: mockPin,
          isPending: false,
        }) as Partial<UseMutationResult>,
      remove: () =>
        ({
          mutateAsync: mockRemove,
          isPending: false,
        }) as Partial<UseMutationResult>,
    },
    // QueryResultDataBlock (handle-backed tables, now pinnable — #312)
    // hydrates through this.
    portalSql: {
      handleSnapshot: () => ({ mutateAsync: jest.fn() }),
    },
    // BulkFailuresTableBlock's retry affordance.
    portals: {
      sendMessage: () => ({ mutate: jest.fn(), isPending: false }),
    },
  },
  queryKeys: {
    portalResults: { root: ["portalResults"] },
  },
}));

// #286: unpin failures raise a toast (no dialog to attach a FormAlert to).
// Injected through the real ToastContext rather than by mocking the module —
// test-utils' render already mounts a ToastProvider, and an inner provider
// wins, so this exercises the real `useToast` lookup.
const mockToast = {
  success: jest.fn<ToastApi["success"]>(),
  info: jest.fn<ToastApi["info"]>(),
  warning: jest.fn<ToastApi["warning"]>(),
  error: jest.fn<ToastApi["error"]>(),
  show: jest.fn<ToastApi["show"]>(),
  dismiss: jest.fn<ToastApi["dismiss"]>(),
  dismissAll: jest.fn<ToastApi["dismissAll"]>(),
};

// The failures table needs router params; stub it — this suite only cares
// that web-layer transient blocks render without a pin affordance (#312).
jest.unstable_mockModule(
  "../components/BulkFailuresTableBlock.component",
  () => ({
    BulkFailuresTableBlock: () => <div data-testid="bulk-failures-stub" />,
    BulkFailuresTableBlockUI: () => null,
  })
);

// Mock react-markdown so jsdom doesn't choke on it.
jest.unstable_mockModule("react-markdown", () => ({
  default: ({ children }: { children: string }) => <span>{children}</span>,
}));

jest.unstable_mockModule("remark-gfm", () => ({ default: () => {} }));

// ── Imports ──────────────────────────────────────────────────────────

const { expectNoAxeViolations, render, screen, fireEvent, waitFor } =
  await import("./test-utils");
const { QueryClient } = await import("@tanstack/react-query");
const { ToastContext } = await import("../utils/toast.context");
const { registerBlockRenderer } = await import("@portalai/core");
const { PortalMessageUI, PortalMessage } =
  await import("../components/PortalMessage.component");

// ── Fixtures ─────────────────────────────────────────────────────────

const makeMessage = (
  overrides: Partial<PortalMessageResponse> = {}
): PortalMessageResponse => ({
  id: "msg-1",
  portalId: "portal-1",
  organizationId: "org-1",
  role: "assistant",
  blocks: [{ type: "text", content: "Hello world" }],
  created: Date.now(),
  ...overrides,
});

// ── Tests ─────────────────────────────────────────────────────────────

describe("PortalMessageUI", () => {
  describe("user messages", () => {
    it("renders user message content as plain text", () => {
      const message = makeMessage({
        role: "user",
        blocks: [{ type: "text", content: "Hi there" }],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(screen.getByText("Hi there")).toBeInTheDocument();
    });

    it("does not show pin button for user messages", () => {
      const message = makeMessage({ role: "user" });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.queryByRole("button", { name: /pin result/i })
      ).not.toBeInTheDocument();
    });

    it("renders the timestamp from `created` in the viewer's zone (#180, #1407)", () => {
      const created = new Date("2026-07-08T20:34:00Z").getTime();
      const message = makeMessage({ role: "user", created });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      const expected = formatInstant(
        created,
        resolveDisplayZone(Intl.DateTimeFormat().resolvedOptions().timeZone)
      );
      expect(screen.getByText(expected)).toBeInTheDocument();
    });
  });

  describe("assistant messages — text block", () => {
    it("renders text block content via ContentBlockRenderer", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [{ type: "text", content: "Here is your answer" }],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(screen.getByText("Here is your answer")).toBeInTheDocument();
    });

    it("#690: offers no Pin result to a caller who can't create pins, but keeps Unpin on their pins", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          { type: "text", content: "Block 1" },
          { type: "text", content: "Block 2" },
        ],
      });
      render(
        <PortalMessageUI
          canPin={false}
          message={message}
          pinnedBlocks={new Map([[`${message.id}:1`, "pr-1"]])}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(screen.queryByRole("button", { name: /^pin result/i })).toBeNull();
      expect(
        screen.getByRole("button", { name: /unpin result/i })
      ).toBeInTheDocument();
    });

    it("shows a pin icon button for each assistant block", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          { type: "text", content: "Block 1" },
          { type: "text", content: "Block 2" },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      const pinButtons = screen.getAllByRole("button", { name: /pin result/i });
      expect(pinButtons).toHaveLength(2);
    });
  });

  describe("assistant messages — data-table block", () => {
    it("renders data-table block via ContentBlockRenderer", async () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          {
            type: "data-table",
            content: { columns: ["name"], rows: [{ name: "Alice" }] },
          },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(await screen.findByText("Alice")).toBeInTheDocument();
    });

    it("shows a pin button for data-table blocks with content", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          {
            type: "data-table",
            content: { columns: ["name"], rows: [{ name: "Bob" }] },
          },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.getByRole("button", { name: /pin result/i })
      ).toBeInTheDocument();
    });
  });

  // #640: a pin re-runs its query on every view, so only a block carrying a
  // query can be pinned.
  describe("pinning needs a re-runnable query (#640)", () => {
    const renderBlock = (content: Record<string, unknown>) =>
      render(
        <PortalMessageUI
          canPin
          message={makeMessage({
            role: "assistant",
            blocks: [{ type: "data-table", content }],
          })}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
    const pinButton = () => screen.getByRole("button", { name: /pin result/i });

    it("disables Pin, with the reason, for rows supplied with no query", async () => {
      renderBlock({ columns: ["name"], rows: [{ name: "Bob" }] });
      expect(pinButton()).toHaveAttribute("aria-disabled", "true");
      fireEvent.mouseOver(pinButton());
      expect(
        await screen.findByText(
          "This result can't be re-run, so it can't be pinned."
        )
      ).toBeInTheDocument();
    });

    it("offers Pin for a block with its query", () => {
      renderBlock({
        columns: ["name"],
        rows: [{ name: "Bob" }],
        pipeline: {
          sql: "SELECT name FROM t",
          stationId: "s",
          organizationId: "o",
        },
      });
      expect(pinButton()).not.toHaveAttribute("aria-disabled");
    });

    it("offers Pin for a handle-backed block (the server resolves its query)", () => {
      renderBlock({ columns: ["name"], queryHandle: "qh-1", rowCount: 500 });
      expect(pinButton()).not.toHaveAttribute("aria-disabled");
    });

    // #1321: a custom tool's staged rows have no query for a pin to re-run.
    it("disables Pin, with the reason, for a handle with no query", async () => {
      renderBlock({
        queryHandle: "qh-custom",
        rowCount: 500,
        schema: [{ name: "name", type: "text" }],
        samplePeek: [],
        truncated: false,
        sql: null,
      });
      expect(pinButton()).toHaveAttribute("aria-disabled", "true");
      fireEvent.mouseOver(pinButton());
      expect(
        await screen.findByText(
          "This result can't be re-run, so it can't be pinned."
        )
      ).toBeInTheDocument();
    });
  });

  describe("empty / non-pinnable blocks", () => {
    it("does not render blocks with empty object content", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [{ type: "data-table", content: {} }],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.queryByRole("button", { name: /pin result/i })
      ).not.toBeInTheDocument();
    });

    it("does not render blocks with null content", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [{ type: "text", content: null }],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.queryByRole("button", { name: /pin result/i })
      ).not.toBeInTheDocument();
    });

    it("does not render blocks with empty string content", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [{ type: "text", content: "   " }],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.queryByRole("button", { name: /pin result/i })
      ).not.toBeInTheDocument();
    });

    it("does not render tool-call or tool-result blocks", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          { type: "tool-call", content: { name: "query" } },
          { type: "tool-result", content: { result: "ok" } },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.queryByRole("button", { name: /pin result/i })
      ).not.toBeInTheDocument();
    });

    it("only renders pin buttons for blocks with content", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          { type: "text", content: "Visible" },
          { type: "tool-call", content: { name: "query" } },
          { type: "text", content: "" },
          {
            type: "data-table",
            content: { columns: ["x"], rows: [{ x: 1 }] },
          },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      const pinButtons = screen.getAllByRole("button", { name: /pin result/i });
      expect(pinButtons).toHaveLength(2);
    });
  });

  // #268: display and pinnability are separate properties. A block with a
  // registered renderer displays even when it is not pinnable (d3 widgets);
  // pinnability only controls the pin affordance. Pre-fix, PortalMessage
  // used pinnability as its display filter and d3 blocks vanished.
  describe("registered non-pinnable blocks (d3)", () => {
    // #312 (supersedes the #273 gate): durable viz blocks are pinnable.
    it("renders a registered d3 block with its own pin affordance", () => {
      registerBlockRenderer("d3", (b) => (
        <div data-testid="d3-widget-stub">
          {String((b.content as { program: string }).program)}
        </div>
      ));
      const message = makeMessage({
        role: "assistant",
        blocks: [
          { type: "text", content: "Here is your chart:" },
          { type: "d3", content: { program: "api.d3;", rows: [{ x: 1 }] } },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      // The d3 block displays…
      expect(screen.getByTestId("d3-widget-stub")).toHaveTextContent("api.d3;");
      // …and both the text block and the d3 block offer a pin (#312).
      expect(
        screen.getAllByRole("button", { name: /pin result/i })
      ).toHaveLength(2);
    });

    // #312: handle-backed tables render via the web layer AND offer a pin —
    // the render path no longer decides pinnability.
    it("offers a pin on a handle-backed data-table block", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          {
            type: "data-table",
            content: {
              queryHandle: "qh-1",
              rowCount: 250,
              schema: [{ name: "a", type: "number" }],
              truncated: false,
              samplePeek: [],
              sql: "SELECT a FROM t",
            },
          },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.getByRole("button", { name: /pin result/i })
      ).toBeInTheDocument();
    });

    // #92 deferral unchanged: transient web-layer blocks never pin.
    it("offers no pin on a transient web-layer block", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          {
            type: "bulk-failures-table",
            content: { jobId: "job-1", failures: [] },
          },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.queryByRole("button", { name: /pin result/i })
      ).not.toBeInTheDocument();
    });

    // #1244: a cancelled answer ends in its notice, which is never a result.
    it("renders a cancelled answer's notice after what ran, with no pin", () => {
      const message = makeMessage({
        role: "assistant",
        blocks: [
          { type: "text", content: "Checking the carriers" },
          {
            type: "turn-cancelled",
            content: { cancelledAt: 1742860800000, cancelledBy: "user-1" },
          },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(screen.getByRole("status")).toHaveTextContent(
        "You cancelled this answer."
      );
      // Only the text block offers a pin.
      expect(
        screen.getAllByRole("button", { name: /pin result/i })
      ).toHaveLength(1);
    });

    // #270/#312: a persisted d3 block is rendered with its discriminated
    // blockRef so the widget can refresh itself through the message addresser.
    it("threads blockRef { messageId, blockIndex } to a persisted d3 block", () => {
      registerBlockRenderer("d3", (_b, ctx) => (
        <div data-testid="d3-blockref-stub">
          {ctx?.blockRef?.kind === "message"
            ? `${ctx.blockRef.messageId}:${ctx.blockRef.blockIndex}`
            : "no-message-ref"}
        </div>
      ));
      const message = makeMessage({
        id: "msg-42",
        role: "assistant",
        blocks: [
          { type: "text", content: "Here is your chart:" },
          { type: "d3", content: { program: "api.d3;", rows: [{ x: 1 }] } },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      // The d3 block is at index 1 of the message.
      expect(screen.getByTestId("d3-blockref-stub")).toHaveTextContent(
        "msg-42:1"
      );
    });

    // #1038: when a turn ends, its local copy carries the server's message id
    // but the local block list, so its indexes aren't the stored message's.
    // Until the refetch replaces it, its blocks get no blockRef (they draw the
    // live delivery, and send no refresh to the wrong block) and no pin.
    it("gives a local turn's blocks no blockRef and no pin", () => {
      registerBlockRenderer("d3", (_b, ctx) => (
        <div data-testid="d3-blockref-stub">
          {ctx?.blockRef?.kind === "message"
            ? `${ctx.blockRef.messageId}:${ctx.blockRef.blockIndex}`
            : "no-message-ref"}
        </div>
      ));
      const message = makeMessage({
        id: "msg-42",
        role: "assistant",
        blocks: [
          {
            type: "d3",
            content: {
              program: "api.d3;",
              rows: [{ x: 1 }],
              pipeline: {
                sql: "SELECT x",
                stationId: "s",
                organizationId: "o",
              },
            },
          },
        ],
      });
      render(
        <PortalMessageUI
          canPin
          local
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(screen.getByTestId("d3-blockref-stub")).toHaveTextContent(
        "no-message-ref"
      );
      expect(
        screen.queryByRole("button", { name: /pin result/i })
      ).not.toBeInTheDocument();
    });

    it("still hides registered blocks with empty content", () => {
      registerBlockRenderer("d3", () => <div data-testid="d3-widget-stub" />);
      const message = makeMessage({
        role: "assistant",
        blocks: [{ type: "d3", content: {} }],
      });
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(screen.queryByTestId("d3-widget-stub")).not.toBeInTheDocument();
    });
  });

  describe("pin dialog", () => {
    it("opens the name dialog when a pin button is clicked", () => {
      const message = makeMessage();
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /pin result/i }));
      expect(screen.getByText("Name this result")).toBeInTheDocument();
    });

    it("calls onPin with messageId, blockIndex, and name when confirmed", () => {
      const onPin = jest.fn(async () => {});
      const message = makeMessage();
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={onPin}
          onUnpin={jest.fn()}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /pin result/i }));
      fireEvent.change(screen.getByRole("textbox", { name: /name/i }), {
        target: { value: "My result" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^pin$/i }));
      expect(onPin).toHaveBeenCalledWith("msg-1", 0, "My result");
    });

    // #285: the confirm button used to be disabled on an empty name, which
    // gave no reason why. The house Form & Dialog Pattern submits and
    // explains instead — the button stays enabled and the field shows the
    // error. Behavior change, deliberate.
    it("blocks submission and explains when the name is empty", () => {
      const onPin = jest.fn(async () => {});
      const message = makeMessage();
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={onPin}
          onUnpin={jest.fn()}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /pin result/i }));
      const confirm = screen.getByRole("button", { name: /^pin$/i });
      expect(confirm).toBeEnabled();

      fireEvent.click(confirm);
      expect(onPin).not.toHaveBeenCalled();
      expect(screen.getByText(/name is required/i)).toBeInTheDocument();
    });

    it("keeps the dialog open when the pin fails (#285)", async () => {
      const onPin = jest.fn(async () => {
        throw new Error("nope");
      });
      const message = makeMessage();
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={onPin}
          onUnpin={jest.fn()}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /pin result/i }));
      fireEvent.change(screen.getByRole("textbox", { name: /name/i }), {
        target: { value: "Will fail" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^pin$/i }));

      await waitFor(() => expect(onPin).toHaveBeenCalled());
      // Previously the dialog closed regardless of the outcome.
      expect(screen.getByText("Name this result")).toBeInTheDocument();
    });

    it("closes the dialog when the pin succeeds", async () => {
      const onPin = jest.fn(async () => {});
      const message = makeMessage();
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={new Map()}
          onPin={onPin}
          onUnpin={jest.fn()}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /pin result/i }));
      fireEvent.change(screen.getByRole("textbox", { name: /name/i }), {
        target: { value: "Will succeed" },
      });
      fireEvent.click(screen.getByRole("button", { name: /^pin$/i }));

      await waitFor(() =>
        expect(screen.queryByText("Name this result")).not.toBeInTheDocument()
      );
    });
  });

  describe("pinned state", () => {
    it("shows filled pin icon for a pinned block", () => {
      const message = makeMessage({
        blocks: [{ type: "text", content: "Pinned content" }],
      });
      const pinnedBlocks = new Map([["msg-1:0", "result-1"]]);
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={pinnedBlocks}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.getByRole("button", { name: /unpin result/i })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /^pin result$/i })
      ).not.toBeInTheDocument();
    });

    it("calls onUnpin with portalResultId when unpin button is clicked", () => {
      const onUnpin = jest.fn();
      const message = makeMessage({
        blocks: [{ type: "text", content: "Pinned content" }],
      });
      const pinnedBlocks = new Map([["msg-1:0", "result-1"]]);
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={pinnedBlocks}
          onPin={jest.fn(async () => {})}
          onUnpin={onUnpin}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /unpin result/i }));
      expect(onUnpin).toHaveBeenCalledWith("result-1");
    });

    it("shows pin icon for unpinned blocks and unpin icon for pinned blocks in same message", () => {
      const message = makeMessage({
        blocks: [
          { type: "text", content: "Unpinned block" },
          { type: "text", content: "Pinned block" },
        ],
      });
      const pinnedBlocks = new Map([["msg-1:1", "result-2"]]);
      render(
        <PortalMessageUI
          canPin
          message={message}
          pinnedBlocks={pinnedBlocks}
          onPin={jest.fn(async () => {})}
          onUnpin={jest.fn()}
        />
      );
      expect(
        screen.getByRole("button", { name: /^pin result$/i })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /unpin result/i })
      ).toBeInTheDocument();
    });
  });

  describe("accessibility (#799)", () => {
    it("has no axe violations: a user message and an assistant message with a pinned and an unpinned block", async () => {
      const userMessage = makeMessage({
        id: "msg-0",
        role: "user",
        blocks: [{ type: "text", content: "Show me the customers" }],
      });
      const message = makeMessage({
        role: "assistant",
        blocks: [
          { type: "text", content: "Here is your answer" },
          {
            type: "data-table",
            content: { columns: ["name"], rows: [{ name: "Alice" }] },
          },
        ],
      });
      const { container } = render(
        <>
          <PortalMessageUI
            canPin
            message={userMessage}
            pinnedBlocks={new Map()}
            onPin={jest.fn(async () => {})}
            onUnpin={jest.fn()}
          />
          <PortalMessageUI
            canPin
            message={message}
            pinnedBlocks={new Map([[`${message.id}:0`, "pr-1"]])}
            onPin={jest.fn(async () => {})}
            onUnpin={jest.fn()}
          />
        </>
      );
      expect(await screen.findByText("Alice")).toBeInTheDocument();
      await expectNoAxeViolations(container);
    });
  });
});

// ── Container wiring (#286) ───────────────────────────────────────────
//
// The container is where the SDK swap lives, so it needs container-level
// coverage: unpin used to hand-roll `fetchWithAuth` here, which meant no
// mutation state and a rejection that went nowhere.

describe("PortalMessage container — unpin", () => {
  const renderContainer = (onPinChange = jest.fn()) => {
    const queryClient = new QueryClient();
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
    const message = makeMessage({
      blocks: [{ type: "text", content: "Pinned block" }],
    });
    const utils = render(
      <ToastContext.Provider value={mockToast}>
        <PortalMessage
          message={message}
          portalId="portal-1"
          pinnedBlocks={new Map([["msg-1:0", "result-9"]])}
          onPinChange={onPinChange}
        />
      </ToastContext.Provider>,
      { queryClient }
    );
    return { ...utils, invalidateSpy, onPinChange };
  };

  beforeEach(() => {
    mockRemove.mockReset().mockResolvedValue(undefined);
    mockToast.error.mockReset();
  });

  it("routes unpin through the SDK mutation with the pinned result id", async () => {
    renderContainer();

    fireEvent.click(screen.getByRole("button", { name: /unpin result/i }));

    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(1));
    expect(mockRemove).toHaveBeenCalledWith({ id: "result-9" });
  });

  it("invalidates the portal-results root and notifies the parent", async () => {
    const { invalidateSpy, onPinChange } = renderContainer();

    fireEvent.click(screen.getByRole("button", { name: /unpin result/i }));

    await waitFor(() => expect(onPinChange).toHaveBeenCalledTimes(1));
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: ["portalResults"],
    });
  });

  it("raises an error toast when the unpin fails", async () => {
    mockRemove.mockRejectedValue(new Error("boom"));
    const { invalidateSpy, onPinChange } = renderContainer();

    fireEvent.click(screen.getByRole("button", { name: /unpin result/i }));

    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    expect(mockToast.error.mock.calls[0][0]).toMatch(/could not unpin/i);
    // A failure must not look like a success.
    expect(onPinChange).not.toHaveBeenCalled();
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("offers Retry on the failure toast, which re-issues the mutation", async () => {
    mockRemove.mockRejectedValue(new Error("boom"));
    renderContainer();

    fireEvent.click(screen.getByRole("button", { name: /unpin result/i }));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());

    const action = mockToast.error.mock.calls[0][1]?.action;
    expect(action?.label).toBe("Retry");

    mockRemove.mockResolvedValue(undefined);
    action?.onClick();
    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(2));
  });
});

describe("PortalMessage container — model label (#1180)", () => {
  const renderWith = (message: PortalMessageResponse) =>
    render(
      <ToastContext.Provider value={mockToast}>
        <PortalMessage
          message={message}
          portalId="portal-1"
          pinnedBlocks={new Map()}
          onPinChange={jest.fn()}
        />
      </ToastContext.Provider>
    );

  it("names the model that wrote the turn, linking to the AI models settings", async () => {
    const { container } = renderWith(
      makeMessage({
        model: {
          modelId: "claude-sonnet-4-6",
          displayName: "Claude Sonnet 4.6",
          account: "platform",
        },
      })
    );
    expect(
      screen.getByRole("link", {
        name: "Claude Sonnet 4.6 · Portals AI. Open AI model settings",
      })
    ).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it("shows no label on a turn from before attribution", () => {
    renderWith(makeMessage({ model: null }));
    renderWith(makeMessage({ id: "msg-2" }));
    expect(
      screen.queryByRole("link", { name: /Open AI model settings/ })
    ).toBeNull();
  });
});
