/**
 * `awaitJobTerminal`'s deadline (#1459 code review): an escalated query can
 * wait behind its organization's other queries, so the await resolves as
 * timed out after `deadlineMs` instead of holding the agent's turn
 * indefinitely.
 */
import { jest, describe, it, expect, afterEach } from "@jest/globals";

const mockFindById = jest.fn<(id: string) => Promise<unknown>>(async () => ({
  id: "job-1",
  status: "pending",
}));
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: { repository: { jobs: { findById: mockFindById } } },
}));
jest.unstable_mockModule("../../services/jobs.service.js", () => ({
  JobsService: { cancel: jest.fn(async () => ({})) },
}));
jest.unstable_mockModule("../../services/job-events.service.js", () => ({
  JobEventsService: { subscribe: () => () => {} },
}));

const { awaitJobTerminal } =
  await import("../../utils/await-job-terminal.util.js");

describe("awaitJobTerminal deadline (#1459)", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("resolves as timed out, with the last status it read, once the deadline passes", async () => {
    jest.useFakeTimers();
    const outcome = awaitJobTerminal("job-1", { deadlineMs: 5_000 });

    await jest.advanceTimersByTimeAsync(5_000);

    await expect(outcome).resolves.toEqual({
      status: "pending",
      result: null,
      error: null,
      timedOut: true,
    });
  });

  it("resolves with the terminal outcome before the deadline", async () => {
    jest.useFakeTimers();
    mockFindById.mockResolvedValue({
      id: "job-1",
      status: "completed",
      result: { ok: true },
      error: null,
    });
    const outcome = awaitJobTerminal("job-1", { deadlineMs: 5_000 });

    await jest.advanceTimersByTimeAsync(1_000);

    await expect(outcome).resolves.toEqual({
      status: "completed",
      result: { ok: true },
      error: null,
    });
  });
});
