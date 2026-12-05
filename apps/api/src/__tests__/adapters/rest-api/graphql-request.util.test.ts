import { describe, it, expect } from "@jest/globals";
import type { PaginationConfig } from "@portalai/core/models";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  assertNoGraphqlErrors,
  buildGraphqlBody,
  wireMethod,
} from "../../../adapters/rest-api/graphql-request.util.js";
import type { PageContext } from "../../../adapters/rest-api/pagination/types.js";

const QUERY =
  "query($after: String) { issues(after: $after) { nodes { id } } }";
const NONE: PaginationConfig = { strategy: "none" };
const RELAY: PaginationConfig = {
  strategy: "relay",
  hasNextPagePath: "data.issues.pageInfo.hasNextPage",
  endCursorPath: "data.issues.pageInfo.endCursor",
  cursorVariable: "after",
};
const first: PageContext = {
  pageNumber: 1,
  cursor: "",
  isFirstPage: true,
  isLastPage: false,
};
const later: PageContext = {
  pageNumber: 2,
  cursor: "Y3Vyc29yOjI=",
  isFirstPage: false,
  isLastPage: false,
};

const parse = (body: string) => JSON.parse(body) as Record<string, unknown>;

describe("wireMethod (#1164)", () => {
  it("sends GRAPHQL as POST and leaves GET and POST alone", () => {
    expect(wireMethod("GRAPHQL")).toBe("POST");
    expect(wireMethod("GET")).toBe("GET");
    expect(wireMethod("POST")).toBe("POST");
  });
});

describe("buildGraphqlBody (#1164)", () => {
  it("replaces a {{cursor}} variable with null on the first page", () => {
    const body = buildGraphqlBody(
      { query: QUERY, variables: { after: "{{cursor}}", first: 50 } },
      NONE,
      first
    );
    expect(parse(body)).toEqual({
      query: QUERY,
      variables: { after: null, first: 50 },
    });
  });

  it("replaces a {{cursor}} variable with the cursor string after the first page", () => {
    const body = buildGraphqlBody(
      { query: QUERY, variables: { after: "{{ cursor }}" } },
      NONE,
      later
    );
    expect(parse(body).variables).toEqual({ after: "Y3Vyc29yOjI=" });
  });

  it("replaces {{pageNumber}} with a number", () => {
    const body = buildGraphqlBody(
      { query: QUERY, variables: { page: "{{pageNumber}}" } },
      NONE,
      later
    );
    expect(parse(body).variables).toEqual({ page: 2 });
  });

  it("replaces placeholders nested in objects and arrays, leaving other values typed", () => {
    const body = buildGraphqlBody(
      {
        query: QUERY,
        variables: {
          filter: { after: "{{cursor}}", states: ["OPEN", "{{pageNumber}}"] },
          flag: true,
          label: "plain",
        },
      },
      NONE,
      later
    );
    expect(parse(body).variables).toEqual({
      filter: { after: "Y3Vyc29yOjI=", states: ["OPEN", 2] },
      flag: true,
      label: "plain",
    });
  });

  it("never splices into text: a cursor with quotes stays one JSON string", () => {
    const body = buildGraphqlBody(
      { query: QUERY, variables: { after: "{{cursor}}" } },
      NONE,
      { ...later, cursor: 'a"b\\c' }
    );
    expect(parse(body).variables).toEqual({ after: 'a"b\\c' });
  });

  it("refuses a placeholder embedded in text, or an unknown one", () => {
    for (const value of ["after-{{cursor}}", "{{token}}"]) {
      expect(() =>
        buildGraphqlBody({ query: QUERY, variables: { v: value } }, NONE, first)
      ).toThrow(
        expect.objectContaining({
          code: ApiCode.REST_API_TEMPLATE_UNKNOWN_VARIABLE,
        })
      );
    }
  });

  it("relay sets the cursor variable: null on the first page, the cursor after", () => {
    const req = { query: QUERY, variables: { first: 50 } };
    expect(parse(buildGraphqlBody(req, RELAY, first)).variables).toEqual({
      first: 50,
      after: null,
    });
    expect(parse(buildGraphqlBody(req, RELAY, later)).variables).toEqual({
      first: 50,
      after: "Y3Vyc29yOjI=",
    });
  });

  it("sends only the query when there are no variables", () => {
    expect(parse(buildGraphqlBody({ query: QUERY }, NONE, first))).toEqual({
      query: QUERY,
    });
  });
});

describe("assertNoGraphqlErrors (#1164)", () => {
  it("passes a body with no errors, or an empty errors array", () => {
    expect(() => assertNoGraphqlErrors({ data: { x: 1 } })).not.toThrow();
    expect(() => assertNoGraphqlErrors({ data: {}, errors: [] })).not.toThrow();
    expect(() => assertNoGraphqlErrors([1, 2])).not.toThrow();
  });

  it("fails a 200 with errors, even alongside data, quoting the upstream message", () => {
    expect(() =>
      assertNoGraphqlErrors({
        data: { issues: { nodes: [{ id: 1 }] } },
        errors: [{ message: "Field 'nope' doesn't exist on type 'Issue'" }],
      })
    ).toThrow(
      expect.objectContaining({
        status: 502,
        code: ApiCode.REST_API_GRAPHQL_ERRORS,
        message:
          "The API returned GraphQL errors: Field 'nope' doesn't exist on type 'Issue'",
        details: {
          count: 1,
          messages: ["Field 'nope' doesn't exist on type 'Issue'"],
        },
      })
    );
  });

  it("keeps at most 5 messages, each at most 500 characters, and counts them all", () => {
    const errors = Array.from({ length: 7 }, (_, i) => ({
      message: `${i}`.padEnd(800, "x"),
    }));
    let thrown: { details?: { count: number; messages: string[] } } = {};
    try {
      assertNoGraphqlErrors({ errors });
    } catch (err) {
      thrown = err as typeof thrown;
    }
    expect(thrown.details?.count).toBe(7);
    expect(thrown.details?.messages).toHaveLength(5);
    expect(thrown.details?.messages.every((m) => m.length === 500)).toBe(true);
  });

  it("falls back to a plain message when no error carries one", () => {
    expect(() => assertNoGraphqlErrors({ errors: [{ code: 42 }] })).toThrow(
      expect.objectContaining({
        message: "The API returned GraphQL errors.",
        details: { count: 1, messages: [] },
      })
    );
  });
});
