/**
 * #644: the SQL row-filter suggester. Pins what the model is told (the
 * rules, the column keys and types, JSON key names, a revision's reason) and
 * that nothing but those reaches it, plus the model wiring and failure shape.
 */
import { afterEach, describe, it, expect, jest } from "@jest/globals";

import {
  buildFilterSqlSuggestPrompt,
  createDefaultFilterSqlSuggester,
  FilterSqlSuggestError,
  type FilterSqlSuggesterInput,
} from "../../services/curated-view-filter-suggest.ai.js";
import {
  AI_CALL_ERROR_MESSAGES,
  AiCallError,
  AiService,
} from "../../services/ai.service.js";
import {
  mockModelFromGenerateObject,
  type LegacyObjectResult,
} from "../helpers/ai-mock-model.util.js";

const input: FilterSqlSuggesterInput = {
  prompt: "active parcels within a mile of the office",
  columns: [
    { key: "name", type: "string" },
    { key: "location", type: "geometry" },
    { key: "payload", type: "json", jsonKeys: ["status", "owner"] },
  ],
};

const silentLogger = {
  info: jest.fn(),
  warn: jest.fn(),
} as never;

describe("buildFilterSqlSuggestPrompt (#644)", () => {
  it("lists each column's key and type, and a JSON column's key names", () => {
    const prompt = buildFilterSqlSuggestPrompt(input);
    expect(prompt).toContain("- name: string");
    expect(prompt).toContain("- location: geometry");
    expect(prompt).toContain("- payload: json (top-level keys: status, owner)");
    expect(prompt).toContain("active parcels within a mile of the office");
  });

  it("states the rules the validator enforces, and the indexable spatial form", () => {
    const prompt = buildFilterSqlSuggestPrompt(input);
    expect(prompt).toMatch(/No subqueries, no other tables/);
    expect(prompt).toMatch(/ST_DWithin\(column, ST_SetSRID/);
  });

  it("carries the current filter and a refused attempt's reason", () => {
    const prompt = buildFilterSqlSuggestPrompt({
      ...input,
      currentSql: "name = 'x'",
      previousAttempt: {
        filterSql: "salary > 1",
        error: "unknown column: salary",
      },
    });
    expect(prompt).toContain("name = 'x'");
    expect(prompt).toContain("salary > 1");
    expect(prompt).toContain("Reason: unknown column: salary");
  });
});

describe("createDefaultFilterSqlSuggester (#644)", () => {
  afterEach(() => {
    AiService.clearModelsForTesting();
    jest.restoreAllMocks();
  });

  /** Serves the view_filter_suggester role from a fake `generateObject`
   *  (#1172: the AI service's one test hook). */
  const suggesterWith = (
    generateObject: (args: { prompt: string }) => Promise<LegacyObjectResult>
  ) => {
    AiService.setModelForTesting(
      "view_filter_suggester",
      mockModelFromGenerateObject(generateObject)
    );
    return createDefaultFilterSqlSuggester({ logger: silentLogger });
  };

  it("calls the configured model and returns the trimmed filter", async () => {
    const spy = jest.spyOn(AiService, "generateObject");
    const generateObject = jest.fn(async (_args: { prompt: string }) => ({
      object: { filterSql: "  payload->>'status' = 'active'\n" },
    }));
    const suggester = suggesterWith(generateObject);

    await expect(
      suggester.suggest({ ...input, organizationId: "org-5" })
    ).resolves.toEqual({
      filterSql: "payload->>'status' = 'active'",
      // #1179 case 36: the model that wrote it rides along.
      model: {
        modelId: "claude-haiku-4-5-20251001",
        displayName: "Claude Haiku 4.5",
        account: "platform",
      },
    });
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({
        role: "view_filter_suggester",
        organizationId: "org-5",
      })
    );
    const args = generateObject.mock.calls[0]![0];
    expect(args.prompt).toBe(buildFilterSqlSuggestPrompt(input));
  });

  it("refuses a response without a filter", async () => {
    const suggester = suggesterWith(async () => ({ object: { sql: "x" } }));
    await expect(suggester.suggest(input)).rejects.toMatchObject({
      name: "FilterSqlSuggestError",
      reason: "malformed-response",
    });
  });

  it("wraps a failed model call", async () => {
    const suggester = suggesterWith(async () => {
      throw new Error("upstream 529 sk-ant-api03-SECRET");
    });
    const err = await suggester.suggest(input).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(FilterSqlSuggestError);
    expect((err as FilterSqlSuggestError).reason).toBe("network-error");
    expect((err as FilterSqlSuggestError).message).toBe(
      AI_CALL_ERROR_MESSAGES.provider_error
    );
  });

  // #1280: model selection runs before the AI service's own catch, so a
  // failure there arrives unwrapped. The cause is still the classified
  // AiCallError, which the route shows the user.
  it("carries an AiCallError as the cause, even for a failure before the model call", async () => {
    const spy = jest.spyOn(AiService, "generateObject").mockRejectedValue(
      Object.assign(new Error("selection read timed out"), {
        name: "TimeoutError",
      })
    );
    try {
      const err = await createDefaultFilterSqlSuggester()
        .suggest(input)
        .catch((e: unknown) => e);
      expect(err).toBeInstanceOf(FilterSqlSuggestError);
      const cause = (err as FilterSqlSuggestError).cause;
      expect(cause).toBeInstanceOf(AiCallError);
      expect((cause as AiCallError).kind).toBe("timeout");
      expect((cause as AiCallError).message).toBe(
        AI_CALL_ERROR_MESSAGES.timeout
      );
    } finally {
      spy.mockRestore();
    }
  });
});
