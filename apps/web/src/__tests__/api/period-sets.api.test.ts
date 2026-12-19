import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockUseAuthQuery = jest.fn();
const mockUseAuthMutation = jest.fn();

jest.unstable_mockModule("../../utils/api.util", () => ({
  WRITE_TIMEOUT_MS: 30_000,
  LONG_WRITE_TIMEOUT_MS: 300_000,
  useAuthQuery: mockUseAuthQuery,
  useAuthMutation: mockUseAuthMutation,
}));

const { periodSets } = await import("../../api/period-sets.api");

type MutationConfig = {
  url: string | ((vars: unknown) => string);
  method: string;
  body?: (vars: unknown) => unknown;
  onPermissionDenied: { invalidate: (vars: unknown) => unknown };
};
const config = () => mockUseAuthMutation.mock.calls[0][0] as MutationConfig;

describe("period-sets.api (#1350)", () => {
  beforeEach(() => {
    mockUseAuthMutation.mockReset();
    mockUseAuthQuery.mockReset();
  });

  it("reads a set's periods between two dates, under its own key", () => {
    periodSets.periods(
      "ps-1",
      { from: "2025-01-01", to: "2025-12-31" },
      { enabled: true }
    );
    const [key, url] = mockUseAuthQuery.mock.calls[0] as [unknown, string];
    expect(key).toEqual([
      "periodSets",
      "periods",
      "ps-1",
      { from: "2025-01-01", to: "2025-12-31" },
    ]);
    expect(url).toBe(
      "/api/organization/period-sets/ps-1/periods?from=2025-01-01&to=2025-12-31"
    );
  });

  it("targets the set named in the call, sending only the body", () => {
    periodSets.update();
    const update = config();
    const vars = { id: "ps 1", body: { name: "Sprints" } };
    expect(update.method).toBe("PATCH");
    expect((update.url as (v: unknown) => string)(vars)).toBe(
      "/api/organization/period-sets/ps%201"
    );
    expect(update.body!(vars)).toEqual({ name: "Sprints" });

    mockUseAuthMutation.mockReset();
    periodSets.remove();
    const remove = config();
    expect(remove.method).toBe("DELETE");
    expect((remove.url as (v: unknown) => string)({ id: "ps-2" })).toBe(
      "/api/organization/period-sets/ps-2"
    );
  });

  it.each([
    ["create", () => periodSets.create()],
    ["update", () => periodSets.update()],
    ["remove", () => periodSets.remove()],
  ])("%s refetches the period sets on a 403 or 404", (_name, call) => {
    call();
    expect(config().onPermissionDenied.invalidate({ id: "ps-1" })).toEqual([
      ["periodSets"],
    ]);
  });
});
