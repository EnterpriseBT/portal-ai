import { jest } from "@jest/globals";

import {
  formatCalendarDate,
  formatInstant,
  formatInstantWithZone,
  formatRelative,
  columnZoneLabel,
  datetimeFieldInstant,
  instantEpoch,
  isOffsetInstantString,
  resolveDisplayZone,
  zoneLabel,
  type DisplayZone,
} from "../../utils/date-display.util.js";

const NY: DisplayZone = { timeZone: "America/New_York", fallback: false };
const KOLKATA: DisplayZone = { timeZone: "Asia/Kolkata", fallback: false };
const UTC: DisplayZone = { timeZone: "UTC", fallback: false };
const FALLBACK: DisplayZone = { timeZone: "UTC", fallback: true };

// 21 Dec 2026, 19:30:05 UTC — 14:30:05 in New York (EST), 01:00:05 next day in Kolkata.
const WINTER = "2026-12-21T19:30:05.000Z";
// 1 Jul 2026, 18:30 UTC — 14:30 in New York (EDT).
const SUMMER = "2026-07-01T18:30:00Z";

describe("formatInstant", () => {
  it.each([
    [NY, "minute", "21 Dec 2026, 14:30"],
    [NY, "second", "21 Dec 2026, 14:30:05"],
    [NY, "date", "21 Dec 2026"],
    [KOLKATA, "minute", "22 Dec 2026, 01:00"],
    [UTC, "minute", "21 Dec 2026, 19:30"],
  ] as const)("formats in %o at %s precision", (zone, precision, expected) => {
    expect(formatInstant(WINTER, zone, precision)).toBe(expected);
  });

  it("defaults to minute precision", () => {
    expect(formatInstant(WINTER, NY)).toBe("21 Dec 2026, 14:30");
  });

  it("accepts a Date, epoch ms and an offset string as the same instant", () => {
    const ms = Date.parse(WINTER);
    expect(formatInstant(new Date(ms), NY)).toBe("21 Dec 2026, 14:30");
    expect(formatInstant(ms, NY)).toBe("21 Dec 2026, 14:30");
    expect(formatInstant("2026-12-21T14:30:05-05:00", NY)).toBe(
      "21 Dec 2026, 14:30"
    );
  });

  it("pads single-digit days and uses a 24-hour clock", () => {
    expect(formatInstant("2026-02-01T00:05:00Z", UTC)).toBe(
      "01 Feb 2026, 00:05"
    );
  });

  it.each([["not a date"], ["2026-12-21T14:30"], [Number.NaN], [""]])(
    "returns an empty string for %p (unparseable or zoneless)",
    (value) => {
      expect(formatInstant(value as string, NY)).toBe("");
    }
  );

  it("never formats through the runtime's default locale", () => {
    const spy = jest.spyOn(Intl, "DateTimeFormat");
    formatInstant(WINTER, { timeZone: "Europe/Berlin", fallback: false });
    zoneLabel({ timeZone: "Europe/Berlin", fallback: false }, WINTER);
    for (const call of spy.mock.calls) expect(call[0]).toBe("en-US");
    spy.mockRestore();
  });

  it("reuses one formatter per zone", () => {
    const zone: DisplayZone = { timeZone: "Pacific/Auckland", fallback: false };
    formatInstant(WINTER, zone);
    const spy = jest.spyOn(Intl, "DateTimeFormat");
    formatInstant(WINTER, zone);
    formatInstant(SUMMER, zone, "second");
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("zoneLabel", () => {
  it("names the zone's abbreviation at the instant, across DST", () => {
    expect(zoneLabel(NY, WINTER)).toBe("EST");
    expect(zoneLabel(NY, SUMMER)).toBe("EDT");
  });

  it("falls back to the GMT offset where there's no abbreviation", () => {
    expect(zoneLabel(KOLKATA, WINTER)).toBe("GMT+5:30");
  });

  it("labels UTC and a fallback zone as UTC", () => {
    expect(zoneLabel(UTC, WINTER)).toBe("UTC");
    expect(zoneLabel(FALLBACK, WINTER)).toBe("UTC");
  });
});

describe("columnZoneLabel", () => {
  it("names the zone itself, so a header holds across DST", () => {
    expect(columnZoneLabel(NY)).toBe("America/New_York");
  });

  it("labels UTC and a fallback zone as UTC", () => {
    expect(columnZoneLabel(UTC)).toBe("UTC");
    expect(columnZoneLabel(FALLBACK)).toBe("UTC");
  });
});

describe("Postgres timestamptz text", () => {
  it("reads an hour-only offset as that offset", () => {
    expect(instantEpoch("2025-06-15 06:00:00-04")).toBe(
      Date.parse("2025-06-15T10:00:00Z")
    );
    expect(formatInstantWithZone("2025-06-15 06:00:00-04", NY)).toBe(
      "15 Jun 2025, 06:00 EDT"
    );
  });
});

describe("epoch milliseconds as text", () => {
  it("reads a digits-only string as epoch ms, as the API sends bigint columns", () => {
    expect(instantEpoch("1797827092085")).toBe(1797827092085);
    expect(formatInstantWithZone("1700000000000", NY)).toBe(
      "14 Nov 2023, 17:13 EST"
    );
  });

  it("still refuses other zoneless text", () => {
    expect(instantEpoch("2025-06-15T10:00")).toBeNull();
    expect(instantEpoch("12.5")).toBeNull();
    expect(instantEpoch("")).toBeNull();
  });
});

describe("datetimeFieldInstant", () => {
  it("keeps a value with an offset as it is", () => {
    expect(datetimeFieldInstant("2025-06-15T10:00:00-04:00")).toBe(
      "2025-06-15T10:00:00-04:00"
    );
    expect(datetimeFieldInstant(1_750_000_000_000)).toBe(1_750_000_000_000);
  });

  it("reads a zoneless date-time as UTC, as the API and DateTimeField do", () => {
    expect(
      formatInstantWithZone(datetimeFieldInstant("2025-06-15T10:00"), NY)
    ).toBe("15 Jun 2025, 06:00 EDT");
    expect(instantEpoch(datetimeFieldInstant("2025-06-15 10:00:30.5"))).toBe(
      Date.parse("2025-06-15T10:00:30.500Z")
    );
  });

  it("leaves anything else for the caller to show as it came", () => {
    expect(datetimeFieldInstant("next tuesday")).toBe("next tuesday");
    expect(datetimeFieldInstant("2025-06-15")).toBe("2025-06-15");
  });
});

describe("formatInstantWithZone", () => {
  it("appends the zone label", () => {
    expect(formatInstantWithZone(WINTER, NY)).toBe("21 Dec 2026, 14:30 EST");
    expect(formatInstantWithZone(SUMMER, NY, "second")).toBe(
      "01 Jul 2026, 14:30:00 EDT"
    );
  });

  it("is empty for an unparseable value", () => {
    expect(formatInstantWithZone("nope", NY)).toBe("");
  });
});

describe("formatCalendarDate", () => {
  it("formats a calendar date as written, with no zone conversion", () => {
    expect(formatCalendarDate("2026-01-01")).toBe("01 Jan 2026");
    expect(formatCalendarDate("2026-12-12")).toBe("12 Dec 2026");
  });

  it("takes the date part of a longer ISO string without converting it", () => {
    // 23:30 at -10:00 is already 2 Jan in UTC; the calendar date stays 1 Jan.
    expect(formatCalendarDate("2026-01-01T23:30:00-10:00")).toBe("01 Jan 2026");
  });

  it.each([["2026-02-30"], ["2026-13-01"], ["21/12/2026"], [""]])(
    "returns an empty string for %p",
    (value) => {
      expect(formatCalendarDate(value)).toBe("");
    }
  );
});

describe("formatRelative", () => {
  const now = Date.parse(WINTER);
  it.each([
    [now - 30_000, "just now"],
    [now - 5 * 60_000, "5m ago"],
    [now - 3 * 3_600_000, "3h ago"],
    [now - 2 * 86_400_000, "2d ago"],
    [now + 60_000, "just now"],
  ])("formats %p as %p", (value, expected) => {
    expect(formatRelative(value, now)).toBe(expected);
  });

  it("accepts an offset string", () => {
    expect(formatRelative("2026-12-21T19:25:05Z", now)).toBe("5m ago");
  });
});

describe("resolveDisplayZone", () => {
  it("keeps a recognised zone", () => {
    expect(resolveDisplayZone("America/New_York")).toEqual(NY);
  });

  it("names a recognised zone by its canonical name", () => {
    expect(resolveDisplayZone("america/new_york")).toEqual(NY);
    expect(resolveDisplayZone("US/Pacific-New")).toEqual({
      timeZone: "America/Los_Angeles",
      fallback: false,
    });
  });

  it.each([[""], [null], [undefined], ["Mars/Olympus"]])(
    "falls back to a labelled UTC for %p",
    (value) => {
      expect(resolveDisplayZone(value)).toEqual(FALLBACK);
    }
  );
});

describe("isOffsetInstantString", () => {
  it.each([
    "2026-12-21T19:30:05.000Z",
    "2026-12-21T14:30:00-05:00",
    "2026-12-21T14:30+0530",
    "2026-12-21 14:30:00+00:00",
    // Postgres's own timestamptz text, as agent SQL returns it.
    "2025-06-15 06:00:00-04",
    "2025-06-15 06:00:00.123456+00",
  ])("accepts %p", (value) => {
    expect(isOffsetInstantString(value)).toBe(true);
  });

  it.each([
    "2026-12-21T14:30",
    "2026-12-21",
    "14:30Z",
    "2026-13-21T14:30:00Z",
    42,
    null,
  ])("rejects %p", (value) => {
    expect(isOffsetInstantString(value)).toBe(false);
  });
});
