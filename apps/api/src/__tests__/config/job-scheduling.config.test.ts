/**
 * Job scheduling config (#1459): the boot guard refuses a worker
 * concurrency the worker couldn't run with, rather than starting a worker
 * that takes no jobs. It takes its input explicitly, so the rules are tested
 * without reloading `environment`.
 */

import { describe, it, expect } from "@jest/globals";

import { assertJobSchedulingConfig } from "../../config/job-scheduling.config.js";

describe("assertJobSchedulingConfig (#1459)", () => {
  it("accepts the default bulk worker concurrency", () => {
    expect(() =>
      assertJobSchedulingConfig({ JOBS_BULK_WORKER_CONCURRENCY: 2 })
    ).not.toThrow();
    expect(() =>
      assertJobSchedulingConfig({ JOBS_BULK_WORKER_CONCURRENCY: 1 })
    ).not.toThrow();
  });

  it.each([0, -1, 1.5, Number.NaN])(
    "refuses a bulk worker concurrency of %p",
    (value) => {
      expect(() =>
        assertJobSchedulingConfig({ JOBS_BULK_WORKER_CONCURRENCY: value })
      ).toThrow(/JOBS_BULK_WORKER_CONCURRENCY/);
    }
  );
});
