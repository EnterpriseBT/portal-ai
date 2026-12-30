/**
 * Settings → Units' container (#1349): its read, its writes through the
 * units SDK, and how a unit in use reaches the delete dialog. The SDK is
 * mocked; each component's own behaviour is covered by its UI test.
 */
import { jest } from "@jest/globals";

import type { OrgUnit } from "@portalai/core/models";

type Mutation = {
  mutateAsync: jest.Mock<(...args: unknown[]) => Promise<unknown>>;
  reset: jest.Mock;
  isPending: boolean;
  error: unknown;
};
const mutation = (): Mutation => ({
  mutateAsync: jest.fn<(...args: unknown[]) => Promise<unknown>>(),
  reset: jest.fn(),
  isPending: false,
  error: null,
});
let create = mutation();
let update = mutation();
let remove = mutation();
const mockList = jest.fn();
const mockCan = jest.fn<(action: string) => boolean>();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    units: {
      list: mockList,
      create: () => create,
      update: () => update,
      remove: () => remove,
    },
  },
}));
jest.unstable_mockModule("../utils/use-capabilities.util", () => ({
  useCapabilities: () => ({
    roles: [],
    can: mockCan,
    canOnResource: () => false,
    capabilitiesKnown: true,
  }),
}));

const { render, screen, within, waitFor, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { UnitsTab } = await import("../components/UnitsTab.component");
const { ApiError } = await import("../utils/api.util");
const { unitSaveKeys } = await import("../api/units.api");

const unit = (id: string, key: string, label: string, suffix: string) =>
  ({
    id,
    organizationId: "org-1",
    key,
    label,
    suffix,
    created: 1,
    createdBy: "user-1",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  }) satisfies OrgUnit;
const DESKS = unit("u1", "desk", "Desks", "desks");
const BEDS = unit("u2", "bed", "Beds", "beds");

const query = <T,>(data: T) => ({
  data,
  error: null,
  isLoading: false,
  isError: false,
  isSuccess: true,
});

describe("UnitsTab (#1349)", () => {
  const user = userEvent.setup();

  beforeEach(() => {
    create = mutation();
    update = mutation();
    remove = mutation();
    mockCan.mockImplementation((action) => action === "org.write");
    mockList.mockReturnValue(query({ units: [DESKS, BEDS], total: 2 }));
  });

  it("lists the built-in and organization units, with no axe violations", async () => {
    const { container } = render(<UnitsTab />);
    const table = await screen.findByRole("table", { name: "Units" });
    expect(within(table).getByText("Desks")).toBeInTheDocument();
    expect(within(table).getAllByText("Built-in").length).toBeGreaterThan(0);
    expect(mockList).toHaveBeenCalledWith({ limit: 200 });
    await expectNoAxeViolations(container);
  });

  it("is read-only without org.write", async () => {
    mockCan.mockReturnValue(false);
    render(<UnitsTab />);
    await screen.findByRole("table", { name: "Units" });
    expect(screen.queryByRole("button", { name: "Add unit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit Desks" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete Desks" })).toBeNull();
  });

  it("adds a unit, then closes the dialog", async () => {
    create.mutateAsync.mockResolvedValue({ unit: BEDS });
    render(<UnitsTab />);
    await user.click(await screen.findByRole("button", { name: "Add unit" }));
    const dialog = await screen.findByRole("dialog");
    await user.type(
      within(dialog).getByRole("textbox", { name: /^Name/ }),
      "Beds"
    );
    await user.type(
      within(dialog).getByRole("textbox", { name: /^Shown after values/ }),
      "beds"
    );
    // #1481: the key followed the name ("beds"); the user sets their own.
    const key = within(dialog).getByRole("textbox", { name: /^Key/ });
    expect(key).toHaveValue("beds");
    await user.clear(key);
    await user.type(key, "bed");
    await user.click(within(dialog).getByRole("button", { name: "Add unit" }));
    expect(create.mutateAsync).toHaveBeenCalledWith(
      { key: "bed", label: "Beds", suffix: "beds" },
      expect.objectContaining({ invalidate: unitSaveKeys() })
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("renames a unit through its id, sending only the name and suffix", async () => {
    update.mutateAsync.mockResolvedValue({ unit: DESKS });
    render(<UnitsTab />);
    await user.click(await screen.findByRole("button", { name: "Edit Desks" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(update.mutateAsync).toHaveBeenCalledWith(
      { id: DESKS.id, body: { label: "Desks", suffix: "desks" } },
      expect.objectContaining({ invalidate: unitSaveKeys() })
    );
  });

  it("deletes an unused unit", async () => {
    remove.mutateAsync.mockResolvedValue({ id: BEDS.id });
    render(<UnitsTab />);
    await user.click(
      await screen.findByRole("button", { name: "Delete Beds" })
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(remove.mutateAsync).toHaveBeenCalledWith(
      expect.objectContaining({ id: BEDS.id }),
      expect.objectContaining({ invalidate: unitSaveKeys() })
    );
  });

  it("names the columns that use a unit when its delete is refused", async () => {
    remove.error = new ApiError("Desks is in use", "UNIT_IN_USE", 409, {
      referrers: [{ type: "column_definition", id: "cd-1", name: "Seats" }],
      hiddenCount: 0,
    });
    render(<UnitsTab />);
    await user.click(
      await screen.findByRole("button", { name: "Delete Desks" })
    );
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Seats")).toBeInTheDocument();
    await expectNoAxeViolations(dialog);
  });
});
