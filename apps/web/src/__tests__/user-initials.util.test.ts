import { userInitials } from "../utils/user-initials.util";

describe("userInitials (#1282)", () => {
  it.each([
    ["E2E Test User", "EU"],
    ["Ada", "A"],
    ["ada lovelace", "AL"],
    ["  Grace   Brewster  Hopper ", "GH"],
    ["Émile Zola", "ÉZ"],
    ["李 小龍", "李小"],
    ["😀 Smile", "😀S"],
  ])("%s → %s", (name, expected) => {
    expect(userInitials(name, "x@example.com")).toBe(expected);
  });

  it("falls back to the email's first letter when there's no name", () => {
    expect(userInitials("", "maria@example.com")).toBe("M");
    expect(userInitials("   ", "maria@example.com")).toBe("M");
    expect(userInitials(undefined, "maria@example.com")).toBe("M");
  });

  it("is null with neither a name nor an email", () => {
    expect(userInitials(undefined, undefined)).toBeNull();
    expect(userInitials(null, "  ")).toBeNull();
  });
});
