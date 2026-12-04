/**
 * #1163: the pre-enforcement inventory. Before the security groups drop
 * every port but 80/443, list each stored toolpack and REST URL that uses
 * another one, with production semantics (no loopback exemption).
 */
import { describe, it, expect } from "@jest/globals";

import { pickDisallowed } from "../../scripts/inventory-outbound-ports.js";

describe("inventory-outbound-ports pickDisallowed (#1163)", () => {
  it("keeps only URLs on a port other than 80 or 443", () => {
    const rows = [
      {
        orgId: "o1",
        kind: "toolpack" as const,
        id: "t1",
        url: "https://a.example:8443/schema",
      },
      {
        orgId: "o1",
        kind: "toolpack" as const,
        id: "t2",
        url: "https://a.example/schema",
      },
      {
        orgId: "o2",
        kind: "rest" as const,
        id: "r1",
        url: "http://b.example:8080",
      },
      {
        orgId: "o2",
        kind: "rest" as const,
        id: "r2",
        url: "http://b.example:80",
      },
      {
        orgId: "o2",
        kind: "rest" as const,
        id: "r3",
        url: "https://b.example:443",
      },
      { orgId: "o3", kind: "rest" as const, id: "r4", url: "not a url" },
      {
        orgId: "o3",
        kind: "rest" as const,
        id: "r5",
        url: "http://localhost:4010",
      },
    ];
    expect(pickDisallowed(rows)).toEqual([
      {
        orgId: "o1",
        kind: "toolpack",
        id: "t1",
        url: "https://a.example:8443/schema",
        port: 8443,
      },
      {
        orgId: "o2",
        kind: "rest",
        id: "r1",
        url: "http://b.example:8080",
        port: 8080,
      },
      // Loopback in stored data counts: production refuses it anyway.
      {
        orgId: "o3",
        kind: "rest",
        id: "r5",
        url: "http://localhost:4010",
        port: 4010,
      },
    ]);
  });
});
