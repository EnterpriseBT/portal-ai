import { describe, it, expect } from "@jest/globals";

import type { RegionDraft, Workbook } from "../../../modules/RegionEditor";

import type { LayoutPlan } from "@portalai/core/contracts";

import {
  draftsToRegions,
  entityLabelsForRegions,
  entityOptionsFromWorkbook,
  mergeStagedEntityOptions,
  sheetEntityKeyCandidates,
  orphanToDraft,
  overallConfidenceFromPlan,
  planRegionsToDrafts,
  preserveUserRegionConfig,
  regionDraftsToHints,
  remapSelectedRegionId,
  splitPlanRegionsBySheet,
} from "../utils/layout-plan-mapping.util";

const makeWorkbook = (): Workbook => ({
  sheets: [
    {
      id: "sheet_a",
      name: "Alpha",
      rowCount: 3,
      colCount: 2,
      cells: [
        ["Name", "Email"],
        ["Alice", "alice@example.com"],
        ["Bob", "bob@example.com"],
      ],
    },
    {
      id: "sheet_b",
      name: "Beta",
      rowCount: 2,
      colCount: 1,
      cells: [["onlyvalue"], [42]],
    },
  ],
});

const baseDraft = (overrides: Partial<RegionDraft> = {}): RegionDraft => ({
  id: "r1",
  sheetId: "sheet_a",
  bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 1 },
  headerAxes: ["row"],
  segmentsByAxis: { row: [{ kind: "field", positionCount: 2 }] },
  targetEntityDefinitionId: "ent_contact",
  ...overrides,
});

/** Segments with a pivot, which a cellValueField needs (#998). */
const pivotedRow = (): RegionDraft["segmentsByAxis"] => ({
  row: [
    { kind: "field", positionCount: 1 },
    {
      kind: "pivot",
      id: "rp1",
      axisName: "Quarter",
      axisNameSource: "user",
      positionCount: 1,
    },
  ],
});

describe("regionDraftsToHints", () => {
  it("returns [] for empty input", () => {
    expect(regionDraftsToHints(makeWorkbook(), [])).toEqual([]);
  });

  it("resolves sheetId to the workbook's sheet name", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [baseDraft()]);
    expect(hints).toHaveLength(1);
    expect(hints[0].sheet).toBe("Alpha");
  });

  it("drops drafts missing a bound entity", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft(),
      baseDraft({ id: "r2", targetEntityDefinitionId: null }),
    ]);
    expect(hints).toHaveLength(1);
    expect(hints[0].targetEntityDefinitionId).toBe("ent_contact");
  });

  it("passes user-confirmed cell-value field + anchor fields through (anchor converted 0→1-indexed)", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        segmentsByAxis: pivotedRow(),
        cellValueField: { name: "Revenue", nameSource: "user" },
        axisAnchorCell: { row: 2, col: 1 },
        proposedLabel: "Quarterly fact",
      }),
    ]);
    expect(hints[0]).toEqual(
      expect.objectContaining({
        cellValueField: { name: "Revenue", nameSource: "user" },
        axisAnchorCell: { row: 3, col: 2 },
        proposedLabel: "Quarterly fact",
      })
    );
  });

  it("forwards cellValueField verbatim regardless of nameSource", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        segmentsByAxis: pivotedRow(),
        cellValueField: { name: "metric", nameSource: "anchor-cell" },
        axisAnchorCell: { row: 0, col: 0 },
      }),
    ]);
    expect(hints[0].cellValueField).toEqual({
      name: "metric",
      nameSource: "anchor-cell",
    });
    expect(hints[0].axisAnchorCell).toEqual({ row: 1, col: 1 });
  });

  it("forwards AI-suggested cellValueField names", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        segmentsByAxis: pivotedRow(),
        cellValueField: { name: "Revenue", nameSource: "ai" },
      }),
    ]);
    expect(hints[0].cellValueField).toEqual({
      name: "Revenue",
      nameSource: "ai",
    });
  });

  it("forwards intersectionCellValueFields onto the hint so re-interpret keeps per-block names", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 2 },
        headerAxes: ["row", "column"],
        segmentsByAxis: {
          row: [
            { kind: "field", positionCount: 1 },
            {
              kind: "pivot",
              id: "rp1",
              axisName: "Quarter",
              axisNameSource: "user",
              positionCount: 2,
            },
          ],
          column: [
            { kind: "field", positionCount: 1 },
            {
              kind: "pivot",
              id: "cp1",
              axisName: "Metric",
              axisNameSource: "user",
              positionCount: 1,
            },
            {
              kind: "pivot",
              id: "cp2",
              axisName: "Unit",
              axisNameSource: "user",
              positionCount: 1,
            },
          ],
        },
        cellValueField: { name: "value", nameSource: "user" },
        intersectionCellValueFields: {
          rp1__cp1: { name: "Revenue", nameSource: "user" },
          rp1__cp2: {
            name: "Headcount",
            nameSource: "user",
            columnDefinitionId: "coldef_headcount",
          },
        },
      }),
    ]);
    expect(hints[0].intersectionCellValueFields).toEqual({
      rp1__cp1: { name: "Revenue", nameSource: "user" },
      rp1__cp2: {
        name: "Headcount",
        nameSource: "user",
        columnDefinitionId: "coldef_headcount",
      },
    });
  });

  it("forwards the draft's segmentsByAxis verbatim", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        bounds: { startRow: 0, startCol: 0, endRow: 2, endCol: 3 },
        segmentsByAxis: { row: [{ kind: "field", positionCount: 4 }] },
      }),
    ]);
    expect(hints[0].headerAxes).toEqual(["row"]);
    expect(hints[0].segmentsByAxis).toEqual({
      row: [{ kind: "field", positionCount: 4 }],
    });
  });

  it("emits a headerless hint with recordsAxis when headerAxes is empty", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        headerAxes: [],
        segmentsByAxis: undefined,
        recordsAxis: "row",
      }),
    ]);
    expect(hints[0].headerAxes).toEqual([]);
    expect(hints[0].recordsAxis).toBe("row");
    expect(hints[0].segmentsByAxis).toBeUndefined();
  });

  it("converts 0-indexed frontend bounds to 1-indexed backend bounds", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        bounds: { startRow: 0, endRow: 4, startCol: 0, endCol: 34 },
      }),
    ]);
    expect(hints[0].bounds).toEqual({
      startRow: 1,
      endRow: 5,
      startCol: 1,
      endCol: 35,
    });
  });

  it("throws when a draft's sheetId cannot be resolved", () => {
    expect(() =>
      regionDraftsToHints(makeWorkbook(), [
        baseDraft({ sheetId: "sheet_missing" }),
      ])
    ).toThrow(/sheet_missing/);
  });

  it("emits hint.identityStrategy when the draft locks rowPosition with source: 'user'", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        identityStrategy: {
          kind: "rowPosition",
          source: "user",
          confidence: 0,
        },
      }),
    ]);
    expect(hints[0].identityStrategy).toEqual({
      kind: "rowPosition",
      source: "user",
      confidence: 0,
    });
  });

  it("emits hint.identityStrategy when the draft locks a column locator with source: 'user'", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        identityStrategy: {
          kind: "column",
          source: "user",
          confidence: 0.7,
          rawLocator: { kind: "column", sheet: "Alpha", col: 2 },
        },
      }),
    ]);
    expect(hints[0].identityStrategy).toEqual({
      kind: "column",
      source: "user",
      confidence: 0.7,
      sourceLocator: { kind: "column", sheet: "Alpha", col: 2 },
    });
  });

  it("omits hint.identityStrategy when the draft's source is 'heuristic' (so interpret re-detects)", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        identityStrategy: {
          kind: "rowPosition",
          source: "heuristic",
          confidence: 0,
        },
      }),
    ]);
    expect(hints[0].identityStrategy).toBeUndefined();
  });

  it("omits hint.identityStrategy when the draft has no identityStrategy at all (back-compat)", () => {
    const hints = regionDraftsToHints(makeWorkbook(), [baseDraft()]);
    expect(hints[0].identityStrategy).toBeUndefined();
  });
});

describe("planRegionsToDrafts", () => {
  // Narrow plan-shaped fixture — `planRegionsToDrafts` only reads fields
  // enumerated in this fixture, so we skip the full LayoutPlan envelope.
  const plan = {
    regions: [
      {
        id: "region-1-Alpha-1x1",
        sheet: "Alpha",
        bounds: { startRow: 1, endRow: 3, startCol: 1, endCol: 2 },
        targetEntityDefinitionId: "ent_contact",
        headerAxes: ["row" as const],
        segmentsByAxis: {
          row: [{ kind: "field" as const, positionCount: 2 }],
        },
        headerStrategyByAxis: {
          row: {
            kind: "row" as const,
            locator: { kind: "row" as const, sheet: "Alpha", row: 1 },
            confidence: 0.95,
          },
        },
        identityStrategy: { kind: "rowPosition" as const, confidence: 0.9 },
        columnBindings: [
          {
            sourceLocator: {
              kind: "byHeaderName" as const,
              axis: "row" as const,
              name: "Name",
            },
            columnDefinitionId: "coldef_name",
            confidence: 0.95,
          },
          {
            sourceLocator: {
              kind: "byPositionIndex" as const,
              axis: "row" as const,
              index: 2,
            },
            columnDefinitionId: "coldef_email",
            confidence: 0.7,
            rationale: "matched by position",
          },
        ],
        skipRules: [],
        drift: { boundsPolicy: "auto" as const },
        confidence: { region: 0.9, aggregate: 0.85 },
        warnings: [],
      },
    ],
    confidence: {
      overall: 0.85,
      perRegion: { "region-1-Alpha-1x1": 0.85 },
    },
  } as unknown as Parameters<typeof planRegionsToDrafts>[0];

  it("produces one draft per plan region", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    expect(drafts).toHaveLength(1);
  });

  it("resolves the plan's sheet name back to the workbook sheetId", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    expect(drafts[0].sheetId).toBe("sheet_a");
  });

  it("converts 1-indexed backend bounds to 0-indexed frontend bounds", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    expect(drafts[0].bounds).toEqual({
      startRow: 0,
      endRow: 2,
      startCol: 0,
      endCol: 1,
    });
  });

  it("preserves the plan region's id so drafts and plan.regions match by id", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    expect(drafts[0].id).toBe(plan.regions[0].id);
  });

  it("maps backend ColumnBinding locators into frontend string sourceLocators", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    const bindings = drafts[0].columnBindings ?? [];
    expect(bindings).toHaveLength(2);
    expect(bindings[0].sourceLocator).toBe("header:row:Name");
    expect(bindings[1].sourceLocator).toBe("pos:row:2");
  });

  it("copies confidence (region aggregate) and warnings through", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    expect(drafts[0].confidence).toBe(0.85);
    expect(drafts[0].warnings).toEqual([]);
  });

  it("throws when the plan references a sheet name not in the workbook", () => {
    const bad = {
      ...plan,
      regions: [{ ...plan.regions[0], sheet: "NoSuchSheet" }],
    } as unknown as Parameters<typeof planRegionsToDrafts>[0];
    expect(() => planRegionsToDrafts(bad, makeWorkbook())).toThrow(
      /NoSuchSheet/
    );
  });

  it("copies identityStrategy.source from the plan into the draft", () => {
    const planWithUserSource = {
      ...plan,
      regions: [
        {
          ...plan.regions[0],
          identityStrategy: {
            kind: "rowPosition" as const,
            confidence: 0,
            source: "user" as const,
          },
        },
      ],
    } as unknown as Parameters<typeof planRegionsToDrafts>[0];
    const drafts = planRegionsToDrafts(planWithUserSource, makeWorkbook());
    expect(drafts[0].identityStrategy?.source).toBe("user");
  });

  it("defaults identityStrategy.source to 'heuristic' on the draft when the plan omits it", () => {
    // The fixture's identityStrategy has no `source` key; the helper must
    // fill `"heuristic"` so the editor knows the choice was auto-detected.
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    expect(drafts[0].identityStrategy?.source).toBe("heuristic");
  });

  it("preserves the structured locator on the draft when the plan carries a column-locator strategy", () => {
    const planWithLocator = {
      ...plan,
      regions: [
        {
          ...plan.regions[0],
          identityStrategy: {
            kind: "column" as const,
            sourceLocator: {
              kind: "column" as const,
              sheet: "Alpha",
              col: 1,
            },
            confidence: 0.7,
            source: "user" as const,
          },
        },
      ],
    } as unknown as Parameters<typeof planRegionsToDrafts>[0];
    const drafts = planRegionsToDrafts(planWithLocator, makeWorkbook());
    expect(drafts[0].identityStrategy).toEqual(
      expect.objectContaining({
        kind: "column",
        source: "user",
        confidence: 0.7,
        rawLocator: { kind: "column", sheet: "Alpha", col: 1 },
      })
    );
  });
});

describe("preserveUserRegionConfig", () => {
  const baseRegion: LayoutPlan["regions"][number] = {
    id: "region-1",
    sheet: "Alpha",
    bounds: { startRow: 1, endRow: 3, startCol: 1, endCol: 2 },
    targetEntityDefinitionId: "ent_contact",
    headerAxes: ["row"],
    segmentsByAxis: {
      row: [{ kind: "field", positionCount: 2 }],
    },
    headerStrategyByAxis: {
      row: {
        kind: "row",
        locator: { kind: "row", sheet: "Alpha", row: 1 },
        confidence: 0.95,
      },
    },
    identityStrategy: { kind: "rowPosition", confidence: 0.9 },
    columnBindings: [],
    skipRules: [],
    drift: {
      headerShiftRows: 0,
      addedColumns: "halt",
      removedColumns: { max: 0, action: "halt" },
    },
    confidence: { region: 0.9, aggregate: 0.85 },
    warnings: [],
  };
  const basePlan: LayoutPlan = {
    planVersion: "1.0.0",
    workbookFingerprint: {
      sheetNames: ["Alpha"],
      dimensions: { Alpha: { rows: 3, cols: 2 } },
      anchorCells: [],
    },
    regions: [baseRegion],
    confidence: { overall: 0.85, perRegion: { "region-1": 0.85 } },
  };

  it("copies columnOverrides from the prior draft onto the plan", () => {
    const result = preserveUserRegionConfig(basePlan, [
      baseDraft({ columnOverrides: { columnA: "customerName" } }),
    ]);
    expect(result.regions[0].columnOverrides).toEqual({
      columnA: "customerName",
    });
  });

  it("maps draft skip rules, dropping cellMatches rules without a crossAxisIndex", () => {
    const result = preserveUserRegionConfig(basePlan, [
      baseDraft({
        skipRules: [
          { kind: "blank" },
          { kind: "cellMatches", crossAxisIndex: 2, pattern: "^total" },
          // Mid-edit — no crossAxisIndex yet. Must be dropped so we don't
          // violate the backend schema's nonnegative-integer requirement.
          { kind: "cellMatches", crossAxisIndex: undefined, pattern: "X" },
        ],
      }),
    ]);
    expect(result.regions[0].skipRules).toEqual([
      { kind: "blank" },
      { kind: "cellMatches", crossAxisIndex: 2, pattern: "^total" },
    ]);
  });

  it("aligns drafts to plan regions by index, skipping drafts without an entity", () => {
    const twoRegionPlan: LayoutPlan = {
      ...basePlan,
      regions: [
        baseRegion,
        { ...baseRegion, id: "region-2", bounds: baseRegion.bounds },
      ],
    };
    const result = preserveUserRegionConfig(twoRegionPlan, [
      baseDraft({ targetEntityDefinitionId: null }), // dropped by filter
      baseDraft({ columnOverrides: { a: "first" } }),
      baseDraft({ columnOverrides: { b: "second" } }),
    ]);
    expect(result.regions[0].columnOverrides).toEqual({ a: "first" });
    expect(result.regions[1].columnOverrides).toEqual({ b: "second" });
  });

  it("returns the plan unchanged when no drafts have a target entity", () => {
    const result = preserveUserRegionConfig(basePlan, [
      baseDraft({ targetEntityDefinitionId: null }),
    ]);
    expect(result).toBe(basePlan);
  });

  describe("— pivot binding adoption", () => {
    // Re-interpret carries the latest classifier output for pivot/cellValueField
    // on the response. The user's prior draft holds its own segment edits but
    // a (stale) columnDefinitionId — preserveUserRegionConfig must keep the
    // user's name/positionCount knobs and adopt the response's freshly-
    // classified columnDefinitionId so the review chip never falls back to
    // "Unbound" after a re-interpret.
    const pivotPlanRegion: LayoutPlan["regions"][number] = {
      ...baseRegion,
      bounds: { startRow: 1, endRow: 3, startCol: 1, endCol: 4 },
      segmentsByAxis: {
        row: [
          { kind: "field", positionCount: 1 },
          {
            kind: "pivot",
            id: "pivot-1",
            axisName: "timestamp",
            axisNameSource: "user",
            positionCount: 3,
            columnDefinitionId: "coldef_timestamp_fresh",
          },
        ],
      },
      cellValueField: {
        name: "amount",
        nameSource: "user",
        columnDefinitionId: "coldef_amount_fresh",
      },
    };
    const pivotPlan: LayoutPlan = {
      ...basePlan,
      regions: [pivotPlanRegion],
    };

    it("adopts the response's pivot columnDefinitionId, keeping the prior axisName/positionCount", () => {
      const result = preserveUserRegionConfig(pivotPlan, [
        baseDraft({
          bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 3 },
          segmentsByAxis: {
            row: [
              { kind: "field", positionCount: 1 },
              {
                kind: "pivot",
                id: "pivot-1",
                axisName: "timestamp",
                axisNameSource: "user",
                positionCount: 3,
                // Prior draft's stale binding — must NOT clobber the response.
                columnDefinitionId: "coldef_stale",
              },
            ],
          },
          cellValueField: {
            name: "amount",
            nameSource: "user",
            columnDefinitionId: "coldef_amount_stale",
          },
        }),
      ]);
      const pivot = result.regions[0].segmentsByAxis?.row?.find(
        (s) => s.kind === "pivot"
      );
      expect(pivot?.kind).toBe("pivot");
      if (pivot?.kind === "pivot") {
        expect(pivot.axisName).toBe("timestamp");
        expect(pivot.axisNameSource).toBe("user");
        expect(pivot.columnDefinitionId).toBe("coldef_timestamp_fresh");
      }
      expect(result.regions[0].cellValueField).toMatchObject({
        name: "amount",
        nameSource: "user",
        columnDefinitionId: "coldef_amount_fresh",
      });
    });

    it("leaves the prior pivot columnDefinitionId intact when the response didn't classify one", () => {
      // Response has the pivot segment but no columnDefinitionId (e.g. no
      // text-fallback wired). The user's prior draft must still win in that
      // case — re-interpret can't be allowed to drop a previously-bound
      // pivot to undefined.
      const responseMinusBinding: LayoutPlan = {
        ...pivotPlan,
        regions: [
          {
            ...pivotPlanRegion,
            segmentsByAxis: {
              row: [
                { kind: "field", positionCount: 1 },
                {
                  kind: "pivot",
                  id: "pivot-1",
                  axisName: "timestamp",
                  axisNameSource: "user",
                  positionCount: 3,
                },
              ],
            },
            cellValueField: { name: "amount", nameSource: "user" },
          },
        ],
      };
      const result = preserveUserRegionConfig(responseMinusBinding, [
        baseDraft({
          bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 3 },
          segmentsByAxis: {
            row: [
              { kind: "field", positionCount: 1 },
              {
                kind: "pivot",
                id: "pivot-1",
                axisName: "timestamp",
                axisNameSource: "user",
                positionCount: 3,
                columnDefinitionId: "coldef_user_pinned",
              },
            ],
          },
          cellValueField: {
            name: "amount",
            nameSource: "user",
            columnDefinitionId: "coldef_user_pinned_amount",
          },
        }),
      ]);
      const pivot = result.regions[0].segmentsByAxis?.row?.find(
        (s) => s.kind === "pivot"
      );
      if (pivot?.kind === "pivot") {
        expect(pivot.columnDefinitionId).toBe("coldef_user_pinned");
      }
      expect(result.regions[0].cellValueField?.columnDefinitionId).toBe(
        "coldef_user_pinned_amount"
      );
    });
  });

  describe("— binding overrides", () => {
    const baseBackendBinding: LayoutPlan["regions"][number]["columnBindings"][number] =
      {
        sourceLocator: { kind: "byHeaderName", axis: "row", name: "Email" },
        columnDefinitionId: "coldef_email",
        confidence: 0.9,
      };
    const regionWithBindings: LayoutPlan["regions"][number] = {
      ...baseRegion,
      columnBindings: [
        baseBackendBinding,
        {
          sourceLocator: { kind: "byPositionIndex", axis: "row", index: 2 },
          columnDefinitionId: "coldef_name",
          confidence: 0.7,
        },
      ],
    };
    const planWithBindings: LayoutPlan = {
      ...basePlan,
      regions: [regionWithBindings],
    };

    it("carries binding-level overrides from prior drafts onto the plan, matching by serialized sourceLocator", () => {
      const result = preserveUserRegionConfig(planWithBindings, [
        baseDraft({
          columnBindings: [
            {
              sourceLocator: "header:row:Email",
              columnDefinitionId: "coldef_email",
              confidence: 0.9,
              excluded: false,
              normalizedKey: "email_override",
              required: true,
              defaultValue: "unknown@example.com",
              format: "lowercase",
              enumValues: null,
              refEntityKey: null,
              refNormalizedKey: null,
            },
            {
              sourceLocator: "pos:row:2",
              columnDefinitionId: "coldef_name",
              confidence: 0.7,
              excluded: true,
            },
          ],
        }),
      ]);
      const bindings = result.regions[0].columnBindings;
      expect(bindings[0]).toMatchObject({
        sourceLocator: { kind: "byHeaderName", axis: "row", name: "Email" },
        columnDefinitionId: "coldef_email",
        normalizedKey: "email_override",
        required: true,
        defaultValue: "unknown@example.com",
        format: "lowercase",
      });
      expect(bindings[1].excluded).toBe(true);
    });

    it("prefers the user's columnDefinitionId override when prior draft differs from plan", () => {
      const result = preserveUserRegionConfig(planWithBindings, [
        baseDraft({
          columnBindings: [
            {
              sourceLocator: "header:row:Email",
              columnDefinitionId: "coldef_email_rebind",
              confidence: 1,
            },
          ],
        }),
      ]);
      expect(result.regions[0].columnBindings[0].columnDefinitionId).toBe(
        "coldef_email_rebind"
      );
    });

    it("leaves non-overridden fields as interpret returned them", () => {
      const result = preserveUserRegionConfig(planWithBindings, [
        baseDraft({
          columnBindings: [
            {
              sourceLocator: "header:row:Email",
              columnDefinitionId: "coldef_email",
              confidence: 0.9,
              // no override fields set
            },
          ],
        }),
      ]);
      expect(result.regions[0].columnBindings[0]).toEqual(baseBackendBinding);
    });

    it("drops prior overrides when the plan no longer carries a matching binding", () => {
      const result = preserveUserRegionConfig(planWithBindings, [
        baseDraft({
          columnBindings: [
            {
              sourceLocator: "header:row:PhantomColumn",
              columnDefinitionId: "coldef_ghost",
              confidence: 1,
              excluded: true,
            },
          ],
        }),
      ]);
      const bindings = result.regions[0].columnBindings;
      expect(bindings).toHaveLength(2);
      expect(bindings.some((b) => "excluded" in b && b.excluded === true)).toBe(
        false
      );
    });

    it("skips binding merge when the prior draft has no columnBindings", () => {
      const result = preserveUserRegionConfig(planWithBindings, [
        baseDraft({ columnBindings: undefined }),
      ]);
      expect(result.regions[0].columnBindings).toEqual(
        regionWithBindings.columnBindings
      );
    });
  });
});

describe("planRegionsToDrafts — binding overrides", () => {
  it("copies excluded / normalizedKey / required / defaultValue / format / enumValues / refEntityKey / refNormalizedKey from each binding onto the resulting draft", () => {
    const plan = {
      regions: [
        {
          id: "region-1",
          sheet: "Alpha",
          bounds: { startRow: 1, endRow: 3, startCol: 1, endCol: 2 },
          targetEntityDefinitionId: "ent_contact",
          headerAxes: ["row" as const],
          segmentsByAxis: {
            row: [{ kind: "field" as const, positionCount: 2 }],
          },
          headerStrategyByAxis: {
            row: {
              kind: "row" as const,
              locator: { kind: "row" as const, sheet: "Alpha", row: 1 },
              confidence: 0.95,
            },
          },
          identityStrategy: { kind: "rowPosition" as const, confidence: 0.9 },
          columnBindings: [
            {
              sourceLocator: {
                kind: "byHeaderName" as const,
                axis: "row" as const,
                name: "Email",
              },
              columnDefinitionId: "coldef_email",
              confidence: 0.9,
              excluded: true,
              normalizedKey: "email_override",
              required: true,
              defaultValue: "foo",
              format: "lowercase",
              enumValues: ["A", "B"],
              refEntityKey: "customers",
              refNormalizedKey: "id",
            },
          ],
          skipRules: [],
          drift: { boundsPolicy: "auto" as const },
          confidence: { region: 0.9, aggregate: 0.85 },
          warnings: [],
        },
      ],
      confidence: { overall: 0.85, perRegion: { "region-1": 0.85 } },
    } as unknown as Parameters<typeof planRegionsToDrafts>[0];
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    const binding = drafts[0].columnBindings?.[0];
    expect(binding).toMatchObject({
      sourceLocator: "header:row:Email",
      columnDefinitionId: "coldef_email",
      excluded: true,
      normalizedKey: "email_override",
      required: true,
      defaultValue: "foo",
      format: "lowercase",
      enumValues: ["A", "B"],
      refEntityKey: "customers",
      refNormalizedKey: "id",
    });
  });
});

describe("overallConfidenceFromPlan", () => {
  it("returns plan.confidence.overall", () => {
    expect(
      overallConfidenceFromPlan({
        confidence: { overall: 0.42, perRegion: {} },
      })
    ).toBe(0.42);
  });
});

describe("entityOptionsFromWorkbook", () => {
  it("returns [] for a null workbook", () => {
    expect(entityOptionsFromWorkbook(null)).toEqual([]);
  });

  it("produces one staged option per sheet, labelled with the sheet's name and keyed from it (#1480)", () => {
    const options = entityOptionsFromWorkbook(makeWorkbook());
    expect(options).toEqual([
      { value: "alpha", label: "Alpha", source: "staged" },
      { value: "beta", label: "Beta", source: "staged" },
    ]);
  });

  it("preserves sheet order", () => {
    const options = entityOptionsFromWorkbook({
      sheets: [
        { id: "z", name: "Z", rowCount: 1, colCount: 1, cells: [["x"]] },
        { id: "a", name: "A", rowCount: 1, colCount: 1, cells: [["y"]] },
      ],
    });
    expect(options.map((o) => o.label)).toEqual(["Z", "A"]);
  });

  it("flags every option as 'staged' so the editor knows they're not DB-backed", () => {
    const options = entityOptionsFromWorkbook(makeWorkbook());
    expect(options.every((o) => o.source === "staged")).toBe(true);
  });
});

describe("entityOptionsFromWorkbook — sheet entity keys (#1480)", () => {
  const KEY_PATTERN = /^[a-z][a-z0-9_]*$/;
  const sheet = (id: string, name: string) => ({
    id,
    name,
    rowCount: 1,
    colCount: 1,
    cells: [["x"]],
  });

  it("gives a tab with punctuation a valid key, not its sheet id, labelled with the tab's name", () => {
    const [option] = entityOptionsFromWorkbook({
      sheets: [sheet("sheet_0_q3-sales", "Q3-Sales")],
    });
    expect(option!.value).toMatch(KEY_PATTERN);
    expect(option!.value.length).toBeLessThanOrEqual(58);
    expect(option!.value).not.toBe("sheet_0_q3-sales");
    expect(option!.label).toBe("Q3-Sales");
  });

  it("gives a tab named with a leading digit, or with nothing usable, a valid key", () => {
    const options = entityOptionsFromWorkbook({
      sheets: [sheet("sheet_0_2024", "2024"), sheet("sheet_1_!!!", "!!!")],
    });
    expect(options.map((o) => o.value)).toEqual(["f_2024", "field"]);
  });

  it("steps a taken tab key to the workbook name plus the tab, then to a numbered suffix", () => {
    const wb = { sheets: [sheet("s0", "Contacts")] };
    expect(
      entityOptionsFromWorkbook(wb, {
        workbookName: "Q3 Forecast",
        takenKeys: new Set(["contacts"]),
      })[0]!.value
    ).toBe("q3_forecast_contacts");
    expect(
      entityOptionsFromWorkbook(wb, {
        workbookName: "Q3 Forecast",
        takenKeys: new Set([
          "contacts",
          "q3_forecast_contacts",
          "q3_forecast_contacts_2",
        ]),
      })[0]!.value
    ).toBe("q3_forecast_contacts_3");
  });

  it("names a generic tab (Sheet1) by the workbook too, even when its own key is free", () => {
    const [option] = entityOptionsFromWorkbook(
      { sheets: [sheet("s0", "Sheet1")] },
      { workbookName: "Q3 Forecast" }
    );
    expect(option!.value).toBe("q3_forecast_sheet1");
    expect(option!.label).toBe("Sheet1");
  });

  it("keeps a generic tab's own key when there's no workbook name and it's free", () => {
    const [option] = entityOptionsFromWorkbook({
      sheets: [sheet("s0", "Sheet1")],
    });
    expect(option!.value).toBe("sheet1");
  });

  it("gives two tabs that normalize alike distinct keys", () => {
    const options = entityOptionsFromWorkbook({
      sheets: [sheet("s0", "Q3 Sales"), sheet("s1", "Q3-Sales")],
    });
    expect(options.map((o) => o.value)).toEqual(["q3_sales", "q3_sales_2"]);
  });

  it("keeps a suffixed key within 58 characters", () => {
    const long = "a".repeat(70);
    const [option] = entityOptionsFromWorkbook(
      { sheets: [sheet("s0", long)] },
      { takenKeys: new Set(["a".repeat(58)]) }
    );
    expect(option!.value).toMatch(KEY_PATTERN);
    expect(option!.value.length).toBeLessThanOrEqual(58);
    expect(option!.value.endsWith("_2")).toBe(true);
  });
});

describe("sheetEntityKeyCandidates (#1480)", () => {
  it("lists each tab's key and its workbook-plus-tab key, once each", () => {
    expect(
      sheetEntityKeyCandidates(makeWorkbook(), "Q3 Forecast").sort()
    ).toEqual(["alpha", "beta", "q3_forecast_alpha", "q3_forecast_beta"]);
    expect(sheetEntityKeyCandidates(makeWorkbook()).sort()).toEqual([
      "alpha",
      "beta",
    ]);
    expect(sheetEntityKeyCandidates(null)).toEqual([]);
  });
});

describe("sheet keys against the organization's keys (#1480)", () => {
  // What `keys-in-use` answers with `includeNumbered`: each candidate in use,
  // and any `<candidate>_<digits>` in use.
  const lookup = (orgKeys: string[], candidates: string[]) =>
    new Set(
      orgKeys.filter((k) =>
        candidates.some(
          (c) =>
            k === c ||
            (k.startsWith(`${c}_`) && /^\d+$/.test(k.slice(c.length + 1)))
        )
      )
    );
  const sheet = (name: string) => ({
    id: "s0",
    name,
    rowCount: 1,
    colCount: 1,
    cells: [["x"]],
  });

  it.each([57, 58])(
    "never proposes a cut %i-character key another connector holds",
    (length) => {
      const base = "a".repeat(length);
      const stem = "a".repeat(56);
      const orgKeys = [base, `${stem}_2`];
      const workbook = { sheets: [sheet(base)] };
      const takenKeys = lookup(orgKeys, sheetEntityKeyCandidates(workbook));
      const [option] = entityOptionsFromWorkbook(workbook, { takenKeys });
      expect(orgKeys).not.toContain(option!.value);
      expect(option!.value.length).toBeLessThanOrEqual(58);
    }
  );

  it("never proposes a cut workbook-plus-tab key another connector holds", () => {
    const workbookName = "w".repeat(55);
    const workbook = { sheets: [sheet("Sheet1")] };
    const base = `${workbookName}_sheet1`.slice(0, 58);
    const stem = base.slice(0, 56).replace(/_+$/, "");
    const orgKeys = [base, `${stem}_2`];
    const takenKeys = lookup(
      orgKeys,
      sheetEntityKeyCandidates(workbook, workbookName)
    );
    const [option] = entityOptionsFromWorkbook(workbook, {
      workbookName,
      takenKeys,
    });
    expect(orgKeys).not.toContain(option!.value);
  });
});

describe("entityLabelsForRegions (#1480)", () => {
  const region = (target: string | null): RegionDraft => ({
    id: `r_${target}`,
    sheetId: "s0",
    bounds: { startRow: 0, endRow: 1, startCol: 0, endCol: 0 },
    targetEntityDefinitionId: target,
  });

  it("maps each staged target to its option's label, skipping DB options and unbound regions", () => {
    expect(
      entityLabelsForRegions(
        [region("contacts"), region("contacts"), region("deals"), region(null)],
        [
          {
            value: "contacts",
            label: "Header only contacts",
            source: "staged",
          },
          { value: "deals", label: "Deals", source: "db" },
        ]
      )
    ).toEqual({ contacts: "Header only contacts" });
  });
});

describe("mergeStagedEntityOptions", () => {
  const sheetOptions = entityOptionsFromWorkbook(makeWorkbook());

  it("returns sheet options unchanged when no extras are staged", () => {
    expect(mergeStagedEntityOptions(sheetOptions, [])).toEqual(sheetOptions);
  });

  it("appends staged extras after sheet options in insertion order", () => {
    const merged = mergeStagedEntityOptions(sheetOptions, [
      { value: "custom_a", label: "Custom A", source: "staged" },
      { value: "custom_b", label: "Custom B", source: "staged" },
    ]);
    expect(merged.map((o) => o.value)).toEqual([
      "alpha",
      "beta",
      "custom_a",
      "custom_b",
    ]);
  });

  it("drops staged entries that collide with a sheet option's value", () => {
    const merged = mergeStagedEntityOptions(sheetOptions, [
      { value: "alpha", label: "Renamed", source: "staged" },
      { value: "custom_x", label: "Custom X", source: "staged" },
    ]);
    expect(merged.map((o) => o.value)).toEqual(["alpha", "beta", "custom_x"]);
    // Sheet option keeps its original label.
    expect(merged.find((o) => o.value === "alpha")?.label).toBe("Alpha");
  });

  it("lets an existing entity replace a sheet option with its key, keeping the entity's label (#1480)", () => {
    const merged = mergeStagedEntityOptions(sheetOptions, [
      { value: "alpha", label: "Renamed alpha", source: "db" },
    ]);
    expect(merged).toEqual([
      { value: "alpha", label: "Renamed alpha", source: "db" },
      { value: "beta", label: "Beta", source: "staged" },
    ]);
  });
});

describe("draftsToRegions", () => {
  // Reuses the same plan shape `planRegionsToDrafts` exercises so the
  // forward → backward → forward round-trip is tested implicitly.
  const plan = {
    regions: [
      {
        id: "region-1-Alpha-1x1",
        sheet: "Alpha",
        bounds: { startRow: 1, endRow: 3, startCol: 1, endCol: 2 },
        targetEntityDefinitionId: "ent_contact",
        headerAxes: ["row" as const],
        segmentsByAxis: {
          row: [{ kind: "field" as const, positionCount: 2 }],
        },
        headerStrategyByAxis: {
          row: {
            kind: "row" as const,
            locator: { kind: "row" as const, sheet: "Alpha", row: 1 },
            confidence: 0.95,
          },
        },
        identityStrategy: {
          kind: "column" as const,
          confidence: 0.9,
          sourceLocator: {
            kind: "column" as const,
            sheet: "Alpha",
            col: 1,
          },
        },
        columnBindings: [
          {
            sourceLocator: {
              kind: "byHeaderName" as const,
              axis: "row" as const,
              name: "Name",
            },
            columnDefinitionId: "coldef_name",
            confidence: 0.95,
            rationale: "header match",
          },
          {
            sourceLocator: {
              kind: "byPositionIndex" as const,
              axis: "row" as const,
              index: 2,
            },
            columnDefinitionId: "coldef_email",
            confidence: 0.7,
            rationale: "matched by position",
          },
        ],
        skipRules: [],
        drift: {
          headerShiftRows: 0,
          addedColumns: "halt" as const,
          removedColumns: { max: 0, action: "halt" as const },
        },
        confidence: { region: 0.9, aggregate: 0.85 },
        warnings: [],
      },
    ],
    confidence: {
      overall: 0.85,
      perRegion: { "region-1-Alpha-1x1": 0.85 },
    },
  } as unknown as LayoutPlan;

  it("carries an omitted cell value's `excluded` both ways (#795)", () => {
    const withCellValue = {
      ...plan,
      regions: [
        {
          ...plan.regions[0],
          cellValueField: {
            name: "Revenue",
            nameSource: "user" as const,
            columnDefinitionId: "coldef_revenue",
            excluded: true,
          },
        },
      ],
    } as unknown as LayoutPlan;
    const [draft] = planRegionsToDrafts(withCellValue, makeWorkbook());
    expect(draft.cellValueField?.excluded).toBe(true);
    const [region] = draftsToRegions(
      [
        {
          ...draft,
          cellValueField: { ...draft.cellValueField!, excluded: false },
        },
      ],
      makeWorkbook(),
      withCellValue
    );
    expect(region.cellValueField?.excluded).toBe(false);
  });

  it("round-trips planRegionsToDrafts → draftsToRegions losslessly for an unedited plan", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    const regions = draftsToRegions(drafts, makeWorkbook(), plan);
    expect(regions).toEqual(plan.regions);
  });

  it("re-shifts bounds from 0-based draft to 1-based backend", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    drafts[0].bounds = { startRow: 4, endRow: 9, startCol: 0, endCol: 3 };
    const regions = draftsToRegions(drafts, makeWorkbook(), plan);
    expect(regions[0].bounds).toEqual({
      startRow: 5,
      endRow: 10,
      startCol: 1,
      endCol: 4,
    });
  });

  it("deserialises byHeaderName locators", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    const regions = draftsToRegions(drafts, makeWorkbook(), plan);
    expect(regions[0].columnBindings[0].sourceLocator).toEqual({
      kind: "byHeaderName",
      axis: "row",
      name: "Name",
    });
  });

  it("deserialises byPositionIndex locators (round-trips through Number.parseInt)", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    const regions = draftsToRegions(drafts, makeWorkbook(), plan);
    expect(regions[0].columnBindings[1].sourceLocator).toEqual({
      kind: "byPositionIndex",
      axis: "row",
      index: 2,
    });
  });

  it("carries over interpret-emitted metadata (drift, confidence, warnings, headerStrategyByAxis) from the prior region", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    const regions = draftsToRegions(drafts, makeWorkbook(), plan);
    expect(regions[0].drift).toEqual(plan.regions[0].drift);
    expect(regions[0].confidence).toEqual(plan.regions[0].confidence);
    expect(regions[0].warnings).toEqual(plan.regions[0].warnings);
    expect(regions[0].headerStrategyByAxis).toEqual(
      plan.regions[0].headerStrategyByAxis
    );
  });

  it("preserves the column-identity locator via the draft's rawLocator hint", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    const regions = draftsToRegions(drafts, makeWorkbook(), plan);
    expect(regions[0].identityStrategy).toEqual(
      plan.regions[0].identityStrategy
    );
  });

  it("throws when a draft lacks a targetEntityDefinitionId", () => {
    const drafts = planRegionsToDrafts(plan, makeWorkbook());
    drafts[0].targetEntityDefinitionId = null;
    expect(() => draftsToRegions(drafts, makeWorkbook(), plan)).toThrow(
      /no target entity/
    );
  });
});

// #998: the merge after Interpret kept interpret's cellValueField over the
// user's pivot-less segments; Commit refused it (400) and the next
// interpret failed on it (500).
describe("cell-value fields follow the pivots (#998)", () => {
  type Region = LayoutPlan["regions"][number];
  const PIVOT = {
    kind: "pivot" as const,
    id: "pivot-date",
    axisName: "Date",
    axisNameSource: "ai" as const,
    positionCount: 1,
  };
  const responseRegion: Region = {
    id: "region-1",
    sheet: "Alpha",
    bounds: { startRow: 1, endRow: 3, startCol: 1, endCol: 5 },
    targetEntityDefinitionId: "ent_contact",
    headerAxes: ["row"],
    // Interpret classified the last column as a date pivot.
    segmentsByAxis: {
      row: [{ kind: "field", positionCount: 4 }, PIVOT],
    },
    cellValueField: { name: "value", nameSource: "ai" },
    headerStrategyByAxis: {
      row: {
        kind: "row",
        locator: { kind: "row", sheet: "Alpha", row: 1 },
        confidence: 0.95,
      },
    },
    identityStrategy: { kind: "rowPosition", confidence: 0.9 },
    columnBindings: [],
    skipRules: [],
    drift: {
      headerShiftRows: 0,
      addedColumns: "halt",
      removedColumns: { max: 0, action: "halt" },
    },
    confidence: { region: 0.9, aggregate: 0.85 },
    warnings: [],
  };
  const plan = (region: Region): LayoutPlan => ({
    planVersion: "1.0.0",
    workbookFingerprint: {
      sheetNames: ["Alpha"],
      dimensions: { Alpha: { rows: 3, cols: 5 } },
      anchorCells: [],
    },
    regions: [region],
    confidence: { overall: 0.85, perRegion: { "region-1": 0.85 } },
  });

  it("keeps interpret's segments and cellValueField over the editor's seed segment", () => {
    // The #998 repro: "+ Add row axis" seeds one full-span field segment;
    // interpret detects a date pivot instead and binds the other four.
    const result = preserveUserRegionConfig(plan(responseRegion), [
      baseDraft({
        bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 4 },
        segmentsByAxis: { row: [{ kind: "field", positionCount: 5 }] },
      }),
    ]);
    expect(result.regions[0].segmentsByAxis?.row).toEqual([
      { kind: "field", positionCount: 4 },
      PIVOT,
    ]);
    expect(result.regions[0].cellValueField).toEqual({
      name: "value",
      nameSource: "ai",
    });
  });

  it("keeps user-authored segments with no pivot, and drops interpret's cellValueField", () => {
    const authored = {
      kind: "field" as const,
      positionCount: 5,
      headers: ["id", "name", "team", "salary", "hired"],
    };
    const result = preserveUserRegionConfig(plan(responseRegion), [
      baseDraft({
        bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 4 },
        segmentsByAxis: { row: [authored] },
      }),
    ]);
    expect(result.regions[0].segmentsByAxis?.row).toEqual([authored]);
    expect(result.regions[0].cellValueField).toBeUndefined();
  });

  it("gives a user-named pivot the panel's default cellValueField when interpret proposed none", () => {
    const noPivotResponse: Region = {
      ...responseRegion,
      segmentsByAxis: { row: [{ kind: "field", positionCount: 5 }] },
      cellValueField: undefined,
    };
    const userPivot = { ...PIVOT, axisNameSource: "user" as const };
    const result = preserveUserRegionConfig(plan(noPivotResponse), [
      baseDraft({
        bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 4 },
        segmentsByAxis: {
          row: [{ kind: "field", positionCount: 4 }, userPivot],
        },
      }),
    ]);
    expect(result.regions[0].segmentsByAxis?.row).toContainEqual(userPivot);
    expect(result.regions[0].cellValueField).toEqual({
      name: "value",
      nameSource: "user",
    });
  });

  it("a stale pivot on an axis the region no longer has doesn't bring the seed back", () => {
    // Interpret only saw the row axis's seed segment and re-detected it; a
    // user pivot left on the removed column axis never reached it (#998).
    const result = preserveUserRegionConfig(plan(responseRegion), [
      baseDraft({
        bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 4 },
        headerAxes: ["row"],
        segmentsByAxis: {
          row: [{ kind: "field", positionCount: 5 }],
          column: [{ ...PIVOT, id: "stale", axisNameSource: "user" }],
        },
      }),
    ]);
    expect(result.regions[0].segmentsByAxis?.row).toEqual([
      { kind: "field", positionCount: 4 },
      PIVOT,
    ]);
    expect(result.regions[0].segmentsByAxis?.column).toBeUndefined();
  });

  it("a hint carries the draft's cellValueField with a pivot, and invents none without one", () => {
    const [withPivot] = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        segmentsByAxis: {
          row: [{ kind: "field", positionCount: 1 }, PIVOT],
        },
        cellValueField: { name: "amount", nameSource: "user" },
      }),
    ]);
    expect(withPivot.cellValueField).toEqual({
      name: "amount",
      nameSource: "user",
    });
    const [pivotNoName] = regionDraftsToHints(makeWorkbook(), [
      baseDraft({
        segmentsByAxis: {
          row: [{ kind: "field", positionCount: 1 }, PIVOT],
        },
      }),
    ]);
    // Interpret proposes the name; the hint doesn't invent one.
    expect(pivotNoName).not.toHaveProperty("cellValueField");
  });
});

describe("remapSelectedRegionId", () => {
  // Interpret renames every region (draft id → plan region id). Drafts with
  // a target entity line up with the returned regions by index; one without
  // isn't sent, so it has no counterpart (#999).
  const drafts = [
    { id: "sheet_0-r1", targetEntityDefinitionId: "ent_a" },
    { id: "sheet_0-r2", targetEntityDefinitionId: null },
    { id: "sheet_0-r3", targetEntityDefinitionId: "ent_b" },
  ];
  const next = [{ id: "region-1" }, { id: "region-2" }];

  it("keeps no selection as no selection", () => {
    expect(remapSelectedRegionId(null, drafts, next)).toBeNull();
  });

  it("maps a selected draft to the region interpret returned for it", () => {
    expect(remapSelectedRegionId("sheet_0-r1", drafts, next)).toBe("region-1");
    expect(remapSelectedRegionId("sheet_0-r3", drafts, next)).toBe("region-2");
  });

  it("keeps an id interpret didn't change", () => {
    // Edit layout re-interprets against the saved plan, which keeps a
    // matching region's id: the selected id is already in the result.
    const editDrafts = [
      { id: "region-1", targetEntityDefinitionId: "ent_a" },
      { id: "sheet_0-r9", targetEntityDefinitionId: "ent_b" },
    ];
    expect(
      remapSelectedRegionId("region-1", editDrafts, [
        { id: "region-1" },
        { id: "region-2" },
      ])
    ).toBe("region-1");
  });

  it("clears a selected draft without a target entity, which interpret drops", () => {
    expect(remapSelectedRegionId("sheet_0-r2", drafts, next)).toBeNull();
  });

  it("clears an id that names no draft", () => {
    expect(remapSelectedRegionId("gone", drafts, next)).toBeNull();
  });

  it("clears rather than guesses when the counts don't line up", () => {
    expect(
      remapSelectedRegionId("sheet_0-r3", drafts, [{ id: "region-1" }])
    ).toBeNull();
  });
});

// #1009: Edit layout must open a plan whose region's sheet is gone (deleted
// or renamed at the source), holding that region aside instead of throwing.
describe("splitPlanRegionsBySheet / orphanToDraft", () => {
  const region = (id: string, sheet: string) => ({
    id,
    sheet,
    bounds: { startRow: 2, endRow: 3, startCol: 1, endCol: 2 },
    targetEntityDefinitionId: "ent_contact",
    headerAxes: ["row" as const],
    segmentsByAxis: { row: [{ kind: "field" as const, positionCount: 2 }] },
    identityStrategy: { kind: "rowPosition" as const, confidence: 0.9 },
    columnBindings: [],
    skipRules: [],
    confidence: { region: 0.9, aggregate: 0.85 },
    warnings: [],
  });
  const plan = {
    regions: [region("kept", "Alpha"), region("orphan", "Gone")],
    confidence: { overall: 0.85, perRegion: {} },
  } as unknown as Parameters<typeof planRegionsToDrafts>[0];

  it("places regions on their sheets and holds a missing sheet's aside", () => {
    const { drafts, orphans } = splitPlanRegionsBySheet(plan, makeWorkbook());
    expect(drafts.map((d) => [d.id, d.sheetId])).toEqual([["kept", "sheet_a"]]);
    expect(orphans).toHaveLength(1);
    expect(orphans[0]).toMatchObject({
      sheetName: "Gone",
      boundsA1: "A2:B3",
    });
    expect(orphans[0].region.id).toBe("orphan");
  });

  it("moves an orphan onto a sheet, keeping its settings", () => {
    const { orphans } = splitPlanRegionsBySheet(plan, makeWorkbook());
    const draft = orphanToDraft(orphans[0], makeWorkbook().sheets[1]);
    expect(draft).toMatchObject({
      id: "orphan",
      sheetId: "sheet_b",
      bounds: { startRow: 1, endRow: 2, startCol: 0, endCol: 1 },
      targetEntityDefinitionId: "ent_contact",
      segmentsByAxis: { row: [{ kind: "field", positionCount: 2 }] },
    });
  });

  it("leaves planRegionsToDrafts throwing on a missing sheet", () => {
    expect(() => planRegionsToDrafts(plan, makeWorkbook())).toThrow(
      /unknown sheet name "Gone"/
    );
  });
});
