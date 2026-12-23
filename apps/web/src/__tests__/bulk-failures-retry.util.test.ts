import { describe, it, expect } from "@jest/globals";

import { retryFailedMessage } from "../utils/bulk-failures-retry.util";

describe("retryFailedMessage", () => {
  it("names the job's key column and asks for a filter on it", () => {
    const message = retryFailedMessage(
      { jobId: "job-1", sourceKeyColumn: "c_parcel_id" },
      ["p-1", "p-2"]
    );
    expect(message).toBe(
      "Retry the failed records from job job-1. " +
        'Their keys are values of the source column "c_parcel_id": p-1, p-2. ' +
        "Call transform_entity_records again with the same inputs and a " +
        'sourceFilter.whereSqlFragment of "c_parcel_id" IN (...) over these keys.'
    );
  });

  it("names entity_record_id for a job that had no keyField (#1418)", () => {
    expect(
      retryFailedMessage(
        { jobId: "job-2", sourceKeyColumn: "entity_record_id" },
        ["r-1"]
      )
    ).toContain('"entity_record_id" IN (...)');
  });

  it("keeps the old wording for a block stored before the column was named", () => {
    expect(retryFailedMessage({ jobId: "job-3" }, ["p-9"])).toBe(
      "Retry the failed records from job job-3. " +
        "The failed source keys are: p-9. " +
        "Call transform_entity_records again with the same expression " +
        "and a sourceFilter.whereSqlFragment that scopes to these keys."
    );
  });
});
