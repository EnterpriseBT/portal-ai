import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";

const { render, screen, expectNoAxeViolations, within } =
  await import("./test-utils");
const { PinAccessSettingUI } =
  await import("../components/PinAccessSetting.component");

const GROUPS = [
  { value: "g-1", label: "Finance analysts" },
  { value: "g-2", label: "Field operations" },
];

const props = () => ({
  mode: "user" as const,
  definerName: "Ana",
  viewerIsDefiner: true,
  canPublish: true,
  canWrite: true,
  onSearchGroups: jest.fn(async (q: string) =>
    GROUPS.filter((g) => g.label.toLowerCase().includes(q.toLowerCase()))
  ),
  onReview: jest.fn(),
});

describe("PinAccessSettingUI (#1248)", () => {
  const user = userEvent.setup();

  it.each([
    [{ mode: "user", viewerIsDefiner: true }, /as you see it/],
    [{ mode: "user", viewerIsDefiner: false }, /as Ana sees it/],
    [
      { mode: "group", definerName: "Finance analysts" },
      /Published as Finance analysts/,
    ],
    [{ mode: "group", groupDeleted: true }, /group that was deleted/],
    [{ mode: "viewer", definerName: null }, /data they can read themselves/],
  ] as const)("says how the pin runs now (%o)", (overrides, text) => {
    render(<PinAccessSettingUI {...props()} {...overrides} />);
    expect(screen.getByTestId("pin-access-current")).toHaveTextContent(text);
  });

  it("has no axe violations", async () => {
    const { container } = render(<PinAccessSettingUI {...props()} />);
    await expectNoAxeViolations(container);
  });

  it("hides the person and group choices without publish", () => {
    render(<PinAccessSettingUI {...props()} canPublish={false} />);
    expect(screen.queryByRole("radio", { name: "My access" })).toBeNull();
    expect(
      screen.queryByRole("radio", { name: "A group's access" })
    ).toBeNull();
    expect(
      screen.getByRole("radio", { name: "Each viewer's own access" })
    ).toBeInTheDocument();
  });

  it("hides each viewer without write, and every choice without either", () => {
    const { unmount } = render(
      <PinAccessSettingUI {...props()} canWrite={false} />
    );
    expect(
      screen.queryByRole("radio", { name: "Each viewer's own access" })
    ).toBeNull();
    unmount();
    render(
      <PinAccessSettingUI {...props()} canWrite={false} canPublish={false} />
    );
    expect(screen.queryByRole("radiogroup")).toBeNull();
    expect(screen.queryByTestId("pin-access-review")).toBeNull();
    expect(screen.getByTestId("pin-access-current")).toBeInTheDocument();
  });

  it("disables each viewer with its reason", () => {
    render(
      <PinAccessSettingUI
        {...props()}
        viewerUnavailableReason="A text pin has no data to show."
      />
    );
    const radio = screen.getByRole("radio", {
      name: "Each viewer's own access",
    });
    expect(radio).toBeDisabled();
    expect(radio).toHaveAccessibleDescription(
      "A text pin has no data to show."
    );
  });

  it("reviews a change to each viewer", async () => {
    const p = props();
    render(<PinAccessSettingUI {...p} />);
    const review = screen.getByTestId("pin-access-review");
    expect(review).toHaveAttribute("aria-disabled", "true");
    await user.click(
      screen.getByRole("radio", { name: "Each viewer's own access" })
    );
    await user.click(review);
    expect(p.onReview).toHaveBeenCalledWith({ type: "viewer" }, "each viewer");
  });

  it("won't review the access the pin already runs with", async () => {
    const p = props();
    render(<PinAccessSettingUI {...p} />);
    await user.click(screen.getByRole("radio", { name: "My access" }));
    const review = screen.getByTestId("pin-access-review");
    expect(review).toHaveAttribute("aria-disabled", "true");
    expect(review).toHaveAccessibleDescription(/already runs this way/);
    await user.click(review);
    expect(p.onReview).not.toHaveBeenCalled();
  });

  it("searches the caller's groups and reviews the one chosen", async () => {
    const p = props();
    render(<PinAccessSettingUI {...p} />);
    await user.click(screen.getByRole("radio", { name: "A group's access" }));
    const review = screen.getByTestId("pin-access-review");
    expect(review).toHaveAccessibleDescription(/Choose a group/);
    const picker = screen.getByRole("combobox", { name: "Group" });
    await user.type(picker, "fin");
    const listbox = await screen.findByRole("listbox");
    await user.click(
      await within(listbox).findByRole("option", { name: "Finance analysts" })
    );
    expect(p.onSearchGroups).toHaveBeenCalled();
    await user.click(review);
    expect(p.onReview).toHaveBeenCalledWith(
      { type: "group", groupId: "g-1" },
      "Finance analysts"
    );
  });
});
