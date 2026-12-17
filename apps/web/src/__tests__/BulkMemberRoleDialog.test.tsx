import type React from "react";

import { jest } from "@jest/globals";

const { render, screen, fireEvent, waitFor, within, expectNoAxeViolations } =
  await import("./test-utils");
const userEvent = (await import("@testing-library/user-event")).default;
const { BulkMemberRoleDialog } =
  await import("../components/BulkMemberRoleDialog.component");

const props = {
  open: true,
  mode: "add" as const,
  count: 2,
  roles: [
    { slug: "admin", name: "Admin" },
    { slug: "member", name: "Member" },
  ],
  isPending: false,
  serverError: null,
  onSubmit: jest.fn(),
  onClose: jest.fn(),
} as never as React.ComponentProps<typeof BulkMemberRoleDialog>;
const roleField = () => screen.getByRole("combobox", { name: /Role/ });

describe("BulkMemberRoleDialog (#1304)", () => {
  beforeEach(() => jest.clearAllMocks());

  it("renders add and remove with the count", () => {
    const { rerender } = render(<BulkMemberRoleDialog {...props} />);
    expect(screen.getByText("Add a role")).toBeInTheDocument();
    expect(screen.getByText(/to 2 members/)).toBeInTheDocument();
    rerender(<BulkMemberRoleDialog {...props} mode="remove" />);
    expect(screen.getByText("Remove a role")).toBeInTheDocument();
  });

  it("does not render when closed", () => {
    render(<BulkMemberRoleDialog {...props} open={false} />);
    expect(screen.queryByText("Add a role")).not.toBeInTheDocument();
  });

  it("has no axe violations, with and without a server error", async () => {
    const { rerender } = render(<BulkMemberRoleDialog {...props} />);
    await expectNoAxeViolations(await screen.findByRole("dialog"));
    rerender(
      <BulkMemberRoleDialog
        {...props}
        serverError={{ message: "Refused", code: "PERMISSION_DENIED" }}
      />
    );
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("requires a role", async () => {
    const onSubmit = jest.fn();
    render(<BulkMemberRoleDialog {...props} onSubmit={onSubmit} />);
    fireEvent.click(screen.getByRole("button", { name: "Add role" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("Choose a role")).toBeInTheDocument();
    await waitFor(() =>
      expect(document.querySelector('[aria-invalid="true"]')).not.toBeNull()
    );
  });

  it("submits the chosen role, on click and on Enter from the button", async () => {
    const onSubmit = jest.fn();
    render(<BulkMemberRoleDialog {...props} onSubmit={onSubmit} />);
    await userEvent.click(roleField());
    await userEvent.click(
      within(await screen.findByRole("listbox")).getByRole("option", {
        name: "Admin",
      })
    );
    const button = screen.getByRole("button", { name: "Add role" });
    fireEvent.click(button);
    expect(onSubmit).toHaveBeenCalledWith("admin");
    button.focus();
    await userEvent.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(2);
  });

  it("Cancel closes", () => {
    const onClose = jest.fn();
    render(<BulkMemberRoleDialog {...props} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("while pending: relabels, and nothing closes it", async () => {
    const onClose = jest.fn();
    render(<BulkMemberRoleDialog {...props} isPending onClose={onClose} />);
    expect(screen.getByRole("button", { name: /Starting/ })).toHaveAttribute(
      "aria-disabled",
      "true"
    );
    await userEvent.keyboard("{Escape}");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a server error only when there is one", () => {
    const { rerender } = render(<BulkMemberRoleDialog {...props} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    rerender(
      <BulkMemberRoleDialog
        {...props}
        serverError={{ message: "Refused", code: "PERMISSION_DENIED" }}
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Refused");
  });
});
