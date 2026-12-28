import { jest } from "@jest/globals";
import userEvent from "@testing-library/user-event";
import { z } from "zod";

const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { RenameDialogUI } = await import("../components/RenameDialog.component");

const props = {
  title: "Rename Thing",
  schema: z.object({ name: z.string().trim().max(5, "Too long").optional() }),
  open: true,
  onClose: jest.fn(),
  currentName: "Old",
  onSubmit: jest.fn(),
  isPending: false,
};

describe("RenameDialogUI", () => {
  beforeEach(() => jest.clearAllMocks());

  it("shows its title and has no axe violations", async () => {
    render(<RenameDialogUI {...props} />);
    expect(screen.getByText("Rename Thing")).toBeInTheDocument();
    await expectNoAxeViolations(await screen.findByRole("dialog"));
  });

  it("holds an edited name to the schema it's given", async () => {
    const user = userEvent.setup();
    render(<RenameDialogUI {...props} />);
    const field = screen.getByRole("textbox", { name: /name/i });
    await user.clear(field);
    await user.type(field, "Much longer");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Too long")).toBeInTheDocument();
    expect(props.onSubmit).not.toHaveBeenCalled();

    await user.clear(field);
    await user.type(field, " New ");
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(props.onSubmit).toHaveBeenCalledWith("New");
  });
});
