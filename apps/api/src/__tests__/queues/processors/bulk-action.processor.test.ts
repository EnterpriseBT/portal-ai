import { describe, it, expect } from "@jest/globals";
import { UnrecoverableError } from "bullmq";
import type { Job as BullJob } from "bullmq";

import { bulkActionProcessor } from "../../../queues/processors/bulk-action.processor.js";
import { processors } from "../../../queues/processors/index.js";

// #1304: a bulk_action job whose metadata doesn't parse fails at once and
// releases its lock instead of retrying.
describe("bulkActionProcessor (stub, #1304)", () => {
  it("is registered", () => {
    expect(processors.bulk_action).toBe(bulkActionProcessor);
  });

  it("fails unrecoverably", async () => {
    const job = { id: "j-1", data: {} } as unknown as Parameters<
      typeof bulkActionProcessor
    >[0] &
      BullJob;
    await expect(bulkActionProcessor(job)).rejects.toBeInstanceOf(
      UnrecoverableError
    );
  });
});
