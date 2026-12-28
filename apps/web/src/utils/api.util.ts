import {
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationOptions,
  type UseQueryOptions,
  type QueryKey,
} from "@tanstack/react-query";
import { useCallback, useLayoutEffect, useRef } from "react";
import type {
  ApiErrorResponse,
  ApiSuccessResponse,
} from "@portalai/core/contracts";
import { useAuth } from "../providers/Auth.provider";
import { handleAuthError } from "./auth-error.util";
import {
  isPermissionDenied,
  NETWORK_ERROR_CODE,
  serverErrorMessage,
} from "./permission-denied.util";
import { useToast } from "./toast.context";
import {
  apiReadPauseRemainingMs,
  isApiRateLimited,
  pauseApiReads,
  retryAfterMs,
  waitForApiReadPause,
} from "./rate-limit.util";

export interface ServerError {
  message: string;
  code: string;
}

export function toServerError(
  error: ApiError | null | undefined
): ServerError | null {
  return error
    ? { message: error.message, code: error.code || "UNKNOWN_CODE" }
    : null;
}

/**
 * #789: every write is bounded, so a dialog that blocks dismissal while its
 * request is pending always gets an answer. Known-slow writes (an AI
 * interpret, a commit, a remote probe) declare `LONG_WRITE_TIMEOUT_MS` on
 * their SDK endpoint. Reads keep react-query's own lifecycle.
 */
export const WRITE_TIMEOUT_MS = 30_000;
export const LONG_WRITE_TIMEOUT_MS = 300_000;

/** A timed-out write isn't known to have failed: the server may still apply
 *  it, so the copy says to check before retrying. */
export const REQUEST_TIMEOUT_MESSAGE =
  "This is taking longer than expected. It may still finish, so check before trying again.";

/** A read that got no response. A toast shows it after the call's own message
 *  ("Couldn't load this data."); a surface that shows `error.message` as is
 *  (a widget's refresh error) shows it alone, so it stands on its own. */
export const NETWORK_ERROR_READ_MESSAGE =
  "The server couldn't be reached. Check your connection and try again.";

/** A write's request may have been applied before the connection dropped
 *  (#753), so, like a timeout, the copy doesn't claim nothing was saved. */
export const NETWORK_ERROR_WRITE_MESSAGE =
  "The server couldn't be reached. Check your connection, then check whether the change saved before trying again.";

/**
 * A signal that aborts after `ms`, or when `outer` aborts. Built from an
 * AbortController and a timer rather than `AbortSignal.timeout`/`.any`, which
 * jsdom lacks. `timedOut()` says whether the timer fired, so the caller can
 * tell a timeout from its own caller's abort. `clear()` stops the timer once
 * the request settles.
 */
function boundedSignal(ms: number, outer?: AbortSignal | null) {
  const controller = new AbortController();
  let fired = false;
  const timer = setTimeout(() => {
    fired = true;
    controller.abort();
  }, ms);
  const onOuterAbort = () => controller.abort(outer?.reason);
  if (outer?.aborted) onOuterAbort();
  else outer?.addEventListener("abort", onOuterAbort, { once: true });
  return {
    signal: controller.signal,
    timedOut: () => fired,
    /** Settles with `work`, or rejects once the signal aborts. Covers the
     *  steps before `fetch` sees the signal (a hung token refresh); a token
     *  that arrives late meets an aborted signal, so nothing is sent. */
    race: <T>(work: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const signal = controller.signal;
        const onAbort = () => reject(signal.reason);
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        work.then(resolve, reject).finally(() => {
          signal.removeEventListener("abort", onAbort);
        });
      }),
    clear: () => {
      clearTimeout(timer);
      outer?.removeEventListener("abort", onOuterAbort);
    },
  };
}

export function resolveApiUrl(path: string): string {
  // `?.` because `import.meta.env` does not exist outside a Vite build (jest,
  // node scripts) — the value is always set in a real build.
  return `${import.meta.env?.VITE_API_BASE_URL ?? ""}${path}`;
}

export class ApiError extends Error {
  code: string;
  status: number;
  success: false;
  details?: Record<string, unknown>;
  /** A 429's wait, from `Retry-After` or `details.retryAfterSeconds` (#747). */
  retryAfterSeconds?: number;
  /** #1121: the error it stands for, such as a NETWORK_ERROR's original
   *  TypeError, kept for debugging. */
  cause?: unknown;

  constructor(
    message: string,
    code: string,
    status: number = 0,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.success = false;
    this.details = details;
  }
}

/**
 * A 429's wait in seconds (#747): the `Retry-After` header (integer seconds,
 * which is all our limiter sends), else `details.retryAfterSeconds`.
 */
function retryAfterSecondsOf(
  response: Response,
  body: ApiErrorResponse
): number | undefined {
  const header = Number.parseInt(
    response.headers?.get("Retry-After") ?? "",
    10
  );
  if (Number.isFinite(header)) return header;
  const detail = body.details?.retryAfterSeconds;
  return typeof detail === "number" ? detail : undefined;
}

/**
 * Sends one API request and unwraps its JSON, mapping a non-2xx body to an
 * `ApiError` (and a 429 to the tab-wide read pause, #747). `token` is null
 * for an anonymous call (#916): no `Authorization` header is sent.
 */
async function sendApiRequest<T>(
  url: string,
  options: RequestInit,
  token: string | null
): Promise<T> {
  const isRead = (options.method ?? "GET").toUpperCase() === "GET";
  // FormData payloads must reach the server with the browser-generated
  // multipart boundary intact — setting Content-Type here would strip it.
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;

  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  if (!isFormData) {
    headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
  }

  // #1121: a connection that fails before or during the response rejects
  // with a browser-worded TypeError ("Failed to fetch", "Load failed"). It
  // becomes one NETWORK_ERROR, worded for a read or a write, with the
  // original kept as `cause` for debugging. An abort (a timeout or the
  // caller's own) rejects with a DOMException and passes through for its
  // handlers.
  const asNetworkError = (error: unknown): unknown => {
    if (!(error instanceof TypeError)) return error;
    const networkError = new ApiError(
      isRead ? NETWORK_ERROR_READ_MESSAGE : NETWORK_ERROR_WRITE_MESSAGE,
      NETWORK_ERROR_CODE,
      0
    );
    networkError.cause = error;
    return networkError;
  };
  // The body streams after the headers, so the connection can drop while
  // it's read too.
  const readJson = async <B>(): Promise<B> => {
    try {
      return (await response.json()) as B;
    } catch (error) {
      throw asNetworkError(error);
    }
  };

  let response: Response;
  try {
    response = await fetch(resolveApiUrl(url), {
      ...options,
      headers,
    });
  } catch (error) {
    throw asNetworkError(error);
  }

  if (!response.ok) {
    const body = await readJson<ApiErrorResponse>();
    const error = new ApiError(
      body.message,
      body.code,
      response.status,
      body.details
    );
    if (response.status === 429) {
      error.retryAfterSeconds = retryAfterSecondsOf(response, body);
    }
    if (isRead && isApiRateLimited(error)) {
      pauseApiReads(retryAfterMs(error));
    }
    throw error;
  }

  // A 204 has no body to parse (removing a member answers one). The caller
  // gets undefined rather than a JSON parse error for a write that succeeded.
  if (response.status === 204) return undefined as T;

  return readJson<T>();
}

/**
 * Hook that returns an authenticated fetch function.
 * Retrieves the access token from the auth seam (#607) and attaches it as a
 * Bearer token. The audience is resolved inside `getToken`, per provider.
 *
 * Usage:
 *   const { fetchWithAuth } = useAuthFetch();
 *   const data = await fetchWithAuth("/api/profile");
 */
export const useAuthFetch = () => {
  const { getToken } = useAuth();

  const fetchWithAuth = useCallback(
    async <T>(url: string, options: RequestInit = {}): Promise<T> => {
      // #747: every read honours the tab-wide rate-limit pause, whichever
      // hook issued it. Writes never wait: they report the server's wait.
      const isRead = (options.method ?? "GET").toUpperCase() === "GET";
      if (isRead) await waitForApiReadPause(options.signal ?? undefined);

      let token: string;
      try {
        token = await getToken();
      } catch (error) {
        handleAuthError();
        throw error;
      }

      return sendApiRequest<T>(url, options, token);
    },
    [getToken]
  );

  return { fetchWithAuth };
};

/**
 * Hook that wraps `useQuery` with authenticated fetching (`useAuthFetch`).
 * Automatically attaches a Bearer token to every request.
 *
 * @param queryKey - A unique TanStack Query key for caching/invalidation.
 * @param url      - The API endpoint to fetch.
 * @param options  - Optional `RequestInit` overrides (method, headers, body, etc.).
 * @param queryOptions - Optional `useQuery` options (enabled, staleTime, retry, etc.).
 *
 * Usage:
 *   const { data, isLoading, error } = useAuthQuery<Profile>(
 *     ["profile"],
 *     "/api/profile",
 *   );
 */
export const useAuthQuery = <T>(
  queryKey: QueryKey,
  url: string,
  options?: RequestInit,
  queryOptions?: Omit<
    UseQueryOptions<T, ApiError, T, QueryKey>,
    "queryKey" | "queryFn"
  >
) => {
  const { fetchWithAuth } = useAuthFetch();

  return useQuery<T, ApiError, T, QueryKey>({
    queryKey,
    queryFn: async (context) => {
      // #747: hand react-query's signal over only while reads are paused, so
      // a query whose page goes away stops waiting and never sends. Reading
      // `context.signal` opts that query into abort-on-unmount, which every
      // other query must not change into. #1076: a query that declares
      // `meta: { abortable: true }` (the palette's search) always gets it,
      // so a superseded search is aborted when its key changes.
      const abortable = queryOptions?.meta?.abortable === true;
      const signal =
        abortable || apiReadPauseRemainingMs() > 0 ? context.signal : undefined;
      const response = await fetchWithAuth<ApiSuccessResponse<T>>(
        url,
        signal ? { ...options, signal } : options
      );
      return response.payload;
    },
    ...queryOptions,
  });
};

interface AuthMutationConfig<TData, TVariables> {
  url: string | ((variables: TVariables) => string);
  /**
   * Extracts the request body from the mutation variables. When omitted,
   * the full `variables` object is sent as the body (preserving the
   * original behavior). Return `undefined` to send no body — useful when
   * the variables are only used to build the URL.
   */
  body?: (variables: TVariables) => unknown;
  method?: string;
  options?: Omit<RequestInit, "method" | "body">;
  mutationOptions?: Omit<
    UseMutationOptions<TData, ApiError, TVariables>,
    "mutationFn"
  >;
  /**
   * #688: when the caller's access to the object changed, invalidate these
   * keys so affordances re-render from fresh capabilities. That's a
   * permission denial (`isPermissionDenied`, 403), or a 404 (#713): an
   * object the caller can no longer read answers 404 on every verb, as does
   * one deleted under them. Feedback stays with the caller (FormAlert in a
   * dialog, a toast elsewhere): the caller's `onError` still runs, after the
   * invalidation.
   */
  onPermissionDenied?: { invalidate: (variables: TVariables) => QueryKey[] };
  /**
   * #751: drop a call whose request (method, resolved URL, serialized body)
   * is already in flight from this hook, so a double-click, a double Enter or
   * click then Enter sends once. Defaults to true for writes and false for
   * `GET` (#753: a fresh read must never join a stale one). Set false on a
   * write-shaped read (a POST refresh) for the same reason.
   */
  dedupeInFlight?: boolean;
  /**
   * #789: how long a write may take before it rejects with
   * `REQUEST_TIMEOUT`. Defaults to `WRITE_TIMEOUT_MS` for every non-`GET`;
   * a known-slow endpoint passes `LONG_WRITE_TIMEOUT_MS`. Ignored for `GET`.
   */
  timeoutMs?: number;
}

/**
 * #970: what a call reports to the app, run from its request's promise in
 * the hook, so it still happens when the caller unmounts before the request
 * settles (browser Back during a pending invite). React Query runs a call's
 * own `onSuccess` / `onError` only while the caller is mounted, which is
 * right for page-local work (closing a dialog, navigating, local state) and
 * wrong for a toast or a cache refresh.
 */
/** What a successful call can raise; a warning persists until dismissed. */
export type SuccessSeverity = "success" | "info" | "warning";

export interface AppCallOptions<TData, TVariables> {
  toast?: {
    /** Raised on success. */
    success?: string | ((data: TData, variables: TVariables) => string);
    /**
     * The success toast's severity, or a function of the response that picks
     * it (#1184: an invite whose email failed still succeeded, but warns).
     * Defaults to `success`.
     */
    successSeverity?:
      | SuccessSeverity
      | ((data: TData, variables: TVariables) => SuccessSeverity);
    /**
     * Raised on failure: a fallback for `serverErrorMessage`, or a function
     * that builds the message. Omit it when a dialog shows the error in its
     * `FormAlert`.
     */
    error?: string | ((error: ApiError, variables: TVariables) => string);
  };
  /**
   * Query keys invalidated on success, each as a prefix (React Query's
   * partial match). The empty key `[]` is a prefix of every key, so
   * `invalidate: [[]]` refreshes every query (the org switch, #985).
   */
  invalidate?:
    | QueryKey[]
    | ((data: TData, variables: TVariables) => QueryKey[]);
}

interface BuiltRequest {
  method: string;
  url: string;
  bodyPayload: unknown;
  isBinary: boolean;
}

/** The request a mutation sends for `variables`. One function builds both
 *  the request and its in-flight key, so the two can't disagree. */
function buildRequest<TVariables>(
  config: {
    url: string | ((variables: TVariables) => string);
    body?: (variables: TVariables) => unknown;
    method: string;
  },
  variables: TVariables
): BuiltRequest {
  const url =
    typeof config.url === "function" ? config.url(variables) : config.url;
  const bodyPayload = config.body ? config.body(variables) : variables;
  const isBinary =
    (typeof FormData !== "undefined" && bodyPayload instanceof FormData) ||
    (typeof Blob !== "undefined" && bodyPayload instanceof Blob);
  return { method: config.method, url, bodyPayload, isBinary };
}

/**
 * #751: what makes two calls the same request: method, resolved URL and
 * serialized body. `null` for a binary body, which can't be compared and is
 * never deduped (no `useAuthMutation` caller sends one today).
 */
export function requestKey(req: BuiltRequest): string | null {
  if (req.isBinary) return null;
  const body =
    req.bodyPayload === undefined || req.bodyPayload === null
      ? ""
      : JSON.stringify(req.bodyPayload);
  return `${req.method} ${req.url} ${body}`;
}

/**
 * #753: the key, or null when building the request throws (a `url()` that
 * reads a missing field, a body `JSON.stringify` can't serialize). Null means
 * "send undeduplicated", so the same throw happens inside `mutationFn` and
 * reaches `onError` / `mutation.error` instead of escaping `mutate`.
 */
function safeRequestKey<TVariables>(
  config: Parameters<typeof buildRequest<TVariables>>[0],
  variables: TVariables
): string | null {
  try {
    return requestKey(buildRequest(config, variables));
  } catch {
    return null;
  }
}

/**
 * Hook that wraps `useMutation` with authenticated fetching (`useAuthFetch`).
 * Automatically attaches a Bearer token to every request.
 *
 * @param config.url             - The API endpoint to send the mutation to.
 * @param config.method          - HTTP method (defaults to "POST").
 * @param config.options         - Optional `RequestInit` overrides (headers, etc.).
 * @param config.mutationOptions - Optional `useMutation` options (onSuccess, onError, retry, etc.).
 *
 * Usage:
 *   const { mutate, isPending, error } = useAuthMutation<Profile, CreateProfilePayload>({
 *     url: "/api/profile",
 *   });
 *   mutate({ name: "Alice" });
 *
 *   // With DELETE (no body):
 *   const { mutate: remove } = useAuthMutation<void, void>({
 *     url: "/api/profile/123",
 *     method: "DELETE",
 *   });
 *   remove();
 */
export const useAuthMutation = <TData, TVariables>(
  config: AuthMutationConfig<TData, TVariables>
) => {
  const { fetchWithAuth } = useAuthFetch();
  return useApiMutation(config, fetchWithAuth);
};

/** Fetches an API path without credentials (#916). */
const fetchPublic = <T>(url: string, options: RequestInit = {}): Promise<T> =>
  sendApiRequest<T>(url, options, null);

/**
 * #916: `useAuthMutation` for the API's anonymous `/api/public` routes, the
 * only way to call one. It attaches no token, so a signed-out caller (the
 * sign-in page) can use it, and it never calls `handleAuthError`. Unwrapping,
 * `ApiError` mapping, the write timeout and in-flight dedupe are the same.
 * There's no `onPermissionDenied`: an anonymous route has no object access.
 */
export const usePublicMutation = <TData, TVariables>(
  config: Omit<AuthMutationConfig<TData, TVariables>, "onPermissionDenied">
) => useApiMutation(config, fetchPublic);

type ApiFetcher = <T>(url: string, options?: RequestInit) => Promise<T>;

/** The body of `useAuthMutation` / `usePublicMutation`, over a fetcher. */
const useApiMutation = <TData, TVariables>(
  {
    url,
    body,
    method = "POST",
    options,
    mutationOptions,
    onPermissionDenied,
    dedupeInFlight,
    timeoutMs,
  }: AuthMutationConfig<TData, TVariables>,
  fetchWithAuth: ApiFetcher
) => {
  const isRead = method.toUpperCase() === "GET";
  const dedupe = dedupeInFlight ?? !isRead;
  const queryClient = useQueryClient();

  const mutation = useMutation<TData, ApiError, TVariables>({
    mutationFn: async (variables) => {
      const request = buildRequest({ url, body, method }, variables);
      // #789: a fresh timer per attempt, combined with any caller signal.
      const bound = isRead
        ? null
        : boundedSignal(timeoutMs ?? WRITE_TIMEOUT_MS, options?.signal);
      // Undefined for a 204, which carries no envelope.
      let response: ApiSuccessResponse<TData> | undefined;
      try {
        const sent = fetchWithAuth<ApiSuccessResponse<TData>>(request.url, {
          ...options,
          ...(bound ? { signal: bound.signal } : {}),
          method,
          ...(request.bodyPayload !== undefined && request.bodyPayload !== null
            ? {
                body: request.isBinary
                  ? (request.bodyPayload as BodyInit)
                  : JSON.stringify(request.bodyPayload),
              }
            : {}),
        });
        response = await (bound ? bound.race(sent) : sent);
      } catch (error) {
        if (bound?.timedOut()) {
          throw new ApiError(REQUEST_TIMEOUT_MESSAGE, "REQUEST_TIMEOUT", 0);
        }
        throw error;
      } finally {
        bound?.clear();
      }
      return response?.payload as TData;
    },
    // #753: a write isn't resent on its own. A network error or 5xx can
    // arrive after the server applied the write, so a retry would duplicate
    // it; the user retries explicitly. Reads keep the client's default.
    ...(isRead ? {} : { retry: false }),
    ...mutationOptions,
    ...(onPermissionDenied
      ? {
          onError: (error, variables, ...rest) => {
            if (isPermissionDenied(error.code) || error.status === 404) {
              for (const queryKey of onPermissionDenied.invalidate(variables)) {
                void queryClient.invalidateQueries({ queryKey });
              }
            }
            return mutationOptions?.onError?.(error, variables, ...rest);
          },
        }
      : {}),
  });

  // #751: requests in flight from this hook, by `requestKey`. Held in refs
  // and checked synchronously, so a second activation inside the render lag
  // (before `isPending` disables the button) can't send again.
  const inFlight = useRef(new Map<string, Promise<TData>>());
  const toastApi = useToast();
  const latest = useRef({
    mutation,
    url,
    body,
    method,
    dedupe,
    queryClient,
    toastApi,
  });
  // A layout effect, not a render-time write (refs aren't read or written
  // during render): it runs after each commit, before any later input.
  useLayoutEffect(() => {
    latest.current = {
      mutation,
      url,
      body,
      method,
      dedupe,
      queryClient,
      toastApi,
    };
  });

  type RqCallOptions = Parameters<typeof mutation.mutateAsync>[1];
  type CallOptions = RqCallOptions & AppCallOptions<TData, TVariables>;

  /** #970: the call's toast and invalidations, whether or not it's mounted. */
  const reportToApp = useCallback(
    (
      request: Promise<TData>,
      variables: TVariables,
      app: AppCallOptions<TData, TVariables>
    ) => {
      const { toast: notify, invalidate } = app;
      if (!notify && !invalidate) return;
      const { toastApi, queryClient: client } = latest.current;
      void request.then(
        (data) => {
          const keys =
            typeof invalidate === "function"
              ? invalidate(data, variables)
              : (invalidate ?? []);
          for (const queryKey of keys) {
            void client.invalidateQueries({ queryKey });
          }
          const success = notify?.success;
          if (success !== undefined) {
            const message =
              typeof success === "function"
                ? success(data, variables)
                : success;
            const pick = notify?.successSeverity;
            const severity =
              typeof pick === "function" ? pick(data, variables) : pick;
            if (severity === "info") toastApi.info(message);
            else if (severity === "warning") toastApi.warning(message);
            else toastApi.success(message);
          }
        },
        (error: ApiError) => {
          const failure = notify?.error;
          if (failure === undefined) return;
          toastApi.error(
            typeof failure === "function"
              ? failure(error, variables)
              : serverErrorMessage(error, failure)
          );
        }
      );
    },
    []
  );

  const mutateAsync = useCallback(
    (variables: TVariables, callOptions?: CallOptions): Promise<TData> => {
      const {
        toast: notify,
        invalidate,
        ...rqOptions
      } = callOptions ?? ({} as CallOptions);
      const current = latest.current;
      const key = current.dedupe ? safeRequestKey(current, variables) : null;
      if (key !== null) {
        // #751: a duplicate joins the running request and reports nothing.
        const running = inFlight.current.get(key);
        if (running) return running;
      }
      const request = current.mutation.mutateAsync(
        variables,
        rqOptions as RqCallOptions
      );
      if (key !== null) {
        inFlight.current.set(key, request);
        void request
          .finally(() => {
            if (inFlight.current.get(key) === request) {
              inFlight.current.delete(key);
            }
          })
          .catch(() => {});
      }
      reportToApp(request, variables, { toast: notify, invalidate });
      return request;
    },
    [reportToApp]
  );

  // Like react-query's `mutate`: never throws; errors reach `onError` and
  // `mutation.error`.
  const mutate = useCallback(
    (variables: TVariables, callOptions?: CallOptions): void => {
      void mutateAsync(variables, callOptions).catch(() => {});
    },
    [mutateAsync]
  );

  return { ...mutation, mutate, mutateAsync };
};
