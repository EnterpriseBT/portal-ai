import { describe, it, expect, jest, afterEach } from "@jest/globals";
import type pino from "pino";

import {
  PortalSqlService,
  scopeOfCall,
  sessionExecutionKey,
  stationScope,
  type SessionPrincipal,
  type SessionScope,
} from "../../services/portal-sql.service.js";
import { requestContext } from "../../utils/request-context.util.js";

// A fresh store per run — the memo must not leak across requests.
const newStore = () => ({ log: {} as pino.Logger });
const u = (userId: string): SessionPrincipal => ({ type: "user", userId });
const g = (groupId: string): SessionPrincipal => ({ type: "group", groupId });
const st = stationScope;

// An empty granted-view set — buildViewsForSession then produces only the
// string-built _meta_* views (no per-view DB work), so the only observable DB
// call is resolveGrantedViewColumns, which we spy on.
function mockResolution() {
  return jest
    .spyOn(PortalSqlService, "resolveGrantedViewColumns")
    .mockResolvedValue({
      set: { canPerformAny: () => false, can: () => false } as never,
      views: [],
    } as never);
}

describe("resolveViewsForSession request memo (#647)", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("resolves grants once for two calls within one request", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u1"));
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("resolves per-call when there is no request context", async () => {
    const spy = mockResolution();
    await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u1"));
    await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u1"));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("keys the memo by (station, user, org) — a different caller re-resolves", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u2"));
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("bypasses the memo for a non-default client (needs that client's visibility)", async () => {
    const spy = mockResolution();
    const txClient = {} as never;
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(
        st("s1"),
        "org1",
        u("u1"),
        txClient
      );
      await PortalSqlService.resolveViewsForSession(
        st("s1"),
        "org1",
        u("u1"),
        txClient
      );
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("memoizes under sessionViewsKey (#1036)", () => {
    expect(PortalSqlService.sessionViewsKey(st("s1"), "org1", u("u1"))).toBe(
      "views:s1:org1:user:u1"
    );
  });

  // ── #1248: whose access, and which aliases, are part of the key ──
  it("keys a group and a user with the same id apart (#1248)", () => {
    expect(PortalSqlService.sessionViewsKey(st("s1"), "org1", g("x"))).not.toBe(
      PortalSqlService.sessionViewsKey(st("s1"), "org1", u("x"))
    );
  });

  it("keys each alias set apart, independent of order (#1248)", () => {
    const a = { key: "deals", curatedViewId: "v1" };
    const b = { key: "people", curatedViewId: "v2" };
    const key = (aliases: (typeof a)[]) =>
      PortalSqlService.sessionViewsKey(st("s1"), "org1", u("u1"), { aliases });
    expect(key([a])).not.toBe(key([]));
    expect(key([a])).not.toBe(key([{ key: "deals", curatedViewId: "v3" }]));
    expect(key([a, b])).toBe(key([b, a]));
    expect(key([])).toBe(
      PortalSqlService.sessionViewsKey(st("s1"), "org1", u("u1"))
    );
  });

  it("never serves one alias set's session to another in a request (#1248)", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(
        st("s1"),
        "org1",
        u("u1"),
        undefined,
        {
          aliases: [{ key: "deals", curatedViewId: "v1" }],
        }
      );
      await PortalSqlService.resolveViewsForSession(
        st("s1"),
        "org1",
        u("u1"),
        undefined,
        {
          aliases: [{ key: "deals", curatedViewId: "v2" }],
        }
      );
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", g("u1"));
    });
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("forgetSessionViews makes the next call in the same request re-resolve (#1036)", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u1"));
      PortalSqlService.forgetSessionViews("s1", "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u1"));
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("forgetSessionViews leaves another caller's memo in place (#1036)", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u2"));
      PortalSqlService.forgetSessionViews("s1", "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession(st("s1"), "org1", u("u2"));
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

// ── #1389: a session is built over a station or one source ──
describe("session scope (#1389)", () => {
  const view: SessionScope = {
    kind: "source",
    source: { kind: "curated_view", curatedViewId: "v1" },
  };
  const entity: SessionScope = {
    kind: "source",
    source: { kind: "connector_entity", connectorEntityId: "v1" },
  };

  it("keys an execution by its reader's base, and only by that", () => {
    const source = { kind: "curated_view" as const, curatedViewId: "v1" };
    const viaView = sessionExecutionKey(u("u1"), {
      source: { source, base: { kind: "curated_view", curatedViewId: "b1" } },
    });
    const viaEntity = sessionExecutionKey(u("u1"), {
      source: {
        source,
        base: { kind: "connector_entity", connectorEntityId: "e1" },
      },
    });
    expect(viaView).toBe("user:u1:b:view:b1");
    expect(viaEntity).toBe("user:u1:b:entity:e1");
    // A creator's execution names no base: the same key as before.
    expect(sessionExecutionKey(u("u1"), { source: { source } })).toBe(
      sessionExecutionKey(u("u1"))
    );
  });

  it("keys a station exactly as before", () => {
    expect(PortalSqlService.sessionViewsKey(st("s1"), "org1", u("u1"))).toBe(
      "views:s1:org1:user:u1"
    );
  });

  it("keys a view, an entity and each base apart", () => {
    const key = (scope: SessionScope) =>
      PortalSqlService.sessionViewsKey(scope, "org1", u("u1"));
    expect(key(view)).not.toBe(key(entity));
    expect(key(view)).not.toBe(key(st("v1")));
    expect(
      key({
        ...view,
        base: { kind: "connector_entity", connectorEntityId: "e1" },
      })
    ).not.toBe(key(view));
    expect(
      key({ ...view, base: { kind: "curated_view", curatedViewId: "b1" } })
    ).not.toBe(
      key({ ...view, base: { kind: "curated_view", curatedViewId: "b2" } })
    );
  });

  it("takes a call's scope from its station or its session's source", () => {
    expect(scopeOfCall("s1")).toEqual(st("s1"));
    expect(
      scopeOfCall(null, {
        source: { source: { kind: "curated_view", curatedViewId: "v1" } },
      })
    ).toEqual({ ...view, base: null });
  });

  it("refuses a call with both a station and a source, or neither", () => {
    const source = {
      source: { kind: "curated_view" as const, curatedViewId: "v1" },
    };
    expect(() => scopeOfCall("s1", { source })).toThrow(/exactly one/);
    expect(() => scopeOfCall(null)).toThrow(/exactly one/);
    expect(() => scopeOfCall(undefined, {})).toThrow(/exactly one/);
  });
});
