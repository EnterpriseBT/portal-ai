import { describe, it, expect, jest, afterEach } from "@jest/globals";
import type pino from "pino";

import {
  PortalSqlService,
  type SessionPrincipal,
} from "../../services/portal-sql.service.js";
import { requestContext } from "../../utils/request-context.util.js";

// A fresh store per run — the memo must not leak across requests.
const newStore = () => ({ log: {} as pino.Logger });
const u = (userId: string): SessionPrincipal => ({ type: "user", userId });
const g = (groupId: string): SessionPrincipal => ({ type: "group", groupId });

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
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u1"));
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("resolves per-call when there is no request context", async () => {
    const spy = mockResolution();
    await PortalSqlService.resolveViewsForSession("s1", "org1", u("u1"));
    await PortalSqlService.resolveViewsForSession("s1", "org1", u("u1"));
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("keys the memo by (station, user, org) — a different caller re-resolves", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u2"));
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("bypasses the memo for a non-default client (needs that client's visibility)", async () => {
    const spy = mockResolution();
    const txClient = {} as never;
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(
        "s1",
        "org1",
        u("u1"),
        txClient
      );
      await PortalSqlService.resolveViewsForSession(
        "s1",
        "org1",
        u("u1"),
        txClient
      );
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("memoizes under sessionViewsKey (#1036)", () => {
    expect(PortalSqlService.sessionViewsKey("s1", "org1", u("u1"))).toBe(
      "views:s1:org1:user:u1"
    );
  });

  // ── #1248: whose access, and which aliases, are part of the key ──
  it("keys a group and a user with the same id apart (#1248)", () => {
    expect(PortalSqlService.sessionViewsKey("s1", "org1", g("x"))).not.toBe(
      PortalSqlService.sessionViewsKey("s1", "org1", u("x"))
    );
  });

  it("keys each alias set apart, independent of order (#1248)", () => {
    const a = { key: "deals", curatedViewId: "v1" };
    const b = { key: "people", curatedViewId: "v2" };
    const key = (aliases: (typeof a)[]) =>
      PortalSqlService.sessionViewsKey("s1", "org1", u("u1"), { aliases });
    expect(key([a])).not.toBe(key([]));
    expect(key([a])).not.toBe(key([{ key: "deals", curatedViewId: "v3" }]));
    expect(key([a, b])).toBe(key([b, a]));
    expect(key([])).toBe(
      PortalSqlService.sessionViewsKey("s1", "org1", u("u1"))
    );
  });

  it("never serves one alias set's session to another in a request (#1248)", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession(
        "s1",
        "org1",
        u("u1"),
        undefined,
        {
          aliases: [{ key: "deals", curatedViewId: "v1" }],
        }
      );
      await PortalSqlService.resolveViewsForSession(
        "s1",
        "org1",
        u("u1"),
        undefined,
        {
          aliases: [{ key: "deals", curatedViewId: "v2" }],
        }
      );
      await PortalSqlService.resolveViewsForSession("s1", "org1", g("u1"));
    });
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("forgetSessionViews makes the next call in the same request re-resolve (#1036)", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u1"));
      PortalSqlService.forgetSessionViews("s1", "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u1"));
    });
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("forgetSessionViews leaves another caller's memo in place (#1036)", async () => {
    const spy = mockResolution();
    await requestContext.run(newStore(), async () => {
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u2"));
      PortalSqlService.forgetSessionViews("s1", "org1", u("u1"));
      await PortalSqlService.resolveViewsForSession("s1", "org1", u("u2"));
    });
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
