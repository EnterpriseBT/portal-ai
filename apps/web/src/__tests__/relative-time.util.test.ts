import { isOlderThan, isPast } from "../utils/relative-time.util";

// #1407: the "ago" wording moved to core's `formatRelative`; these two
// render-safe time checks stay here.
const NOW = Date.UTC(2026, 11, 21, 12, 0);

describe("isPast", () => {
  it("is true only for a moment before now", () => {
    expect(isPast(NOW - 1, NOW)).toBe(true);
    expect(isPast(NOW, NOW)).toBe(false);
    expect(isPast(NOW + 1, NOW)).toBe(false);
  });
});

describe("isOlderThan", () => {
  it("is true only past the threshold", () => {
    expect(isOlderThan(NOW - 15 * 60_000 - 1, 15 * 60_000, NOW)).toBe(true);
    expect(isOlderThan(NOW - 15 * 60_000, 15 * 60_000, NOW)).toBe(false);
  });
});
