import { describe, it, expect } from "@jest/globals";

import {
  CommitLayoutPlanRequestBodySchema,
  entityLabelTargetIssues,
  LayoutPlanCommitDraftRequestBodySchema,
} from "../../contracts/connector-instance-layout-plans.contract.js";
import { NAME_MAX_LENGTH } from "../../contracts/text-limits.contract.js";

const REGION_ID = "11111111-1111-4111-8111-111111111111";

const plan = (targetEntityDefinitionId: string) => ({
  planVersion: "1.0.0",
  workbookFingerprint: {
    sheetNames: ["Contacts"],
    dimensions: { Contacts: { rows: 4, cols: 1 } },
    anchorCells: [{ sheet: "Contacts", row: 1, col: 1, value: "name" }],
  },
  regions: [
    {
      id: REGION_ID,
      sheet: "Contacts",
      bounds: { startRow: 1, startCol: 1, endRow: 4, endCol: 1 },
      targetEntityDefinitionId,
      headerAxes: ["row"],
      segmentsByAxis: { row: [{ kind: "field", positionCount: 1 }] },
      headerStrategyByAxis: {
        row: {
          kind: "row",
          locator: { kind: "row", sheet: "Contacts", row: 1 },
          confidence: 0.95,
        },
      },
      identityStrategy: {
        kind: "column",
        sourceLocator: { kind: "column", sheet: "Contacts", col: 1 },
        confidence: 0.9,
      },
      columnBindings: [
        {
          sourceLocator: { kind: "byHeaderName", axis: "row", name: "name" },
          columnDefinitionId: "col-name",
          confidence: 0.92,
        },
      ],
      skipRules: [{ kind: "blank" }],
      drift: {
        headerShiftRows: 0,
        addedColumns: "halt",
        removedColumns: { max: 0, action: "halt" },
      },
      confidence: { region: 0.9, aggregate: 0.87 },
      warnings: [],
    },
  ],
  confidence: { overall: 0.9, perRegion: { [REGION_ID]: 0.9 } },
});

const body = (entityLabels: unknown) => ({
  connectorDefinitionId: "def",
  name: "Contacts upload",
  plan: plan("contacts"),
  uploadSessionId: "upload",
  entityLabels,
});

describe("LayoutPlanCommitDraftRequestBodySchema entityLabels (#1480)", () => {
  it("accepts a label for a key the plan targets", () => {
    const result = LayoutPlanCommitDraftRequestBodySchema.safeParse(
      body({ contacts: "Header only contacts" })
    );
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.data?.entityLabels).toEqual({
      contacts: "Header only contacts",
    });
  });

  it("refuses a label over the name limit at its key's path", () => {
    const result = LayoutPlanCommitDraftRequestBodySchema.safeParse(
      body({ contacts: "a".repeat(NAME_MAX_LENGTH + 1) })
    );
    expect(result.error!.issues).toEqual([
      expect.objectContaining({
        path: ["entityLabels", "contacts"],
        message: `Label must be ${NAME_MAX_LENGTH} characters or fewer`,
      }),
    ]);
  });

  it("refuses a label for a key no region targets", () => {
    const result = LayoutPlanCommitDraftRequestBodySchema.safeParse(
      body({ deals: "Deals" })
    );
    expect(result.error!.issues).toEqual([
      expect.objectContaining({
        path: ["entityLabels", "deals"],
        message: 'Label given for "deals", which no region targets',
      }),
    ]);
  });

  it("refuses an empty label", () => {
    const result = LayoutPlanCommitDraftRequestBodySchema.safeParse(
      body({ contacts: "   " })
    );
    expect(result.error!.issues).toEqual([
      expect.objectContaining({
        path: ["entityLabels", "contacts"],
        message: "Label is required",
      }),
    ]);
  });

  it("is optional", () => {
    const { entityLabels: _unused, ...rest } = body(undefined);
    expect(LayoutPlanCommitDraftRequestBodySchema.safeParse(rest).success).toBe(
      true
    );
  });
});

describe("CommitLayoutPlanRequestBodySchema entityLabels (#1480)", () => {
  it("accepts labels on a recommit, by key", () => {
    const result = CommitLayoutPlanRequestBodySchema.safeParse({
      connectorInstanceId: "ci_1",
      entityLabels: { deals: "Deals pipeline" },
    });
    expect(result.error?.issues ?? []).toEqual([]);
    expect(result.data?.entityLabels).toEqual({ deals: "Deals pipeline" });
  });

  it("holds each label to the same rules as the draft commit", () => {
    const parse = (label: string) =>
      CommitLayoutPlanRequestBodySchema.safeParse({
        connectorInstanceId: "ci_1",
        entityLabels: { deals: label },
      }).error?.issues.map((i) => i.message);
    expect(parse("a".repeat(NAME_MAX_LENGTH + 1))).toEqual([
      `Label must be ${NAME_MAX_LENGTH} characters or fewer`,
    ]);
    expect(parse("   ")).toEqual(["Label is required"]);
  });

  it("entityLabelTargetIssues names each key no region of the plan targets", () => {
    expect(
      entityLabelTargetIssues(
        { contacts: "Contacts", deals: "Deals" },
        plan("contacts") as never
      )
    ).toEqual([
      {
        key: "deals",
        message: 'Label given for "deals", which no region targets',
      },
    ]);
  });
});
