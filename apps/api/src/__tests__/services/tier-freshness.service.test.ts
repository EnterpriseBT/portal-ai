import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";

// ── Mocks ────────────────────────────────────────────────────────────

const mockFingerprint =
  jest.fn<(opts: { statementTimeoutMs: number }) => Promise<string | null>>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: { tiers: { changeFingerprint: mockFingerprint } },
  },
}));

const mockInvalidate = jest.fn<(slug?: string) => void>();
jest.unstable_mockModule("../../services/tier.service.js", () => ({
  TierService: { invalidate: mockInvalidate },
}));

const mockClearSiteConfig = jest.fn<() => void>();
jest.unstable_mockModule("../../services/site-config.service.js", () => ({
  SiteConfigService: { clearCache: mockClearSiteConfig },
}));

const mockWarn = jest.fn();
const mockInfo = jest.fn();
jest.unstable_mockModule("../../utils/logger.util.js", () => ({
  createLogger: () => ({
    warn: mockWarn,
    info: mockInfo,
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

const {
  TierFreshnessService,
  TIER_FRESHNESS_INTERVAL_MS,
  TIER_FRESHNESS_STATEMENT_TIMEOUT_MS,
} = await import("../../services/tier-freshness.service.js");

const cleared = () => {
  expect(mockInvalidate).toHaveBeenCalledTimes(1);
  expect(mockInvalidate).toHaveBeenCalledWith();
  expect(mockClearSiteConfig).toHaveBeenCalledTimes(1);
};
/** The first probe clears once (case 8); count later clears from here. */
const baseline = async () => {
  await TierFreshnessService.probe();
  mockInvalidate.mockClear();
  mockClearSiteConfig.mockClear();
};
const notCleared = () => {
  expect(mockInvalidate).not.toHaveBeenCalled();
  expect(mockClearSiteConfig).not.toHaveBeenCalled();
};

beforeEach(() => {
  TierFreshnessService.resetForTests();
  mockFingerprint.mockReset();
  mockInvalidate.mockReset();
  mockClearSiteConfig.mockReset();
  mockWarn.mockReset();
  mockInfo.mockReset();
});

afterEach(() => {
  TierFreshnessService.stop();
  jest.useRealTimers();
});

describe("TierFreshnessService.probe (#1252)", () => {
  it("first probe sets the baseline and clears once, dropping anything cached before it (case 8, #1252 review)", async () => {
    mockFingerprint.mockResolvedValueOnce("a");
    expect(await TierFreshnessService.probe()).toBe(false);
    cleared();
  });

  it("an unchanged fingerprint returns false and clears nothing (case 9)", async () => {
    mockFingerprint.mockResolvedValue("a");
    await baseline();
    expect(await TierFreshnessService.probe()).toBe(false);
    notCleared();
  });

  it("a change clears both caches once; the next unchanged probe doesn't (case 10)", async () => {
    mockFingerprint
      .mockResolvedValueOnce("a")
      .mockResolvedValueOnce("b")
      .mockResolvedValueOnce("b");
    await baseline();
    expect(await TierFreshnessService.probe()).toBe(true);
    cleared();
    expect(mockInfo).toHaveBeenCalledWith(
      expect.anything(),
      "Tier change detected; tier caches cleared"
    );
    expect(await TierFreshnessService.probe()).toBe(false);
    cleared();
  });

  it("null → value and value → null both count as changes (case 11)", async () => {
    mockFingerprint
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("a")
      .mockResolvedValueOnce(null);
    await baseline();
    expect(await TierFreshnessService.probe()).toBe(true);
    expect(await TierFreshnessService.probe()).toBe(true);
    expect(mockInvalidate).toHaveBeenCalledTimes(2);
  });

  it("a failing read returns false, clears nothing, keeps the baseline and warns once per streak (case 12)", async () => {
    mockFingerprint.mockResolvedValueOnce("a");
    await baseline();
    mockFingerprint.mockRejectedValue(new Error("pool busy"));
    for (let i = 0; i < 3; i++) {
      expect(await TierFreshnessService.probe()).toBe(false);
    }
    notCleared();
    expect(mockWarn).toHaveBeenCalledTimes(1);
    expect(mockWarn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.any(Error) }),
      "Tier freshness probe failed; caches fall back to their TTL"
    );
    // Baseline kept: the same fingerprint after recovery is no change.
    mockFingerprint.mockReset();
    mockFingerprint.mockResolvedValueOnce("a");
    expect(await TierFreshnessService.probe()).toBe(false);
    notCleared();
  });

  it("recovery logs info once, and a change found on recovery clears (case 13)", async () => {
    mockFingerprint
      .mockResolvedValueOnce("a")
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValueOnce("b")
      .mockResolvedValueOnce("b");
    await baseline();
    await TierFreshnessService.probe();
    expect(await TierFreshnessService.probe()).toBe(true);
    await TierFreshnessService.probe();
    const recoveries = mockInfo.mock.calls.filter(
      (c) => c[1] === "Tier freshness probe recovered"
    );
    expect(recoveries).toHaveLength(1);
    cleared();
  });

  it("reads with the 2 s statement timeout (case 14)", async () => {
    mockFingerprint.mockResolvedValueOnce("a");
    await TierFreshnessService.probe();
    expect(TIER_FRESHNESS_STATEMENT_TIMEOUT_MS).toBe(2_000);
    expect(mockFingerprint).toHaveBeenCalledWith({
      statementTimeoutMs: 2_000,
    });
  });

  it("skips a probe while one is still running (case 15)", async () => {
    let release!: (v: string) => void;
    mockFingerprint.mockReturnValueOnce(
      new Promise<string>((r) => {
        release = r;
      })
    );
    const first = TierFreshnessService.probe();
    expect(await TierFreshnessService.probe()).toBe(false);
    expect(mockFingerprint).toHaveBeenCalledTimes(1);
    release("a");
    await first;
  });
});

describe("TierFreshnessService.start / stop (case 16)", () => {
  it("probes at once, then every interval; a second start adds no timer; stop halts it", async () => {
    jest.useFakeTimers();
    mockFingerprint.mockResolvedValue("a");
    expect(TIER_FRESHNESS_INTERVAL_MS).toBe(5_000);

    TierFreshnessService.start();
    TierFreshnessService.start();
    await Promise.resolve();
    expect(mockFingerprint).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(TIER_FRESHNESS_INTERVAL_MS);
    expect(mockFingerprint).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(TIER_FRESHNESS_INTERVAL_MS);
    expect(mockFingerprint).toHaveBeenCalledTimes(3);

    TierFreshnessService.stop();
    await jest.advanceTimersByTimeAsync(TIER_FRESHNESS_INTERVAL_MS * 3);
    expect(mockFingerprint).toHaveBeenCalledTimes(3);
  });
});

describe("#1252 review: a read stuck waiting for a connection, and shutdown", () => {
  it("a read that doesn't settle within the timeout counts as a failure; later ticks stay skipped until it settles", async () => {
    jest.useFakeTimers();
    let release!: (v: string) => void;
    mockFingerprint.mockReturnValueOnce(
      new Promise<string>((r) => {
        release = r;
      })
    );
    const first = TierFreshnessService.probe();
    await jest.advanceTimersByTimeAsync(
      TIER_FRESHNESS_STATEMENT_TIMEOUT_MS + 1_000
    );
    expect(await first).toBe(false);
    expect(mockWarn).toHaveBeenCalledTimes(1);
    // Still waiting on the pool: the next tick doesn't stack a second read.
    expect(await TierFreshnessService.probe()).toBe(false);
    expect(mockFingerprint).toHaveBeenCalledTimes(1);
    release("a");
    await jest.advanceTimersByTimeAsync(0);
    mockFingerprint.mockResolvedValueOnce("a");
    await TierFreshnessService.probe();
    expect(mockFingerprint).toHaveBeenCalledTimes(2);
  });

  it("stop() resolves once a running probe has finished", async () => {
    let release!: (v: string) => void;
    mockFingerprint.mockReturnValueOnce(
      new Promise<string>((r) => {
        release = r;
      })
    );
    void TierFreshnessService.probe();
    let stopped = false;
    const stopping = TierFreshnessService.stop().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    release("a");
    await stopping;
    expect(stopped).toBe(true);
  });
});
