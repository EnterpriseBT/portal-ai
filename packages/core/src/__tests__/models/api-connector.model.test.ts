import {
  ApiAuthConfigSchema,
  ApiCredentialsSchema,
  PaginationConfigSchema,
  RestApiInstanceConfigSchema,
  ApiEndpointConfigSchema,
  PAGINATION_MAX_PAGES_CEILING,
  PAGINATION_MAX_RECORDS_CEILING,
  PaginationCursorSchema,
  PaginationNoneSchema,
  PaginationRelaySchema,
  SyncTruncationSchema,
} from "../../models/api-connector.model.js";

const NONE_PAGINATION = { strategy: "none" as const };

describe("ApiAuthConfigSchema", () => {
  it("accepts the `none` mode", () => {
    const result = ApiAuthConfigSchema.safeParse({ mode: "none" });
    expect(result.success).toBe(true);
  });

  it("accepts apiKey mode with header placement", () => {
    const result = ApiAuthConfigSchema.safeParse({
      mode: "apiKey",
      keyName: "X-API-Key",
      placement: "header",
    });
    expect(result.success).toBe(true);
  });

  it("accepts apiKey mode with query placement", () => {
    const result = ApiAuthConfigSchema.safeParse({
      mode: "apiKey",
      keyName: "api_key",
      placement: "query",
    });
    expect(result.success).toBe(true);
  });

  it("rejects apiKey with empty keyName", () => {
    const result = ApiAuthConfigSchema.safeParse({
      mode: "apiKey",
      keyName: "",
      placement: "header",
    });
    expect(result.success).toBe(false);
  });

  it("rejects apiKey with invalid placement enum", () => {
    const result = ApiAuthConfigSchema.safeParse({
      mode: "apiKey",
      keyName: "X-API-Key",
      placement: "form",
    });
    expect(result.success).toBe(false);
  });

  it("accepts bearer mode", () => {
    const result = ApiAuthConfigSchema.safeParse({ mode: "bearer" });
    expect(result.success).toBe(true);
  });

  it("accepts basic mode", () => {
    const result = ApiAuthConfigSchema.safeParse({ mode: "basic" });
    expect(result.success).toBe(true);
  });

  it("rejects payloads with no mode", () => {
    const result = ApiAuthConfigSchema.safeParse({});
    expect(result.success).toBe(false);
  });

  it("rejects unknown auth modes", () => {
    const result = ApiAuthConfigSchema.safeParse({ mode: "oauth2" });
    expect(result.success).toBe(false);
  });
});

describe("ApiCredentialsSchema", () => {
  it("accepts none mode", () => {
    const result = ApiCredentialsSchema.safeParse({ mode: "none" });
    expect(result.success).toBe(true);
  });

  it("accepts apiKey mode with a value", () => {
    const result = ApiCredentialsSchema.safeParse({
      mode: "apiKey",
      value: "abc",
    });
    expect(result.success).toBe(true);
  });

  it("rejects apiKey with empty value", () => {
    const result = ApiCredentialsSchema.safeParse({
      mode: "apiKey",
      value: "",
    });
    expect(result.success).toBe(false);
  });

  it("rejects apiKey without a value", () => {
    const result = ApiCredentialsSchema.safeParse({ mode: "apiKey" });
    expect(result.success).toBe(false);
  });

  it("accepts bearer mode with a token", () => {
    const result = ApiCredentialsSchema.safeParse({
      mode: "bearer",
      token: "tok",
    });
    expect(result.success).toBe(true);
  });

  it("rejects bearer with empty token", () => {
    const result = ApiCredentialsSchema.safeParse({
      mode: "bearer",
      token: "",
    });
    expect(result.success).toBe(false);
  });

  it("accepts basic mode with username + password", () => {
    const result = ApiCredentialsSchema.safeParse({
      mode: "basic",
      username: "u",
      password: "p",
    });
    expect(result.success).toBe(true);
  });

  it("rejects basic mode with empty username", () => {
    const result = ApiCredentialsSchema.safeParse({
      mode: "basic",
      username: "",
      password: "p",
    });
    expect(result.success).toBe(false);
  });

  it("rejects basic mode with empty password", () => {
    const result = ApiCredentialsSchema.safeParse({
      mode: "basic",
      username: "u",
      password: "",
    });
    expect(result.success).toBe(false);
  });
});

describe("RestApiInstanceConfigSchema", () => {
  it("accepts a valid base URL with none auth", () => {
    const result = RestApiInstanceConfigSchema.safeParse({
      baseUrl: "https://api.example.com",
      auth: { mode: "none" },
    });
    expect(result.success).toBe(true);
  });

  it("accepts a valid base URL with apiKey auth", () => {
    const result = RestApiInstanceConfigSchema.safeParse({
      baseUrl: "https://api.example.com",
      auth: { mode: "apiKey", keyName: "X-API-Key", placement: "header" },
    });
    expect(result.success).toBe(true);
  });

  it("rejects a non-URL baseUrl", () => {
    const result = RestApiInstanceConfigSchema.safeParse({
      baseUrl: "not-a-url",
      auth: { mode: "none" },
    });
    expect(result.success).toBe(false);
  });

  it("rejects when auth is missing", () => {
    const result = RestApiInstanceConfigSchema.safeParse({
      baseUrl: "https://api.example.com",
    });
    expect(result.success).toBe(false);
  });
});

describe("PaginationConfigSchema", () => {
  it("accepts the none strategy", () => {
    const result = PaginationConfigSchema.safeParse({ strategy: "none" });
    expect(result.success).toBe(true);
  });

  it("accepts pageOffset page-style with just param + applies defaults (pageSize: 1)", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "pageOffset",
      style: "page",
      param: "page",
    });
    expect(result.success).toBe(true);
    if (result.success && result.data.strategy === "pageOffset") {
      expect(result.data.pageSize).toBe(1);
      if (result.data.style === "page") {
        expect(result.data.startPage).toBe(1);
        expect(result.data.stopOnShortPage).toBe(true);
      }
    }
  });

  it("rejects pageOffset missing param", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "pageOffset",
      style: "page",
    });
    expect(result.success).toBe(false);
  });

  // ── offset-style — every field required, no defaults ───────────────

  it("accepts pageOffset offset-style with all required fields", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "pageOffset",
      style: "offset",
      param: "resultOffset",
      pageSize: 1000,
      pageSizeParam: "resultRecordCount",
      startPage: 0,
    });
    expect(result.success).toBe(true);
    if (result.success && result.data.strategy === "pageOffset") {
      expect(result.data.style).toBe("offset");
      expect(result.data.pageSize).toBe(1000);
      if (result.data.style === "offset") {
        expect(result.data.pageSizeParam).toBe("resultRecordCount");
        expect(result.data.startPage).toBe(0);
      }
    }
  });

  it("rejects pageOffset offset-style missing pageSize", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "pageOffset",
      style: "offset",
      param: "resultOffset",
      pageSizeParam: "resultRecordCount",
      startPage: 0,
    });
    expect(result.success).toBe(false);
  });

  it("rejects pageOffset offset-style missing pageSizeParam", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "pageOffset",
      style: "offset",
      param: "resultOffset",
      pageSize: 1000,
      startPage: 0,
    });
    expect(result.success).toBe(false);
  });

  it("rejects pageOffset offset-style missing startPage", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "pageOffset",
      style: "offset",
      param: "resultOffset",
      pageSize: 1000,
      pageSizeParam: "resultRecordCount",
    });
    expect(result.success).toBe(false);
  });

  it("rejects pageOffset offset-style with empty pageSizeParam", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "pageOffset",
      style: "offset",
      param: "resultOffset",
      pageSize: 1000,
      pageSizeParam: "",
      startPage: 0,
    });
    expect(result.success).toBe(false);
  });

  it("accepts cursor with cursorParam + cursorResponsePath", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "cursor",
      cursorParam: "cursor",
      cursorResponsePath: "meta.next",
    });
    expect(result.success).toBe(true);
    if (result.success && result.data.strategy === "cursor") {
      expect(result.data.cursorPlacement).toBe("query");
    }
  });

  it("rejects cursor missing cursorResponsePath", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "cursor",
      cursorParam: "cursor",
    });
    expect(result.success).toBe(false);
  });

  it("accepts linkHeader (no further config)", () => {
    const result = PaginationConfigSchema.safeParse({ strategy: "linkHeader" });
    expect(result.success).toBe(true);
  });

  it("accepts linkBody with a nextUrlPath", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "linkBody",
      nextUrlPath: "links.next",
    });
    expect(result.success).toBe(true);
  });

  it("rejects linkBody missing nextUrlPath", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "linkBody",
    });
    expect(result.success).toBe(false);
  });

  it("rejects linkBody with empty nextUrlPath", () => {
    const result = PaginationConfigSchema.safeParse({
      strategy: "linkBody",
      nextUrlPath: "",
    });
    expect(result.success).toBe(false);
  });

  it("rejects unknown strategy", () => {
    const result = PaginationConfigSchema.safeParse({ strategy: "rfc5988" });
    expect(result.success).toBe(false);
  });
});

describe("ApiEndpointConfigSchema", () => {
  it("accepts a minimal GET endpoint and defaults recordsPath to ''", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/users",
      method: "GET",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.recordsPath).toBe("");
    }
  });

  it("accepts a fully-populated POST endpoint", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/search",
      method: "POST",
      recordsPath: "data.results",
      idField: "id",
      headers: { "X-Tenant": "acme" },
      queryParams: { active: "true" },
      bodyTemplate: '{"q":1}',
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(true);
  });

  it("rejects bodyTemplate on GET endpoints", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/x",
      method: "GET",
      bodyTemplate: '{"q":1}',
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(false);
  });

  it("requires pagination", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/x",
      method: "GET",
    });
    expect(result.success).toBe(false);
  });

  it("accepts a non-none pagination strategy", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/x",
      method: "GET",
      pagination: {
        strategy: "cursor",
        cursorParam: "cursor",
        cursorResponsePath: "meta.next",
      },
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty path", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "",
      method: "GET",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(false);
  });

  it("rejects methods other than GET / POST", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/x",
      method: "PATCH",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(false);
  });

  it("allows idField to be null", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/x",
      method: "GET",
      idField: null,
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(true);
  });

  // ── transform ↔ recordsPath mutual exclusion ───────────────────────

  it("accepts an endpoint with transform set and no recordsPath", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/users",
      method: "GET",
      transform: "data.items",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(true);
  });

  it("accepts transform alongside an empty-string recordsPath", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/users",
      method: "GET",
      transform: "data.items",
      recordsPath: "",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(true);
  });

  it("rejects endpoints with both transform and recordsPath non-empty", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/users",
      method: "GET",
      transform: "data.items",
      recordsPath: "items",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find(
        (i) => i.path.length === 1 && i.path[0] === "transform"
      );
      expect(issue).toBeDefined();
      expect(issue?.message).toMatch(/transform/i);
      expect(issue?.message).toMatch(/recordsPath/i);
    }
  });

  it("treats an empty-string transform as unset (recordsPath alone is fine)", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/users",
      method: "GET",
      transform: "",
      recordsPath: "data.items",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(true);
  });

  it("rejects transform expressions longer than 4096 characters", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/users",
      method: "GET",
      transform: "x".repeat(4097),
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(false);
  });
});

describe("ApiEndpointConfigSchema.totalCount (#458)", () => {
  const NONE = { strategy: "none" } as const;

  it("accepts a valid totalCount block", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/query",
      method: "GET",
      pagination: NONE,
      totalCount: {
        queryParams: { returnCountOnly: "true" },
        responsePath: "count",
      },
    });
    expect(result.success).toBe(true);
  });

  it("parses without totalCount (optional)", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/query",
      method: "GET",
      pagination: NONE,
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.totalCount).toBeUndefined();
  });

  it("rejects totalCount missing responsePath", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/query",
      method: "GET",
      pagination: NONE,
      totalCount: { queryParams: { returnCountOnly: "true" } },
    });
    expect(result.success).toBe(false);
  });

  it("rejects totalCount with an empty responsePath", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/query",
      method: "GET",
      pagination: NONE,
      totalCount: { queryParams: {}, responsePath: "" },
    });
    expect(result.success).toBe(false);
  });

  it("rejects totalCount missing queryParams", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/query",
      method: "GET",
      pagination: NONE,
      totalCount: { responsePath: "count" },
    });
    expect(result.success).toBe(false);
  });
});

describe("pagination limits (#1164)", () => {
  const cursor = {
    strategy: "cursor" as const,
    cursorParam: "after",
    cursorResponsePath: "next",
  };

  it("accepts limits of 1 and at the platform ceilings", () => {
    expect(
      PaginationConfigSchema.safeParse({
        ...cursor,
        maxPages: 1,
        maxRecords: 1,
      }).success
    ).toBe(true);
    expect(
      PaginationConfigSchema.safeParse({
        ...cursor,
        maxPages: PAGINATION_MAX_PAGES_CEILING,
        maxRecords: PAGINATION_MAX_RECORDS_CEILING,
      }).success
    ).toBe(true);
  });

  it("refuses a limit above its ceiling with a message naming the platform limit", () => {
    const pages = PaginationCursorSchema.safeParse({
      ...cursor,
      maxPages: PAGINATION_MAX_PAGES_CEILING + 1,
    });
    expect(pages.success).toBe(false);
    expect(pages.error?.issues[0]?.message).toBe(
      "Max pages can't be more than 1,000, the platform limit."
    );
    const records = PaginationCursorSchema.safeParse({
      ...cursor,
      maxRecords: PAGINATION_MAX_RECORDS_CEILING + 1,
    });
    expect(records.error?.issues[0]?.message).toBe(
      "Max records can't be more than 1,000,000, the platform limit."
    );
  });

  it("refuses 0 and non-integers", () => {
    expect(
      PaginationCursorSchema.safeParse({ ...cursor, maxPages: 0 }).success
    ).toBe(false);
    expect(
      PaginationCursorSchema.safeParse({ ...cursor, maxRecords: 2.5 }).success
    ).toBe(false);
  });

  it("offers limits on every paging strategy", () => {
    const configs = [
      { strategy: "pageOffset", style: "page", param: "page" },
      {
        strategy: "pageOffset",
        style: "offset",
        param: "offset",
        pageSize: 10,
        pageSizeParam: "limit",
        startPage: 0,
      },
      cursor,
      { strategy: "linkHeader" },
      { strategy: "linkBody", nextUrlPath: "links.next" },
    ];
    for (const config of configs) {
      const parsed = PaginationConfigSchema.parse({
        ...config,
        maxPages: 5,
        maxRecords: 50,
      });
      expect(parsed).toMatchObject({ maxPages: 5, maxRecords: 50 });
    }
  });

  it("gives `none` a record limit but no page limit", () => {
    expect(
      PaginationNoneSchema.parse({ strategy: "none", maxRecords: 10 })
    ).toEqual({ strategy: "none", maxRecords: 10 });
    expect(
      PaginationNoneSchema.strict().safeParse({ strategy: "none", maxPages: 2 })
        .success
    ).toBe(false);
  });

  it("parses a stored config with no limits unchanged", () => {
    expect(PaginationConfigSchema.parse(cursor)).toEqual({
      ...cursor,
      cursorPlacement: "query",
    });
  });
});

describe("GraphQL endpoints (#1164)", () => {
  const relay = {
    strategy: "relay" as const,
    hasNextPagePath: "data.issues.pageInfo.hasNextPage",
    endCursorPath: "data.issues.pageInfo.endCursor",
    cursorVariable: "after",
  };
  const graphql = {
    path: "/graphql",
    method: "GRAPHQL" as const,
    graphql: {
      query: "query($after: String) { issues(after: $after) { nodes { id } } }",
    },
    pagination: relay,
  };

  it("accepts a GraphQL endpoint with relay pagination", () => {
    expect(ApiEndpointConfigSchema.safeParse(graphql).success).toBe(true);
  });

  it("needs a query on a GraphQL endpoint", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      ...graphql,
      graphql: undefined,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(["graphql"]);
  });

  it("refuses `graphql` on a GET or POST endpoint", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      ...graphql,
      method: "POST",
      pagination: NONE_PAGINATION,
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((i) => i.path)).toContainEqual(["graphql"]);
  });

  it("refuses a body template on a GraphQL endpoint", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      ...graphql,
      bodyTemplate: "{}",
    });
    expect(result.error?.issues.map((i) => i.path)).toContainEqual([
      "bodyTemplate",
    ]);
  });

  it("refuses relay pagination on a REST endpoint", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      path: "/items",
      method: "GET",
      pagination: relay,
    });
    expect(result.error?.issues.map((i) => i.message)).toContain(
      "Relay pagination is only for GraphQL endpoints."
    );
  });

  it("allows only `none` or `relay` on a GraphQL endpoint", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      ...graphql,
      pagination: {
        strategy: "cursor",
        cursorParam: "after",
        cursorResponsePath: "next",
      },
    });
    expect(result.error?.issues.map((i) => i.message)).toContain(
      "A GraphQL endpoint pages with Relay or not at all."
    );
    expect(
      ApiEndpointConfigSchema.safeParse({
        ...graphql,
        pagination: NONE_PAGINATION,
      }).success
    ).toBe(true);
  });

  it("refuses a record-count probe on a GraphQL endpoint", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      ...graphql,
      totalCount: { queryParams: {}, responsePath: "count" },
    });
    expect(result.error?.issues.map((i) => i.path)).toContainEqual([
      "totalCount",
    ]);
  });

  it("accepts {{cursor}} and {{pageNumber}} as whole variable values, nested too", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      ...graphql,
      pagination: NONE_PAGINATION,
      graphql: {
        query: "query { x }",
        variables: {
          page: "{{ pageNumber }}",
          filter: { after: "{{cursor}}" },
        },
      },
    });
    expect(result.success).toBe(true);
  });

  it("refuses a placeholder embedded in text, or an unknown one", () => {
    for (const value of ["after-{{cursor}}", "{{token}}"]) {
      const result = ApiEndpointConfigSchema.safeParse({
        ...graphql,
        pagination: NONE_PAGINATION,
        graphql: { query: "query { x }", variables: { v: value } },
      });
      expect(result.error?.issues.map((i) => i.message)).toContain(
        "Variables can only use {{cursor}} or {{pageNumber}}, as a whole value."
      );
    }
  });

  it("refuses a variable that collides with the relay cursor variable", () => {
    const result = ApiEndpointConfigSchema.safeParse({
      ...graphql,
      graphql: { query: graphql.graphql.query, variables: { after: "abc" } },
    });
    expect(result.error?.issues.map((i) => i.path)).toContainEqual([
      "graphql",
      "variables",
    ]);
    // Null (or the placeholder) leaves it to pagination.
    expect(
      ApiEndpointConfigSchema.safeParse({
        ...graphql,
        graphql: { query: graphql.graphql.query, variables: { after: null } },
      }).success
    ).toBe(true);
  });

  it("refuses a relay cursor variable that isn't a GraphQL name", () => {
    expect(
      PaginationRelaySchema.safeParse({ ...relay, cursorVariable: "$after" })
        .success
    ).toBe(false);
  });
});

describe("SyncTruncationSchema (#1164)", () => {
  it("parses a page-limit truncation", () => {
    expect(
      SyncTruncationSchema.parse({
        connectorEntityId: "e1",
        entityLabel: "Issues",
        limit: "maxPages",
        value: 50,
        pagesFetched: 50,
        recordsImported: 5000,
      })
    ).toMatchObject({ limit: "maxPages", value: 50 });
  });

  it("parses a platform page-limit truncation (#1309)", () => {
    expect(
      SyncTruncationSchema.parse({
        connectorEntityId: "e1",
        entityLabel: "Feed",
        limit: "platformPages",
        value: 1000,
        pagesFetched: 1000,
        recordsImported: 38337,
      })
    ).toMatchObject({ limit: "platformPages", value: 1000 });
  });
});
