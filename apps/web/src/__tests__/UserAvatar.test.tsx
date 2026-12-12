const { render, screen, expectNoAxeViolations } = await import("./test-utils");
const { UserAvatarUI } = await import("../components/UserAvatar.component");

describe("UserAvatarUI (#1282)", () => {
  it("shows the name's initials and loads no image", async () => {
    const { container } = render(
      <UserAvatarUI name="Ada Lovelace" email="ada@example.com" size={32} />
    );
    const avatar = screen.getByTestId("user-avatar");
    expect(avatar).toHaveTextContent("AL");
    expect(avatar).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector("img")).toBeNull();
    await expectNoAxeViolations(container);
  });

  it("uses the email's first letter when there's no name", () => {
    render(<UserAvatarUI email="maria@example.com" size={32} />);
    expect(screen.getByTestId("user-avatar")).toHaveTextContent("M");
  });

  it("shows a person icon with neither a name nor an email", async () => {
    const { container } = render(<UserAvatarUI size={{ xs: 56, sm: 72 }} />);
    const avatar = screen.getByTestId("user-avatar");
    expect(avatar).toHaveTextContent("");
    expect(avatar.querySelector("svg")).not.toBeNull();
    expect(container.querySelector("img")).toBeNull();
    await expectNoAxeViolations(container);
  });
});
