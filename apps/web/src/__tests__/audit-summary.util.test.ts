import { auditActionSummary } from "../utils/audit-summary.util";

describe("auditActionSummary (#907)", () => {
  it("summarizes an org rename", () => {
    expect(
      auditActionSummary({
        action: "org.update",
        metadata: { field: "name", from: "Acme", to: "Acme Corp" },
      })
    ).toBe('Renamed from "Acme" to "Acme Corp"');
  });

  it("returns null for an org.update of another field", () => {
    expect(
      auditActionSummary({
        action: "org.update",
        metadata: { field: "timezone", from: "UTC", to: "Europe/Paris" },
      })
    ).toBeNull();
  });

  it("returns null for another action, or malformed metadata", () => {
    expect(
      auditActionSummary({ action: "org.delete", metadata: { name: "Acme" } })
    ).toBeNull();
    expect(
      auditActionSummary({ action: "org.update", metadata: null })
    ).toBeNull();
    expect(
      auditActionSummary({
        action: "org.update",
        metadata: { field: "name", from: 1, to: "Acme" },
      })
    ).toBeNull();
  });
});

describe("auditActionSummary — default station (#935)", () => {
  const entry = (metadata: Record<string, unknown>) => ({
    action: "org.update" as const,
    metadata: { field: "defaultStationId", ...metadata },
  });

  it("set from none", () => {
    expect(
      auditActionSummary(
        entry({ from: null, to: "st-b", fromName: null, toName: "Sales" })
      )
    ).toBe('Default station set to "Sales"');
  });

  it("changed", () => {
    expect(
      auditActionSummary(
        entry({ from: "st-a", to: "st-b", fromName: "Main", toName: "Sales" })
      )
    ).toBe('Default station changed from "Main" to "Sales"');
  });

  it("cleared", () => {
    expect(
      auditActionSummary(
        entry({ from: "st-a", to: null, fromName: "Main", toName: null })
      )
    ).toBe('Default station cleared (was "Main")');
  });

  it("an entry missing a name reads a neutral 'a station'", () => {
    expect(
      auditActionSummary(entry({ from: "st-a", to: "st-b", toName: "Sales" }))
    ).toBe('Default station changed from a station to "Sales"');
    expect(auditActionSummary(entry({ from: "st-a", to: null }))).toBe(
      "Default station cleared (was a station)"
    );
  });

  it("returns null when the ids are malformed or nothing changed", () => {
    expect(auditActionSummary(entry({ from: 1, to: "st-b" }))).toBeNull();
    expect(auditActionSummary(entry({ from: null, to: null }))).toBeNull();
  });
});

describe("auditActionSummary — AI models (#1179)", () => {
  const entry = (metadata: Record<string, unknown> | null) => ({
    action: "ai_model.update" as const,
    metadata,
  });
  const platform = (modelId: string) => ({ modelId, account: "platform" });

  it("names the feature and both models", () => {
    expect(
      auditActionSummary(
        entry({
          role: "agent",
          from: null,
          to: platform("claude-opus-4-8"),
        })
      )
    ).toBe("Portal agent changed from the default to Claude Opus 4.8");
    expect(
      auditActionSummary(
        entry({
          role: "chart_codegen",
          from: platform("claude-sonnet-4-6"),
          to: null,
        })
      )
    ).toBe("Chart builder changed from Claude Sonnet 4.6 to the default");
  });

  it("shows the id of a model this build doesn't name", () => {
    expect(
      auditActionSummary(
        entry({ role: "agent", from: null, to: platform("acme-llm-2") })
      )
    ).toBe("Portal agent changed from the default to acme-llm-2");
  });

  it("returns null for malformed metadata", () => {
    expect(auditActionSummary(entry(null))).toBeNull();
    expect(
      auditActionSummary(entry({ role: "pilot", from: null, to: null }))
    ).toBeNull();
    expect(
      auditActionSummary(entry({ role: "agent", from: 3, to: null }))
    ).toBeNull();
  });

  describe("period sets (#1350)", () => {
    const def = {
      kind: "pattern",
      unit: "months",
      anchor: { type: "fiscal_year" },
      monthsPerPeriod: 3,
      fiscalYearLabel: "end",
      nameTemplate: "FY{fy} Q{n}",
    };
    const state = (name: string, isFiscalYear = false) => ({
      name,
      definition: def,
      isFiscalYear,
    });

    it("summarizes adding a set, and adding the fiscal year", () => {
      expect(
        auditActionSummary({
          action: "period_set.create",
          metadata: {
            key: "quarters",
            name: "Quarters",
            after: state("Quarters"),
          },
        })
      ).toBe('Added the period set "Quarters"');
      expect(
        auditActionSummary({
          action: "period_set.create",
          metadata: {
            key: "fy",
            name: "Fiscal year",
            after: state("Fiscal year", true),
          },
        })
      ).toBe('Added the period set "Fiscal year" as the fiscal year');
    });

    it("summarizes a change: the fiscal-year mark, a rename, or its periods", () => {
      const update = (before: unknown, after: unknown) =>
        auditActionSummary({
          action: "period_set.update",
          metadata: { key: "fy", name: "FY", before, after },
        });
      expect(update(state("FY"), state("FY", true))).toBe(
        'Made "FY" the fiscal year'
      );
      expect(update(state("FY", true), state("FY"))).toBe(
        '"FY" is no longer the fiscal year'
      );
      expect(update(state("Quarters"), state("Fiscal quarters"))).toBe(
        'Renamed the period set "Quarters" to "Fiscal quarters"'
      );
      expect(
        update(state("Quarters"), {
          ...state("Quarters"),
          definition: { ...def, monthsPerPeriod: 6 },
        })
      ).toBe('Changed the periods of "Quarters"');
      expect(update(null, null)).toBeNull();
    });

    it("summarizes deleting a set", () => {
      expect(
        auditActionSummary({
          action: "period_set.delete",
          metadata: {
            key: "sprints",
            name: "Sprints",
            before: state("Sprints"),
          },
        })
      ).toBe('Deleted the period set "Sprints"');
      expect(
        auditActionSummary({ action: "period_set.delete", metadata: {} })
      ).toBeNull();
    });
  });

  describe("units (#1349)", () => {
    const desk = { key: "desk", label: "Desks", suffix: "desks" };

    it("names an added and a deleted unit", () => {
      expect(
        auditActionSummary({ action: "unit.create", metadata: desk })
      ).toBe('Added the unit "Desks"');
      expect(
        auditActionSummary({ action: "unit.delete", metadata: desk })
      ).toBe('Deleted the unit "Desks"');
    });

    it("reads a rename, then a suffix change", () => {
      expect(
        auditActionSummary({
          action: "unit.update",
          metadata: {
            ...desk,
            label: "Workstations",
            before: { label: "Desks", suffix: "desks" },
          },
        })
      ).toBe('Renamed the unit "Desks" to "Workstations"');
      expect(
        auditActionSummary({
          action: "unit.update",
          metadata: { ...desk, before: { label: "Desks", suffix: "desk" } },
        })
      ).toBe('Changed how "Desks" shows, from "desk" to "desks"');
    });

    it("says nothing for metadata it can't read", () => {
      expect(
        auditActionSummary({ action: "unit.update", metadata: {} })
      ).toBeNull();
    });
  });
});
