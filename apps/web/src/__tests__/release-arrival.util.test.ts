import type { ReleaseNoteRecord } from "@portalai/core/content";

import { computeReleaseArrival } from "../utils/release-arrival.util";

// ── The arrival rule (#1128) ────────────────────────────────────────
//
// After an update, a signed-in user sees "Version X has new release notes" once. The
// mark on their user row says which release they've seen; with no mark, the
// date they joined stands in, so a new user isn't shown older releases.

const latest: ReleaseNoteRecord = {
  version: "1.4.0",
  date: "2026-12-10",
  features: ["You can now pin a chart to a station."],
  updates: [],
  fixes: [],
};

const ms = (iso: string) => Date.parse(iso);

describe("computeReleaseArrival", () => {
  it("announces the newest release when the mark is behind it", () => {
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: "1.3.1",
        userCreatedMs: ms("2026-01-01T00:00:00Z"),
      })
    ).toBe("1.4.0");
  });

  it("announces nothing once the newest release is seen", () => {
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: "1.4.0",
        userCreatedMs: ms("2026-01-01T00:00:00Z"),
      })
    ).toBeNull();
  });

  it("announces nothing when the mark is newer than this build (a rollback)", () => {
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: "1.10.0",
        userCreatedMs: ms("2026-01-01T00:00:00Z"),
      })
    ).toBeNull();
  });

  it("with no mark, announces a release dated after the user joined", () => {
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: null,
        userCreatedMs: ms("2026-06-01T12:00:00Z"),
      })
    ).toBe("1.4.0");
  });

  it("with no mark, announces a release from the day the user joined", () => {
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: null,
        userCreatedMs: ms("2026-12-10T23:00:00Z"),
      })
    ).toBe("1.4.0");
  });

  it("with no mark, announces nothing released before the user joined", () => {
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: null,
        userCreatedMs: ms("2026-12-11T00:00:00Z"),
      })
    ).toBeNull();
  });

  it("announces nothing with no releases or no join date", () => {
    expect(
      computeReleaseArrival({
        latest: undefined,
        seenVersion: null,
        userCreatedMs: ms("2026-01-01T00:00:00Z"),
      })
    ).toBeNull();
    expect(
      computeReleaseArrival({ latest, seenVersion: null, userCreatedMs: null })
    ).toBeNull();
  });

  it("treats a malformed mark as unset, falling back to the join date", () => {
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: "not-a-version",
        userCreatedMs: ms("2026-01-01T00:00:00Z"),
      })
    ).toBe("1.4.0");
    expect(
      computeReleaseArrival({
        latest,
        seenVersion: "not-a-version",
        userCreatedMs: ms("2026-12-11T00:00:00Z"),
      })
    ).toBeNull();
  });
});
