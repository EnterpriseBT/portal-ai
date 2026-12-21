import {
  canonicalTimeZone,
  isValidIanaTimeZone,
  timeZoneOffsetLabel,
  timeZoneOptions,
} from "../../utils/time-zone.util.js";

describe("isValidIanaTimeZone", () => {
  it.each(["America/New_York", "Europe/London", "UTC", "Asia/Kolkata"])(
    "accepts %p",
    (tz) => {
      expect(isValidIanaTimeZone(tz)).toBe(true);
    }
  );

  it.each(["", "Mars/Olympus", "not a real tz"])("rejects %p", (tz) => {
    expect(isValidIanaTimeZone(tz)).toBe(false);
  });
});

describe("canonicalTimeZone", () => {
  it.each([
    ["America/New_York", "America/New_York"],
    ["america/new_york", "America/New_York"],
    // An alias Intl accepts but Postgres doesn't (#1407 adversarial walk).
    ["US/Pacific-New", "America/Los_Angeles"],
    ["UCT", "UTC"],
    ["UTC", "UTC"],
  ])("%p is stored as %p", (tz, canonical) => {
    expect(canonicalTimeZone(tz)).toBe(canonical);
  });

  it.each(["", "Mars/Olympus", "not a real tz"])("is null for %p", (tz) => {
    expect(canonicalTimeZone(tz)).toBeNull();
  });
});

describe("timeZoneOptions", () => {
  it("starts with UTC and lists the IANA zones once each", () => {
    const options = timeZoneOptions();
    expect(options[0]).toBe("UTC");
    expect(options).toContain("America/New_York");
    expect(new Set(options).size).toBe(options.length);
  });

  it("falls back to UTC alone where the runtime can't list zones", () => {
    const intl = Intl as unknown as Record<string, unknown>;
    const original = intl.supportedValuesOf;
    delete intl.supportedValuesOf;
    try {
      expect(timeZoneOptions()).toEqual(["UTC"]);
    } finally {
      intl.supportedValuesOf = original;
    }
  });
});

describe("timeZoneOffsetLabel", () => {
  it("names the GMT offset at the given instant", () => {
    expect(
      timeZoneOffsetLabel("America/New_York", new Date("2026-12-21T12:00:00Z"))
    ).toBe("GMT-05:00");
    expect(
      timeZoneOffsetLabel("America/New_York", new Date("2026-07-01T12:00:00Z"))
    ).toBe("GMT-04:00");
  });

  it("returns null for a zone the runtime doesn't recognise", () => {
    expect(timeZoneOffsetLabel("Mars/Olympus")).toBeNull();
    expect(timeZoneOffsetLabel("")).toBeNull();
  });

  it("writes UTC's offset out in full", () => {
    expect(timeZoneOffsetLabel("UTC")).toBe("GMT+00:00");
  });
});
