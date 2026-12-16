/**
 * OUTBOUND_ALLOWED_PRIVATE_HOSTS (#1275): the operator's list of private
 * hosts and ranges, with ports, that org-supplied URLs may reach.
 */

import { describe, it, expect } from "@jest/globals";

import {
  ALWAYS_REFUSED,
  MAX_PRIVATE_HOST_ENTRIES,
  OutboundAllowlistConfigError,
  candidateEntries,
  isAlwaysRefused,
  parseAllowedPrivateHosts,
  type PrivateHostEntry,
} from "../../config/outbound-allowlist.config.js";

const summary = (entries: readonly PrivateHostEntry[]) =>
  entries.map((e) =>
    e.kind === "host"
      ? { kind: e.kind, host: e.host, ports: e.ports }
      : {
          kind: e.kind,
          range: `${e.range[0].toString()}/${e.range[1]}`,
          ports: e.ports,
        }
  );

describe("parseAllowedPrivateHosts", () => {
  it("is empty when unset or blank", () => {
    expect(parseAllowedPrivateHosts(undefined)).toEqual([]);
    expect(parseAllowedPrivateHosts("")).toEqual([]);
    expect(parseAllowedPrivateHosts("   ")).toEqual([]);
  });

  it("parses hostname entries with default, numbered and any ports", () => {
    expect(
      summary(
        parseAllowedPrivateHosts(
          "erp.corp.internal, erp.corp.internal:8443,wiki.corp.internal:*"
        )
      )
    ).toEqual([
      { kind: "host", host: "erp.corp.internal", ports: "default" },
      { kind: "host", host: "erp.corp.internal", ports: 8443 },
      { kind: "host", host: "wiki.corp.internal", ports: "any" },
    ]);
  });

  it("lower-cases a hostname and drops a trailing dot", () => {
    expect(summary(parseAllowedPrivateHosts("ERP.Corp.Internal."))).toEqual([
      { kind: "host", host: "erp.corp.internal", ports: "default" },
    ]);
  });

  it("parses IPv4 ranges, a bare address as /32", () => {
    expect(
      summary(
        parseAllowedPrivateHosts("10.20.0.0/16,10.20.0.0/16:8443,10.0.0.5:*")
      )
    ).toEqual([
      { kind: "range", range: "10.20.0.0/16", ports: "default" },
      { kind: "range", range: "10.20.0.0/16", ports: 8443 },
      { kind: "range", range: "10.0.0.5/32", ports: "any" },
    ]);
  });

  it("parses bracketed IPv6 ranges, a bare address as /128", () => {
    expect(
      summary(
        parseAllowedPrivateHosts(
          "[fd12:3456::/48],[fd12:3456::/48]:9000,[fd12::1]:*"
        )
      )
    ).toEqual([
      { kind: "range", range: "fd12:3456::/48", ports: "default" },
      { kind: "range", range: "fd12:3456::/48", ports: 9000 },
      { kind: "range", range: "fd12::1/128", ports: "any" },
    ]);
  });

  it("accepts every private block whole", () => {
    expect(
      parseAllowedPrivateHosts(
        "10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,100.64.0.0/10"
      )
    ).toHaveLength(4);
  });

  it("keeps each entry's raw text", () => {
    expect(
      parseAllowedPrivateHosts(" 10.20.0.0/16:8443 ").map((e) => e.raw)
    ).toEqual(["10.20.0.0/16:8443"]);
  });

  it.each([
    ["an empty segment", "10.0.0.0/8,,erp.internal", /empty entry/],
    ["port 0", "erp.internal:0", /erp\.internal:0/],
    ["port 65536", "erp.internal:65536", /erp\.internal:65536/],
    ["a non-numeric port", "erp.internal:https", /erp\.internal:https/],
    ["localhost", "localhost:8080", /localhost:8080/],
    ["a public range", "8.8.8.0/24", /8\.8\.8\.0\/24.*private/],
    ["the whole internet", "0.0.0.0/0", /0\.0\.0\.0\/0/],
    ["link-local", "169.254.0.0/16", /169\.254\.0\.0\/16/],
    ["loopback", "127.0.0.1", /127\.0\.0\.1/],
    ["a range wider than its private block", "172.0.0.0/8", /172\.0\.0\.0\/8/],
    ["an unbracketed IPv6 address", "fd12::1", /fd12::1/],
    ["an IPv6 range wider than /32", "[fc00::/8]", /fc00::\/8.*\/32/],
    ["a public IPv6 range", "[2001:db8::/48]", /2001:db8::\/48/],
    ["an invalid hostname", "erp_corp.internal", /erp_corp\.internal/],
    ["a prefix out of range", "10.0.0.0/33", /10\.0\.0\.0\/33/],
  ])("refuses %s, naming the entry", (_label, raw, message) => {
    expect(() => parseAllowedPrivateHosts(raw)).toThrow(
      OutboundAllowlistConfigError
    );
    expect(() => parseAllowedPrivateHosts(raw)).toThrow(message);
  });

  it(`refuses more than ${MAX_PRIVATE_HOST_ENTRIES} entries`, () => {
    const many = Array.from(
      { length: MAX_PRIVATE_HOST_ENTRIES + 1 },
      (_, i) => `10.0.${Math.floor(i / 256)}.${i % 256}`
    ).join(",");
    expect(() => parseAllowedPrivateHosts(many)).toThrow(/256/);
  });
});

describe("isAlwaysRefused", () => {
  it.each([
    "169.254.169.254",
    "169.254.170.2",
    "fe80::1",
    "fd00:ec2::254",
    "100.100.100.200",
    "::ffff:169.254.169.254",
  ])("refuses %s", (ip) => {
    expect(isAlwaysRefused(ip)).toBe(true);
  });

  it.each(["10.0.0.1", "100.100.100.201", "fd00:ec2::253", "8.8.8.8"])(
    "doesn't refuse %s",
    (ip) => {
      expect(isAlwaysRefused(ip)).toBe(false);
    }
  );

  it("lists the four ranges", () => {
    expect(ALWAYS_REFUSED).toEqual([
      "169.254.0.0/16",
      "fe80::/10",
      "fd00:ec2::254/128",
      "100.100.100.200/32",
    ]);
  });
});

describe("candidateEntries", () => {
  const entries = parseAllowedPrivateHosts(
    "erp.internal,erp.internal:8443,wiki.internal:*,10.20.0.0/16,10.30.0.0/16:9000"
  );
  const raws = (host: string, port: number) =>
    candidateEntries(host, port, entries).map((e) => e.raw);

  it("matches a host entry with default ports on 80 and 443 only", () => {
    expect(raws("erp.internal", 443)).toEqual(["erp.internal", "10.20.0.0/16"]);
    expect(raws("erp.internal", 80)).toEqual(["erp.internal", "10.20.0.0/16"]);
  });

  it("matches a numbered port only on that port", () => {
    expect(raws("erp.internal", 8443)).toEqual(["erp.internal:8443"]);
    expect(raws("other.internal", 8443)).toEqual([]);
  });

  it("matches an any-port entry on every port", () => {
    expect(raws("wiki.internal", 7000)).toEqual(["wiki.internal:*"]);
  });

  it("matches the hostname case-insensitively", () => {
    expect(raws("ERP.Internal.", 8443)).toEqual(["erp.internal:8443"]);
  });

  it("offers range entries for any hostname on their ports", () => {
    expect(raws("anything.example", 9000)).toEqual(["10.30.0.0/16:9000"]);
  });

  it("offers a range entry for an IP literal only when it contains it", () => {
    expect(raws("10.30.1.2", 9000)).toEqual(["10.30.0.0/16:9000"]);
    expect(raws("10.40.1.2", 9000)).toEqual([]);
    expect(raws("[10.20.0.1]", 443)).toEqual(["10.20.0.0/16"]);
  });

  it("is empty for an empty list", () => {
    expect(candidateEntries("erp.internal", 443, [])).toEqual([]);
  });
});
