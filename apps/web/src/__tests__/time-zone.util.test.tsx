import { jest } from "@jest/globals";

// ── Mocks ────────────────────────────────────────────────────────────

const mockCurrent = jest.fn();

jest.unstable_mockModule("../api/sdk", () => ({
  sdk: {
    organizations: { current: mockCurrent },
  },
}));

const { render, screen } = await import("./test-utils");
const { useOrgTimeZone, useViewerTimeZone } =
  await import("../utils/time-zone.util");

// ── Helpers ──────────────────────────────────────────────────────────

const orgQuery = (timezone: string | undefined, isLoading = false) => ({
  data:
    timezone === undefined
      ? undefined
      : { organization: { id: "o1", timezone } },
  error: null,
  isLoading,
  isError: false,
  isSuccess: !isLoading,
});

const Probe = () => {
  const viewer = useViewerTimeZone();
  const org = useOrgTimeZone();
  return (
    <div>
      <span data-testid="viewer">{JSON.stringify(viewer)}</span>
      <span data-testid="org">{JSON.stringify(org)}</span>
    </div>
  );
};

const mockBrowserZone = (timeZone: string) => {
  const real = Intl.DateTimeFormat;
  return jest.spyOn(Intl, "DateTimeFormat").mockImplementation(((
    ...args: ConstructorParameters<typeof real>
  ) => {
    const formatter = new real(...args);
    if (args.length === 0) {
      return {
        ...formatter,
        resolvedOptions: () => ({
          ...formatter.resolvedOptions(),
          timeZone,
        }),
      } as Intl.DateTimeFormat;
    }
    return formatter;
  }) as unknown as typeof Intl.DateTimeFormat);
};

// ── Tests ────────────────────────────────────────────────────────────

describe("time-zone hooks (#1407)", () => {
  afterEach(() => jest.restoreAllMocks());

  it("reads the viewer's zone from the browser", () => {
    mockBrowserZone("Asia/Tokyo");
    mockCurrent.mockReturnValue(orgQuery("America/New_York"));
    render(<Probe />);
    expect(JSON.parse(screen.getByTestId("viewer").textContent!)).toEqual({
      timeZone: "Asia/Tokyo",
      fallback: false,
    });
  });

  it("reads the organization's zone from the current organization", () => {
    mockCurrent.mockReturnValue(orgQuery("America/New_York"));
    render(<Probe />);
    expect(JSON.parse(screen.getByTestId("org").textContent!)).toEqual({
      timeZone: "America/New_York",
      fallback: false,
    });
  });

  it("returns null for the organization's zone while it loads, never the viewer's", () => {
    mockCurrent.mockReturnValue(orgQuery(undefined, true));
    render(<Probe />);
    expect(screen.getByTestId("org").textContent).toBe("null");
  });

  it("flags an unrecognised organization zone as a UTC fallback", () => {
    mockCurrent.mockReturnValue(orgQuery("Mars/Olympus"));
    render(<Probe />);
    expect(JSON.parse(screen.getByTestId("org").textContent!)).toEqual({
      timeZone: "UTC",
      fallback: true,
    });
  });
});
