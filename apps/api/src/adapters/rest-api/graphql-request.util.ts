/**
 * GraphQL requests for the API connector (#1164).
 *
 * A `GRAPHQL` endpoint is sent as POST `{query, variables}`. Variables are
 * templated structurally, never by splicing text: a string value that is
 * exactly `{{cursor}}` or `{{pageNumber}}` is replaced by the typed value
 * (the cursor as a string, or null on the first page; the page number as a
 * number), so a cursor holding quotes or backslashes stays one JSON string.
 * The query text is never templated, and credentials are never templated in:
 * auth stays in the instance's auth mode (a header or query param).
 *
 * GraphQL reports failures as HTTP 200 with an `errors` array. Any non-empty
 * `errors` fails the request, even alongside partial `data`: a half result
 * is never ingested as a success.
 */
import {
  GRAPHQL_VARIABLE_PLACEHOLDER,
  type ApiEndpointMethod,
  type ApiGraphqlRequest,
  type PaginationConfig,
} from "@portalai/core/models";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { ApiError } from "../../services/http.service.js";
import type { PageContext } from "./pagination/types.js";

/** The HTTP method a configured method is sent as. */
export function wireMethod(method: ApiEndpointMethod): "GET" | "POST" {
  return method === "GRAPHQL" ? "POST" : method;
}

function substitute(value: unknown, ctx: PageContext): unknown {
  if (typeof value === "string") {
    if (!value.includes("{{")) return value;
    const match = GRAPHQL_VARIABLE_PLACEHOLDER.exec(value);
    if (!match) {
      throw new ApiError(
        400,
        ApiCode.REST_API_TEMPLATE_UNKNOWN_VARIABLE,
        "Variables can only use {{cursor}} or {{pageNumber}}, as a whole value.",
        {}
      );
    }
    if (match[1] === "pageNumber") return ctx.pageNumber;
    return ctx.cursor === "" ? null : ctx.cursor;
  }
  if (Array.isArray(value)) return value.map((v) => substitute(v, ctx));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, substitute(v, ctx)])
    );
  }
  return value;
}

/** The JSON request body for one page of a GraphQL endpoint. */
export function buildGraphqlBody(
  request: ApiGraphqlRequest,
  pagination: PaginationConfig,
  ctx: PageContext
): string {
  const variables = (substitute(request.variables ?? {}, ctx) ?? {}) as Record<
    string,
    unknown
  >;
  if (pagination.strategy === "relay") {
    variables[pagination.cursorVariable] = ctx.isFirstPage ? null : ctx.cursor;
  }
  return JSON.stringify(
    Object.keys(variables).length > 0
      ? { query: request.query, variables }
      : { query: request.query }
  );
}

const MAX_MESSAGES = 5;
const MAX_MESSAGE_LENGTH = 500;

/** Fails a GraphQL response whose `errors` array is non-empty. */
export function assertNoGraphqlErrors(body: unknown): void {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return;
  const errors = (body as { errors?: unknown }).errors;
  if (!Array.isArray(errors) || errors.length === 0) return;

  const messages = errors
    .map((e) =>
      e !== null &&
      typeof e === "object" &&
      typeof (e as { message?: unknown }).message === "string"
        ? (e as { message: string }).message
        : null
    )
    .filter((m): m is string => m !== null)
    .slice(0, MAX_MESSAGES)
    .map((m) => m.slice(0, MAX_MESSAGE_LENGTH));

  throw new ApiError(
    502,
    ApiCode.REST_API_GRAPHQL_ERRORS,
    messages.length > 0
      ? `The API returned GraphQL errors: ${messages[0]}`
      : "The API returned GraphQL errors.",
    { count: errors.length, messages }
  );
}
