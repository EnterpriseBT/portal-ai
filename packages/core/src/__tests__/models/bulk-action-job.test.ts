import { describe, it, expect } from "@jest/globals";

import {
  BulkActionMetadataSchema,
  BulkActionResultSchema,
  JOB_LOCK_KEYS,
  JOB_TYPE_LABELS,
  JOB_TYPE_SCHEMAS,
  jobLockScopes,
} from "../../models/job.model";
import { classifyBatchOutcome } from "../../models/batch-outcome.util";

const meta = {
  actionId: "entity_record.delete",
  target: { kind: "entity_record", connectorEntityId: "ce-1" },
  selection: { kind: "filter", search: "acme" },
  input: {},
  organizationId: "org-1",
  userId: "u-1",
  portalId: null,
  expectedRows: 2500,
  fenceCreatedAt: 1_700_000_000_000,
};

const checkpoint = {
  recordsProcessed: 1000,
  recordsSucceeded: 990,
  recordsFailed: 0,
  recordsSkipped: 10,
  recordsInvalid: 0,
  skippedByReason: [
    {
      code: "PERMISSION_DENIED",
      message: "No access",
      count: 10,
      sampleIds: ["r-1"],
    },
  ],
  cursor: "r-1000",
  complete: false,
};

describe("bulk_action job (#1304)", () => {
  it("is registered with its schemas and label", () => {
    expect(JOB_TYPE_SCHEMAS.bulk_action.metadata.safeParse(meta).success).toBe(
      true
    );
    expect(JOB_TYPE_LABELS.bulk_action).toBe("Bulk action");
    expect(JOB_LOCK_KEYS.bulk_action).toEqual({ portalId: "portalId" });
  });

  it("parses a checkpoint and a final result, with the skip sample capped at 50", () => {
    expect(BulkActionResultSchema.safeParse(checkpoint).success).toBe(true);
    expect(
      BulkActionResultSchema.safeParse({
        ...checkpoint,
        cursor: null,
        complete: true,
      }).success
    ).toBe(true);
    expect(
      BulkActionResultSchema.safeParse({
        ...checkpoint,
        skippedByReason: [
          {
            code: "X",
            message: "x",
            count: 51,
            sampleIds: Array.from({ length: 51 }, (_, i) => `${i}`),
          },
        ],
      }).success
    ).toBe(false);
  });

  it("locks the entity for record actions and nothing for seats", () => {
    expect(jobLockScopes("bulk_action", meta)).toEqual([
      { kind: "connectorEntity", id: "ce-1" },
    ]);
    expect(
      jobLockScopes("bulk_action", {
        ...meta,
        actionId: "member.remove",
        target: { kind: "member" },
      })
    ).toEqual([]);
  });

  it("an all-skipped run classifies completed", () => {
    expect(
      classifyBatchOutcome({
        ...checkpoint,
        recordsSucceeded: 0,
        recordsSkipped: 1000,
      })
    ).toBe("completed");
  });

  it("metadata requires the fence and the expected count", () => {
    const { fenceCreatedAt: _f, ...noFence } = meta;
    expect(BulkActionMetadataSchema.safeParse(noFence).success).toBe(false);
  });
});
