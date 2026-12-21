import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";
import type { PortalResult } from "@portalai/core/models";
import type { UseMutationResult } from "@tanstack/react-query";
import type { ToastApi } from "../utils/toast.context";
import type { DisplayZone } from "@portalai/core/utils";

// #1407: a fixed viewer zone, so times render the same on any runner.
const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };

// ── Mocks (container tests, #286) ────────────────────────────────────

const mockRemove = jest.fn<(vars: { id: string }) => Promise<unknown>>();
const mockRename = jest.fn();
let currentGetQuery: Record<string, unknown> = {};
/** #640: the pin's live data query (shared by the view and its widget). */
const idleDataQuery = () => ({
  data: undefined,
  error: null as { code: string; message: string } | null,
  isFetching: false,
  dataUpdatedAt: 0,
  errorUpdatedAt: 0,
  refetch: jest.fn(),
});
let currentDataQuery = idleDataQuery();
let renamePending = false;

const mockGranteeSearch = jest.fn(async () => ({ options: [] }));
const mockSourcesRefetch = jest.fn();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    // #1115: the Tags dialog's picker.
    organizations: { current: () => ({ data: undefined }) },
    entityTags: {
      search: () => ({ onSearch: async () => [], labelMap: {} }),
    },
    // #1072: the favorite star renders in this view's header or rows.
    favorites: {
      set: () => ({ mutate: () => undefined, isPending: false }),
      unset: () => ({ mutate: () => undefined, isPending: false }),
    },
    tagAssignments: {
      list: () => ({ data: { tags: [] }, isLoading: false, isError: false }),
      assign: () => ({ mutate: () => undefined }),
      unassign: () => ({ mutate: () => undefined }),
    },
    portalResults: {
      get: () => currentGetQuery,
      rename: () =>
        ({
          mutate: mockRename,
          reset: jest.fn(),
          isPending: renamePending,
          error: null,
        }) as Partial<UseMutationResult>,
      remove: () =>
        ({
          mutateAsync: mockRemove,
          reset: jest.fn(),
          isPending: false,
          error: null,
        }) as Partial<UseMutationResult>,
      data: () => currentDataQuery,
      // #1248: the Data access dialog, the share line and viewer sources.
      exposure: () => ({ data: undefined, isLoading: false, error: null }),
      viewerSources: () => ({
        data: {
          sources: [
            {
              key: "deals",
              connectorEntityId: "e-1",
              entityLabel: "Deals",
              views: [{ id: "v-1", label: "Big deals" }],
              chosenViewId: null,
              effectiveViewId: "v-1",
            },
          ],
        },
        isLoading: false,
        error: null,
        refetch: mockSourcesRefetch,
      }),
      chooseViewerSource: () => ({ mutate: jest.fn(), reset: jest.fn() }),
      previewDefiner: () => ({
        mutate: jest.fn(),
        reset: jest.fn(),
        data: undefined,
        error: null,
      }),
      setDefiner: () => ({
        mutate: jest.fn(),
        reset: jest.fn(),
        isPending: false,
        error: null,
      }),
    },
    groups: { mine: () => ({ mutateAsync: jest.fn() }) },
    // useWidgetRefresh's message-branch endpoint (unused here, but the hook
    // instantiates both).
    portalSql: {
      widgetRefresh: () => ({ mutateAsync: jest.fn() }),
    },
    // #621: the container mounts ShareDialog, which instantiates these even
    // while closed (enabled:false). Stub them as inert query/mutation handles.
    members: { list: () => ({ data: undefined, isLoading: false }) },
    grants: {
      list: () => ({ data: undefined, isLoading: false }),
      share: () => ({
        mutate: jest.fn(),
        mutateAsync: jest.fn(),
        isPending: false,
        error: null,
      }),
      revoke: () => ({ mutate: jest.fn(), isPending: false, error: null }),
      // #845: the Share dialog's grantee search (stable, like the real one).
      grantees: () => ({ mutateAsync: mockGranteeSearch }),
    },
    // #599: ShareDialog also instantiates this (enabled only for stations).
    curatedViews: { list: () => ({ data: undefined, isLoading: false }) },
  },
  queryKeys: {
    portalResults: {
      root: ["portalResults"],
      get: (id: string) => ["pr", id],
      viewerSources: (id: string) => ["pr", id, "viewerSources"],
      exposure: (id: string) => ["pr", id, "exposure"],
    },
    grants: {
      root: ["grants"],
      list: (rt: string, rid: string) => ["grants", rt, rid],
    },
    curatedViews: { root: ["curatedViews"] },
  },
}));

const mockToast = {
  success: jest.fn<ToastApi["success"]>(),
  info: jest.fn<ToastApi["info"]>(),
  warning: jest.fn<ToastApi["warning"]>(),
  error: jest.fn<ToastApi["error"]>(),
  show: jest.fn<ToastApi["show"]>(),
  dismiss: jest.fn<ToastApi["dismiss"]>(),
  dismissAll: jest.fn<ToastApi["dismissAll"]>(),
};

const { render, screen, fireEvent, waitFor, within, expectNoAxeViolations } =
  await import("./test-utils");
const { QueryClient } = await import("@tanstack/react-query");
const { ToastContext } = await import("../utils/toast.context");
const { registerBlockRenderer } = await import("@portalai/core");
const { PinnedResultDetailUI, PinnedResultDetailView } =
  await import("../views/PinnedResultDetail.view");

const makePinnedResult = (
  overrides: Partial<PortalResult> = {}
): PortalResult => ({
  id: "result-1",
  organizationId: "org-1",
  stationId: "station-1",
  curatedViewId: null,
  connectorEntityId: null,
  portalId: "portal-1",
  messageId: null,
  blockIndex: null,
  name: "Revenue Summary",
  type: "text",
  content: { value: "Total revenue: **$1.2M**" },
  created: Date.now() - 3600000,
  createdBy: "user-1",
  definerPrincipalType: "user",
  definerPrincipalId: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  ...overrides,
});

const defaultProps = {
  result: makePinnedResult(),
  // #621: default to a full-capability caller so the action-exercising tests
  // still see Rename/Delete/Unpin; the read-only gating is covered separately.
  canShare: true,
  canWrite: true,
  canDelete: true,
  onRenameClick: jest.fn(),
  onDeleteClick: jest.fn(),
  onUnpin: jest.fn(),
  // #1127: the viewer can open the source portal (their own, or granted).
  canOpenPortal: true,
  onNavigate: jest.fn(),
};

describe("PinnedResultDetailUI", () => {
  // #1115: the container builds the Tags row; the UI appends it last.
  it("appends the tags row it's given to its metadata list", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        tagsItem={{
          label: "Tags",
          value: <span data-testid="tags-row">Finance</span>,
        }}
      />
    );
    expect(screen.getByText("Tags")).toBeInTheDocument();
    expect(screen.getByTestId("tags-row")).toBeInTheDocument();
  });

  // #1072: the container fills the star slot; the UI puts it by the h1.
  it("renders the title action beside the heading", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        titleAction={<button type="button">Favorite it</button>}
      />
    );
    const h1 = screen.getByRole("heading", { level: 1 });
    const star = screen.getByRole("button", { name: "Favorite it" });
    expect(h1).not.toContainElement(star);
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("should render result name and type chip", () => {
    render(<PinnedResultDetailUI zone={NY} {...defaultProps} />);
    expect(
      screen.getByRole("heading", { name: "Revenue Summary" })
    ).toBeInTheDocument();
    expect(screen.getByText("Text")).toBeInTheDocument();
  });

  // #1144: content its renderer can't draw fails in its section, not the page.
  describe("content that can't render", () => {
    const broken = makePinnedResult({
      type: "data-table",
      // A shape the table can't draw: columns must be an array.
      content: { columns: 5, rows: [] } as unknown as PortalResult["content"],
    });
    let consoleError: ReturnType<typeof jest.spyOn>;
    beforeEach(() => {
      // React and the boundary both log the caught error.
      consoleError = jest.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => consoleError.mockRestore());

    it("keeps the header and its actions, and shows the error with Retry", async () => {
      const { container } = render(
        <PinnedResultDetailUI zone={NY} {...defaultProps} result={broken} />
      );
      expect(
        screen.getByRole("heading", { level: 1, name: /Revenue Summary/ })
      ).toBeInTheDocument();
      expect(screen.getByRole("button", { name: /Unpin/ })).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "More actions" })
      ).toBeInTheDocument();
      const section = screen.getByTestId("result-content");
      expect(section).toHaveTextContent("Couldn't load this result.");
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
      await expectNoAxeViolations(container);
    });

    it("tries again on Retry, keeping focus in the section when it fails again", async () => {
      const { default: userEvent } =
        await import("@testing-library/user-event");
      render(
        <PinnedResultDetailUI zone={NY} {...defaultProps} result={broken} />
      );
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      // Still broken: the error is back, and focus stayed in the section
      // (not lost to the page), with Retry its next Tab.
      expect(
        screen.getByRole("region", { name: "Revenue Summary content" })
      ).toHaveFocus();
      expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    });

    it("lands focus on the content when Retry draws it", async () => {
      const { default: userEvent } =
        await import("@testing-library/user-event");
      // Content that throws until the glitch passes. (A throw-once renderer
      // wouldn't do: React itself re-renders once after an error.)
      let glitching = true;
      registerBlockRenderer("flaky-1144", () => {
        if (glitching) throw new Error("glitch");
        return <p>Drawn</p>;
      });
      const flaky = makePinnedResult({
        type: "flaky-1144" as PortalResult["type"],
        content: { value: 1 } as unknown as PortalResult["content"],
      });
      render(
        <PinnedResultDetailUI zone={NY} {...defaultProps} result={flaky} />
      );
      expect(
        screen.getByText("Couldn't load this result.")
      ).toBeInTheDocument();
      glitching = false;
      await userEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(screen.getByText("Drawn")).toBeInTheDocument();
      expect(
        screen.getByRole("region", { name: "Revenue Summary content" })
      ).toHaveFocus();
    });

    it("gives new content a fresh attempt without Retry", () => {
      const { rerender } = render(
        <PinnedResultDetailUI zone={NY} {...defaultProps} result={broken} />
      );
      expect(
        screen.getByText("Couldn't load this result.")
      ).toBeInTheDocument();
      // The same pin, refetched with content that draws.
      rerender(
        <PinnedResultDetailUI
          zone={NY}
          {...defaultProps}
          result={{ ...broken, content: { columns: ["a"], rows: [{ a: 1 }] } }}
        />
      );
      expect(screen.queryByText("Couldn't load this result.")).toBeNull();
      expect(screen.getByText("Table")).toBeInTheDocument();
    });

    it("lets a data refusal replace the render error", () => {
      const { rerender } = render(
        <PinnedResultDetailUI zone={NY} {...defaultProps} result={broken} />
      );
      expect(
        screen.getByText("Couldn't load this result.")
      ).toBeInTheDocument();
      rerender(
        <PinnedResultDetailUI
          zone={NY}
          {...defaultProps}
          result={broken}
          dataRefusal="access-lost"
          dataRefusalMessage="You no longer have access to this pin's data."
        />
      );
      expect(screen.queryByText("Couldn't load this result.")).toBeNull();
      expect(
        screen.getByText("You no longer have access to this pin's data.")
      ).toBeInTheDocument();
    });

    it("starts clean on another pin", () => {
      const { rerender } = render(
        <PinnedResultDetailUI zone={NY} {...defaultProps} result={broken} />
      );
      expect(
        screen.getByText("Couldn't load this result.")
      ).toBeInTheDocument();
      rerender(
        <PinnedResultDetailUI
          zone={NY}
          {...defaultProps}
          result={makePinnedResult({ id: "result-2" })}
        />
      );
      expect(screen.queryByText("Couldn't load this result.")).toBeNull();
    });
  });

  it("should render Table chip for data-table type", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({
          type: "data-table",
          content: { columns: ["a"], rows: [{ a: 1 }] },
        })}
      />
    );
    expect(screen.getByText("Table")).toBeInTheDocument();
  });

  // ── #312: durable viz kinds ────────────────────────────────────────

  it("renders Chart / Map chips for d3 / geo types", () => {
    const { unmount } = render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({
          type: "d3",
          content: { program: "api.svg;", rows: [] },
        })}
      />
    );
    expect(screen.getByText("Chart")).toBeInTheDocument();
    unmount();

    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({
          type: "geo",
          content: { layers: [] },
        })}
      />
    );
    expect(screen.getByText("Map")).toBeInTheDocument();
  });

  it("threads a pin blockRef to the block renderer, over an empty binding (#640)", () => {
    registerBlockRenderer("d3", (b, ctx) => (
      <div data-testid="pin-blockref-stub">
        {ctx?.blockRef?.kind === "pin"
          ? `${ctx.blockRef.portalResultId}:${ctx?.dataUpdatedAt}:${JSON.stringify(
              (b.content as { rows?: unknown }).rows
            )}`
          : "no-pin-ref"}
      </div>
    ));
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({
          type: "d3",
          created: 424242,
          content: { program: "api.svg;", pipeline: { sql: "SELECT 1" } },
        })}
      />
    );
    // The pin stores no rows; its widget renders the live delivery.
    expect(screen.getByTestId("pin-blockref-stub")).toHaveTextContent(
      "result-1:424242:[]"
    );
  });

  it("marks a tombstoned source portal instead of offering the link", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({ portalId: null })}
      />
    );
    expect(screen.getByText(/portal deleted/i)).toBeInTheDocument();
  });

  /**
   * #349: the page-level refresh control is gone. It existed only because
   * `data-table` was the one pinnable type without widget-level refresh;
   * now every refreshable type owns its own cue, button, and degraded state
   * via the pin `blockRef`. Keeping both duplicated the chrome and
   * double-fired the mount auto-refresh against the per-org rate cap.
   */
  it("renders no page-level refresh control — the widget owns it", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({
          type: "data-table",
          content: { columns: ["a"], rows: [{ a: 1 }] },
        })}
      />
    );
    expect(screen.queryByRole("button", { name: /refresh data/i })).toBeNull();
    expect(screen.queryByTestId("pinned-refresh-error")).toBeNull();
    // The stored snapshot still renders, threaded to the widget below.
    expect(screen.getByTestId("result-content")).toBeInTheDocument();
  });

  it("should render relative created timestamp", () => {
    render(<PinnedResultDetailUI zone={NY} {...defaultProps} />);
    expect(screen.getByText("1h ago")).toBeInTheDocument();
  });

  it("should render text content", () => {
    render(<PinnedResultDetailUI zone={NY} {...defaultProps} />);
    expect(screen.getByTestId("result-content")).toBeInTheDocument();
  });

  it("should render breadcrumbs with Dashboard and Pinned Results links", () => {
    render(<PinnedResultDetailUI zone={NY} {...defaultProps} />);
    expect(screen.getByText("Dashboard")).toBeInTheDocument();
    expect(screen.getByText("Pinned Results")).toBeInTheDocument();
    // "Revenue Summary" appears in both breadcrumb and heading
    expect(
      screen.getAllByText("Revenue Summary").length
    ).toBeGreaterThanOrEqual(2);
  });

  // #789: the dialogs belong to the container; the UI only asks for them.
  it("asks to open the rename dialog from the actions menu", () => {
    const onRenameClick = jest.fn();
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        onRenameClick={onRenameClick}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Rename/i }));
    expect(onRenameClick).toHaveBeenCalledTimes(1);
  });

  it("asks to open the delete confirmation from the actions menu", () => {
    const onDeleteClick = jest.fn();
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        onDeleteClick={onDeleteClick}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete/i }));
    expect(onDeleteClick).toHaveBeenCalledTimes(1);
  });

  // #789: Unpin and Delete share one remove request. While it's in flight
  // neither can start again, so opening Delete can't reset (and lose track
  // of) a running Unpin.
  it("disables Unpin and Delete while the pin is being removed", () => {
    const onUnpin = jest.fn();
    const onDeleteClick = jest.fn();
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        canDelete
        removing
        onUnpin={onUnpin}
        onDeleteClick={onDeleteClick}
      />
    );
    const unpin = screen.getByTestId("unpin-btn");
    expect(unpin).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(unpin);
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete/i }));
    expect(onUnpin).not.toHaveBeenCalled();
    expect(onDeleteClick).not.toHaveBeenCalled();
  });

  describe("a pin of a view or an entity (#1389)", () => {
    const viewPin = makePinnedResult({
      stationId: null,
      portalId: null,
      curatedViewId: "cv-1",
      type: "data-table",
      content: {},
    });
    const sourceProps = {
      ...defaultProps,
      result: viewPin,
    };

    it("links its source for a reader who can open it", async () => {
      const { container } = render(
        <PinnedResultDetailUI
          zone={NY}
          {...sourceProps}
          source={{
            kind: "curated_view",
            name: "Big deals",
            deleted: false,
            href: "/views/cv-1",
          }}
        />
      );
      const link = screen.getByTestId("pin-source-link");
      expect(link).toHaveTextContent("Big deals");
      expect(link).toHaveAttribute("href", "/views/cv-1");
      expect(screen.queryByText("Portal deleted")).toBeNull();
      await expectNoAxeViolations(container);
    });

    it("names its source as text for a reader who can't open it", () => {
      render(
        <PinnedResultDetailUI
          zone={NY}
          {...sourceProps}
          source={{
            kind: "curated_view",
            name: "Big deals",
            deleted: false,
            href: null,
          }}
        />
      );
      expect(screen.getByText("Big deals")).toBeInTheDocument();
      expect(screen.queryByTestId("pin-source-link")).toBeNull();
    });

    it("says its source was deleted", () => {
      render(
        <PinnedResultDetailUI
          zone={NY}
          {...sourceProps}
          source={{
            kind: "connector_entity",
            name: "Deals",
            deleted: true,
            href: null,
          }}
        />
      );
      expect(screen.getByText("Entity deleted")).toBeInTheDocument();
    });

    it("offers no Open Portal", () => {
      render(
        <PinnedResultDetailUI
          zone={NY}
          {...sourceProps}
          source={{
            kind: "curated_view",
            name: "Big deals",
            deleted: false,
            href: "/views/cv-1",
          }}
        />
      );
      fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
      expect(
        screen.queryByRole("menuitem", { name: "Open Portal" })
      ).toBeNull();
    });

    it("shows the deleted-source notice in place of its data", () => {
      render(
        <PinnedResultDetailUI
          zone={NY}
          {...sourceProps}
          dataRefusal="source-deleted"
        />
      );
      expect(screen.getByTestId("pinned-source-deleted")).toHaveTextContent(
        "This pin's source was deleted."
      );
    });
  });

  // #1139: "Open Portal" with the portal icon, like every way to continue a
  // portal, and a link, since it changes the route.
  it("should render Open Portal in actions menu when portalId is present", () => {
    render(<PinnedResultDetailUI zone={NY} {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    const item = screen.getByRole("menuitem", { name: "Open Portal" });
    expect(item.tagName).toBe("A");
    expect(item.querySelector("svg")).not.toBeNull();
    expect(item.querySelector('[data-testid="OpenInNewIcon"]')).toBeNull();
  });

  it("should link Open Portal to the pin's portal", () => {
    render(<PinnedResultDetailUI zone={NY} {...defaultProps} />);
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    expect(
      screen.getByRole("menuitem", { name: "Open Portal" })
    ).toHaveAttribute("href", "/portals/portal-1");
  });

  it("should link Open Portal to the pin's message when present on the result", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({ messageId: "msg-42", blockIndex: 0 })}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    expect(
      screen.getByRole("menuitem", { name: "Open Portal" })
    ).toHaveAttribute("href", "/portals/portal-1#msg-42");
  });

  it("should call onUnpin when Unpin button is clicked", () => {
    const onUnpin = jest.fn();
    render(
      <PinnedResultDetailUI zone={NY} {...defaultProps} onUnpin={onUnpin} />
    );
    fireEvent.click(screen.getByTestId("unpin-btn"));
    expect(onUnpin).toHaveBeenCalled();
  });

  it("#1127: hides Open Portal when the viewer can't open that portal", () => {
    render(
      <PinnedResultDetailUI zone={NY} {...defaultProps} canOpenPortal={false} />
    );
    expect(
      screen.queryByRole("menuitem", { name: "Open Portal" })
    ).not.toBeInTheDocument();
  });

  it("should not render Open Portal button when portalId is null", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        result={makePinnedResult({ portalId: null })}
      />
    );
    expect(screen.queryByTestId("open-portal-btn")).not.toBeInTheDocument();
  });

  // ── #621: per-object capability gating of the action affordances ──────

  it("hides Unpin, and the Rename/Delete/Share actions, for a read-only grantee", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        canShare={false}
        canWrite={false}
        canDelete={false}
      />
    );
    // Unpin (a delete) is hidden.
    expect(screen.queryByTestId("unpin-btn")).not.toBeInTheDocument();
    // The actions menu carries only Open Portal — no Rename/Delete/Share.
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    expect(
      screen.queryByRole("menuitem", { name: /Rename/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /Delete/i })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /Share/i })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Open Portal" })
    ).toBeInTheDocument();
  });

  it("shows Rename but not Delete/Unpin for a read-write (non-delete) grantee", () => {
    render(
      <PinnedResultDetailUI
        zone={NY}
        {...defaultProps}
        canShare={false}
        canWrite={true}
        canDelete={false}
      />
    );
    expect(screen.queryByTestId("unpin-btn")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    expect(
      screen.getByRole("menuitem", { name: /Rename/i })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: /Delete/i })
    ).not.toBeInTheDocument();
  });
});

// ── Container wiring (#286) ───────────────────────────────────────────
//
// "Unpin" and the confirm-dialog "Delete" were two byte-identical
// hand-rolled `fetchWithAuth` calls. Both now route through one handler on
// the SDK mutation, so both paths need container-level coverage.

describe("PinnedResultDetailView container — live data (#640)", () => {
  const sharedPin = (
    viewerIsDefiner = false,
    extra: Record<string, unknown> = {}
  ) => ({
    data: {
      portalResult: {
        ...makePinnedResult({
          id: "result-live-1",
          type: "data-table",
          content: {
            columns: ["a"],
            pipeline: {
              sql: "SELECT a FROM t",
              stationId: "st-1",
              organizationId: "org-1",
            },
          },
        }),
        mode: "user",
        definer: { id: "user-9", displayName: "Ada Lovelace" },
        viewerIsDefiner,
        capabilities: {
          read: true,
          write: false,
          delete: false,
          share: false,
          publish: false,
        },
        ...extra,
      },
    },
    isLoading: false,
    error: null,
  });
  const renderView = () =>
    render(
      <ToastContext.Provider value={mockToast}>
        <PinnedResultDetailView portalResultId="result-live-1" />
      </ToastContext.Provider>,
      { queryClient: new QueryClient() }
    );

  beforeEach(() => {
    jest.clearAllMocks();
    currentDataQuery = idleDataQuery();
  });

  it("names the definer for a sharee", async () => {
    currentGetQuery = sharedPin();
    renderView();
    expect(await screen.findByTestId("pin-access-label")).toHaveTextContent(
      "Ada Lovelace's"
    );
  });

  it("tells the definer the pin runs with their own access", async () => {
    currentGetQuery = sharedPin(true);
    renderView();
    expect(await screen.findByTestId("pin-access-label")).toHaveTextContent(
      "Yours"
    );
  });

  // #1248
  const ALL_CAPS = {
    read: true,
    write: true,
    delete: true,
    share: true,
    publish: true,
  };

  it("offers Data access only to a caller who may change it", async () => {
    currentGetQuery = sharedPin();
    const { unmount } = renderView();
    await screen.findByTestId("result-content");
    // With every action hidden there's no menu to open at all.
    const more = screen.queryByRole("button", { name: /More actions/i });
    if (more) fireEvent.click(more);
    expect(screen.queryByRole("menuitem", { name: "Data access" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Data access" })).toBeNull();
    unmount();
    currentGetQuery = sharedPin(false, { capabilities: ALL_CAPS });
    renderView();
    await screen.findByTestId("result-content");
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Data access" }));
    expect(
      await screen.findByRole("dialog", { name: "Data access" })
    ).toBeInTheDocument();
  });

  it("warns that a deleted group shows no data, and lets a publisher choose another access", async () => {
    currentGetQuery = sharedPin(false, {
      mode: "group",
      definer: { id: "g-1", displayName: "", deleted: true },
      capabilities: ALL_CAPS,
    });
    currentDataQuery = {
      ...idleDataQuery(),
      error: { code: "PORTAL_RESULT_DEFINER_GROUP_DELETED", message: "x" },
    };
    renderView();
    expect(await screen.findByTestId("pin-access-label")).toHaveTextContent(
      "A deleted group (no data)"
    );
    fireEvent.click(
      within(screen.getByTestId("pinned-definer-group-deleted")).getByRole(
        "button",
        { name: "Choose access" }
      )
    );
    expect(
      await screen.findByRole("dialog", { name: "Data access" })
    ).toBeInTheDocument();
  });

  it("says the group is deleted when the data learns it before the pin does", async () => {
    // The pin was read while its group lived; the data read came after.
    currentGetQuery = sharedPin(false, {
      mode: "group",
      definer: { id: "g-1", displayName: "Finance analysts" },
      capabilities: ALL_CAPS,
    });
    currentDataQuery = {
      ...idleDataQuery(),
      error: {
        code: "PORTAL_RESULT_DEFINER_GROUP_DELETED",
        message: "The group this pin's data is shown as was deleted.",
      },
    };
    renderView();
    const label = await screen.findByTestId("pin-access-label");
    expect(label).toHaveTextContent("A deleted group (no data)");
    expect(label).not.toHaveTextContent("Finance analysts");
  });

  it("drops the source link when the data learns the view was deleted before the pin does (#1389)", async () => {
    // The pin was read while its view lived; the data read came after.
    currentGetQuery = sharedPin(false, {
      curatedViewId: "cv-1",
      sourceName: "Big deals",
      sourceDeleted: false,
      sourceReadable: true,
    });
    currentDataQuery = {
      ...idleDataQuery(),
      error: { code: "PORTAL_RESULT_SOURCE_DELETED", message: "x" },
    };
    renderView();
    expect(await screen.findByText("View deleted")).toBeInTheDocument();
    expect(screen.queryByTestId("pin-source-link")).toBeNull();
  });

  it("re-reads the reader's sources when the pin's data answers again (#1389)", async () => {
    // A share revoked between reads: Refresh re-reads the data, and the
    // picker must not keep naming the view the reader lost.
    currentGetQuery = sharedPin(true, { mode: "viewer", definer: undefined });
    const tree = () => (
      <ToastContext.Provider value={mockToast}>
        <PinnedResultDetailView portalResultId="result-live-1" />
      </ToastContext.Provider>
    );
    const { rerender } = render(tree(), { queryClient: new QueryClient() });
    await screen.findByTestId("viewer-source-deals");
    expect(mockSourcesRefetch).not.toHaveBeenCalled();
    currentDataQuery = { ...idleDataQuery(), dataUpdatedAt: 2 };
    rerender(tree());
    await waitFor(() => expect(mockSourcesRefetch).toHaveBeenCalledTimes(1));
    currentDataQuery = {
      ...idleDataQuery(),
      dataUpdatedAt: 2,
      errorUpdatedAt: 3,
    };
    rerender(tree());
    await waitFor(() => expect(mockSourcesRefetch).toHaveBeenCalledTimes(2));
  });

  it("shows a reader the sources of a pin that runs as each viewer", async () => {
    currentGetQuery = sharedPin(true, { mode: "viewer", definer: undefined });
    renderView();
    expect(await screen.findByTestId("pin-access-label")).toHaveTextContent(
      "Each viewer"
    );
    expect(screen.getByTestId("viewer-source-deals")).toHaveTextContent(
      "Big deals"
    );
  });

  it("shows a neutral notice, and no definer, when the data is unavailable", async () => {
    currentGetQuery = sharedPin();
    currentDataQuery = {
      ...idleDataQuery(),
      error: {
        code: "PORTAL_RESULT_DATA_UNAVAILABLE",
        message: "This pin's data isn't available.",
      },
    };
    renderView();
    expect(
      await screen.findByTestId("pinned-data-unavailable")
    ).toHaveTextContent("This pin's data isn't available.");
    expect(screen.queryByTestId("pin-access-label")).toBeNull();
  });

  it("tells a caller who manages the pin why, in the server's words", async () => {
    currentGetQuery = sharedPin(true);
    currentDataQuery = {
      ...idleDataQuery(),
      error: {
        code: "PORTAL_RESULT_DEFINER_ACCESS_LOST",
        message: "You no longer have access to the data behind this pin.",
      },
    };
    renderView();
    expect(
      await screen.findByTestId("pinned-definer-access-lost")
    ).toHaveTextContent(
      "You no longer have access to the data behind this pin."
    );
  });

  it("asks for a re-pin when the pin has no stored query", async () => {
    currentGetQuery = sharedPin(true);
    currentDataQuery = {
      ...idleDataQuery(),
      error: { code: "PORTAL_RESULT_NOT_REEXECUTABLE", message: "x" },
    };
    renderView();
    expect(
      await screen.findByTestId("pinned-not-reexecutable")
    ).toHaveTextContent(/re-pin/i);
  });

  // #1081: the notice comes from the content component the dashboard's
  // tiles share, inside the page's content section.
  it("shows the refusal inside the page's content section", async () => {
    currentGetQuery = sharedPin(true);
    currentDataQuery = {
      ...idleDataQuery(),
      error: { code: "PORTAL_RESULT_DATA_UNAVAILABLE", message: "x" },
    };
    renderView();
    const section = await screen.findByTestId("result-content");
    expect(section).toContainElement(
      screen.getByTestId("pinned-data-unavailable")
    );
  });
});

describe("PinnedResultDetailView container — remove", () => {
  const renderContainer = () => {
    const queryClient = new QueryClient();
    const invalidateSpy = jest.spyOn(queryClient, "invalidateQueries");
    const utils = render(
      <ToastContext.Provider value={mockToast}>
        <PinnedResultDetailView portalResultId="result-1" />
      </ToastContext.Provider>,
      { queryClient }
    );
    return { ...utils, invalidateSpy };
  };

  beforeEach(() => {
    jest.clearAllMocks();
    mockRemove.mockReset().mockResolvedValue(undefined);
    currentGetQuery = {
      data: {
        // #621/#688: the container gates Unpin/Delete on the pin's
        // server-computed capabilities.
        portalResult: {
          ...makePinnedResult(),
          definer: { id: "user-1", displayName: "Test User" },
          viewerIsDefiner: true,
          capabilities: { read: true, write: true, delete: true, share: true },
        },
      },
      isLoading: false,
      error: null,
    };
  });

  it("routes Unpin through the SDK mutation", async () => {
    renderContainer();

    fireEvent.click(screen.getByTestId("unpin-btn"));

    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(1));
    expect(mockRemove).toHaveBeenCalledWith({ id: "result-1" });
  });

  it("routes the Delete confirmation through the same mutation", async () => {
    renderContainer();

    // Delete lives behind the actions menu, then a confirm dialog.
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete/i }));
    fireEvent.click(screen.getByTestId("delete-confirm"));

    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(1));
    expect(mockRemove).toHaveBeenCalledWith({ id: "result-1" });
  });

  it("invalidates the portal-results root on success", async () => {
    const { invalidateSpy } = renderContainer();

    fireEvent.click(screen.getByTestId("unpin-btn"));

    await waitFor(() =>
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["portalResults"],
      })
    );
  });

  it("raises an error toast and stays put when the remove fails", async () => {
    mockRemove.mockRejectedValue(new Error("boom"));
    const { invalidateSpy } = renderContainer();

    fireEvent.click(screen.getByTestId("unpin-btn"));

    await waitFor(() => expect(mockToast.error).toHaveBeenCalledTimes(1));
    expect(mockToast.error.mock.calls[0][0]).toMatch(/could not remove/i);
    // The result still exists, so no cache churn and no navigation away.
    expect(invalidateSpy).not.toHaveBeenCalled();
    expect(screen.getByTestId("unpin-btn")).toBeInTheDocument();
  });

  it("offers Retry on the failure toast", async () => {
    mockRemove.mockRejectedValue(new Error("boom"));
    renderContainer();

    fireEvent.click(screen.getByTestId("unpin-btn"));
    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());

    const action = mockToast.error.mock.calls[0][1]?.action;
    expect(action?.label).toBe("Retry");

    mockRemove.mockResolvedValue(undefined);
    action?.onClick();
    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(2));
  });

  // #789: rename is a form dialog. It sends the trimmed name, and stays
  // open until the request succeeds.
  it("renames through the dialog on a real Enter", async () => {
    const user = userEvent.setup();
    renderContainer();
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Rename/i }));
    const field = await screen.findByRole("textbox", { name: /name/i });
    await user.clear(field);
    await user.type(field, "Updated Name{Enter}");
    expect(mockRename).toHaveBeenCalledTimes(1);
    expect(mockRename.mock.calls[0][0]).toEqual({ name: "Updated Name" });
  });

  it("blocks an empty name with a field error", async () => {
    const user = userEvent.setup();
    renderContainer();
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Rename/i }));
    const field = await screen.findByRole("textbox", { name: /name/i });
    await user.clear(field);
    await user.type(field, "{Enter}");
    expect(await screen.findByText("Name is required")).toBeInTheDocument();
    expect(mockRename).not.toHaveBeenCalled();
  });

  it("keeps the delete dialog open when the delete fails, without a toast", async () => {
    mockRemove.mockRejectedValue(new Error("boom"));
    renderContainer();
    fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete/i }));
    fireEvent.click(screen.getByTestId("delete-confirm"));
    await waitFor(() => expect(mockRemove).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Delete Pinned Result")).toBeInTheDocument();
    expect(mockToast.error).not.toHaveBeenCalled();
  });

  // #789: the old dialog's Enter handler called submit even while Save was
  // disabled for a pending rename, so a second Enter sent a second PATCH.
  it("sends nothing on Enter while a rename is pending", async () => {
    const user = userEvent.setup();
    renamePending = true;
    try {
      renderContainer();
      fireEvent.click(screen.getByRole("button", { name: /More actions/i }));
      fireEvent.click(screen.getByRole("menuitem", { name: /Rename/i }));
      const field = await screen.findByRole("textbox", { name: /name/i });
      await user.type(field, "x{Enter}{Enter}");
      expect(screen.getByRole("button", { name: "Saving..." })).toHaveAttribute(
        "aria-disabled",
        "true"
      );
      expect(mockRename).not.toHaveBeenCalled();
    } finally {
      renamePending = false;
    }
  });
});
