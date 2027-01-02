/**
 * Job scheduling config (#1459): the boot guard refuses a setting the
 * workers couldn't run with, rather than starting a worker that takes no
 * jobs or a cap that admits none, and `orgJobCap` reads each cap key's
 * setting. Both take their input explicitly, so the rules are tested
 * without reloading `environment`.
 */

import { describe, it, expect } from "@jest/globals";

import {
  assertJobSchedulingConfig,
  orgJobCap,
} from "../../config/job-scheduling.config.js";

const DEFAULTS = {
  JOBS_BULK_WORKER_CONCURRENCY: 2,
  JOBS_PER_ORG_CAP_BULK: 1,
  JOBS_PER_ORG_CAP_QUERY: 3,
  JOBS_PER_ORG_CAP_PIPELINE: 1,
  JOB_ORG_DEFER_MS: 5_000,
};

describe("assertJobSchedulingConfig (#1459)", () => {
  it("accepts the defaults and app-dev's bulk concurrency of 1", () => {
    expect(() => assertJobSchedulingConfig(DEFAULTS)).not.toThrow();
    expect(() =>
      assertJobSchedulingConfig({
        ...DEFAULTS,
        JOBS_BULK_WORKER_CONCURRENCY: 1,
      })
    ).not.toThrow();
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "refuses a bulk worker concurrency of %p",
    (value) => {
      expect(() =>
        assertJobSchedulingConfig({
          ...DEFAULTS,
          JOBS_BULK_WORKER_CONCURRENCY: value,
        })
      ).toThrow(/JOBS_BULK_WORKER_CONCURRENCY/);
    }
  );

  it.each([
    "JOBS_PER_ORG_CAP_BULK",
    "JOBS_PER_ORG_CAP_QUERY",
    "JOBS_PER_ORG_CAP_PIPELINE",
    "JOB_ORG_DEFER_MS",
  ] as const)("refuses a %s of 0 or a fraction", (name) => {
    for (const value of [0, 2.5]) {
      expect(() =>
        assertJobSchedulingConfig({ ...DEFAULTS, [name]: value })
      ).toThrow(new RegExp(name));
    }
  });

  // #1515: the Helm chart's bound (#1508). A huge JOB_ORG_DEFER_MS would
  // hold a job back for good; a huge cap would lift it silently.
  it.each([
    "JOBS_BULK_WORKER_CONCURRENCY",
    "JOBS_PER_ORG_CAP_BULK",
    "JOBS_PER_ORG_CAP_QUERY",
    "JOBS_PER_ORG_CAP_PIPELINE",
    "JOB_ORG_DEFER_MS",
  ] as const)("#1515: refuses a %s above 2147483647", (name) => {
    for (const value of [2_147_483_648, 1e20]) {
      expect(() =>
        assertJobSchedulingConfig({ ...DEFAULTS, [name]: value })
      ).toThrow(
        new RegExp(
          `${name} must be a whole number from 1 to ${name === "JOB_ORG_DEFER_MS" ? 3_600_000 : 2_147_483_647} \\(got ${String(value)}\\)`
        )
      );
    }
  });

  // #1515 review: a defer of weeks would hold a job, and its data locks,
  // for weeks; the stranded sweep leaves a held-back job alone.
  it("#1515: refuses a JOB_ORG_DEFER_MS above an hour", () => {
    for (const value of [3_600_001, 2_147_483_647]) {
      expect(() =>
        assertJobSchedulingConfig({ ...DEFAULTS, JOB_ORG_DEFER_MS: value })
      ).toThrow(
        new RegExp(
          `JOB_ORG_DEFER_MS must be a whole number from 1 to 3600000 \\(got ${value}\\)`
        )
      );
    }
  });

  it("#1515: accepts a JOB_ORG_DEFER_MS of an hour", () => {
    expect(() =>
      assertJobSchedulingConfig({ ...DEFAULTS, JOB_ORG_DEFER_MS: 3_600_000 })
    ).not.toThrow();
  });

  it.each([
    "JOBS_BULK_WORKER_CONCURRENCY",
    "JOBS_PER_ORG_CAP_BULK",
    "JOBS_PER_ORG_CAP_QUERY",
    "JOBS_PER_ORG_CAP_PIPELINE",
  ] as const)("#1515: accepts a %s of 2147483647", (name) => {
    expect(() =>
      assertJobSchedulingConfig({ ...DEFAULTS, [name]: 2_147_483_647 })
    ).not.toThrow();
  });
});

describe("orgJobCap (#1459)", () => {
  it("reads each cap key's own setting", () => {
    const config = {
      ...DEFAULTS,
      JOBS_PER_ORG_CAP_BULK: 3,
      JOBS_PER_ORG_CAP_QUERY: 4,
      JOBS_PER_ORG_CAP_PIPELINE: 5,
    };
    expect(orgJobCap("bulk", config)).toBe(3);
    expect(orgJobCap("query", config)).toBe(4);
    expect(orgJobCap("pipeline", config)).toBe(5);
  });
});

// #1459 code review: an escalated query is awaited inside the agent's turn,
// so an organization runs a few at once rather than queueing each behind
// the last.
describe("job scheduling defaults (#1459)", () => {
  it("lets an organization run 3 queries at once by default", async () => {
    delete process.env.JOBS_PER_ORG_CAP_QUERY;
    const { environment } = await import("../../environment.js");
    expect(environment.JOBS_PER_ORG_CAP_QUERY).toBe(3);
  });
});
