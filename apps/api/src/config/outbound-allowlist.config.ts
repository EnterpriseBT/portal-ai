import ipaddr from "ipaddr.js";

import { environment } from "../environment.js";

/**
 * The operator's private-host allow-list (#1275).
 *
 * `OUTBOUND_ALLOWED_PRIVATE_HOSTS` lists the private hosts and address
 * ranges, with ports, that org-supplied URLs (REST connections and webhook
 * toolpacks) may reach through the outbound guard (#931). Unset, the guard
 * refuses every non-public address and every port but 80 and 443, as before.
 * The list is install-wide and operator-only: no org can read or change it.
 * Deploy mode plays no part; the configuration is the instruction.
 *
 * Grammar: a comma-separated list of entries, each
 *   <hostname>[:<port>|:*]                 exact, case-insensitive
 *   <ipv4>[/<prefix>][:<port>|:*]          a bare address is /32
 *   [<ipv6>[/<prefix>]][:<port>|:*]        brackets required; bare is /128
 * No port means 80 and 443; `*` means any port.
 *
 * A range must lie inside private address space (RFC1918, CGNAT, ULA; an
 * IPv6 range at /32 or narrower), so no entry can reopen the public
 * internet's other ports or the metadata services. The always-refused set
 * (link-local, which holds the cloud metadata addresses, plus AWS's IPv6 and
 * Alibaba's metadata addresses) is refused whatever the list says.
 *
 * `OutboundAllowlist.entries()` reads `environment` on each call, memoized by
 * the raw value, so tests can vary it.
 */

export type AllowedPorts = "default" | "any" | number;

export type PrivateHostEntry =
  | { kind: "host"; host: string; ports: AllowedPorts; raw: string }
  | {
      kind: "range";
      range: [ipaddr.IPv4 | ipaddr.IPv6, number];
      ports: AllowedPorts;
      raw: string;
    };

export const MAX_PRIVATE_HOST_ENTRIES = 256;

/** Refused whatever the list says: no entry can open these. */
export const ALWAYS_REFUSED: readonly string[] = [
  "169.254.0.0/16",
  "fe80::/10",
  "fd00:ec2::254/128",
  "100.100.100.200/32",
];

/** The address space an entry's range must lie inside. */
const PRIVATE_SPACE: readonly string[] = [
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "100.64.0.0/10",
  "fc00::/7",
];

const MIN_IPV6_PREFIX = 32;

export class OutboundAllowlistConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OutboundAllowlistConfigError";
  }
}

const parseRanges = (cidrs: readonly string[]) =>
  cidrs.map((c) => ipaddr.parseCIDR(c));
const ALWAYS_REFUSED_RANGES = parseRanges(ALWAYS_REFUSED);
const PRIVATE_SPACE_RANGES = parseRanges(PRIVATE_SPACE);

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const IPV4_RANGE = /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/;
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

function inRange(
  addr: ipaddr.IPv4 | ipaddr.IPv6,
  range: [ipaddr.IPv4 | ipaddr.IPv6, number]
): boolean {
  return (
    addr.kind() === range[0].kind() &&
    (addr as ipaddr.IPv4).match(range as [ipaddr.IPv4, number])
  );
}

/** Whether a range lies wholly inside one of `blocks`. */
function rangeInside(
  range: [ipaddr.IPv4 | ipaddr.IPv6, number],
  blocks: ReadonlyArray<[ipaddr.IPv4 | ipaddr.IPv6, number]>
): boolean {
  return blocks.some(
    (block) => range[1] >= block[1] && inRange(range[0], block)
  );
}

function fail(raw: string, why: string): never {
  throw new OutboundAllowlistConfigError(
    `OUTBOUND_ALLOWED_PRIVATE_HOSTS entry "${raw}" ${why}`
  );
}

function parsePorts(raw: string, text: string | undefined): AllowedPorts {
  if (text === undefined) return "default";
  if (text === "*") return "any";
  const port = /^\d{1,5}$/.test(text) ? Number(text) : NaN;
  if (!(port >= 1 && port <= 65535)) {
    fail(raw, "has an invalid port: use a number from 1 to 65535, or *");
  }
  return port;
}

function parseRange(
  raw: string,
  text: string,
  ipv6: boolean
): [ipaddr.IPv4 | ipaddr.IPv6, number] {
  const cidr = text.includes("/") ? text : `${text}/${ipv6 ? 128 : 32}`;
  let range: [ipaddr.IPv4 | ipaddr.IPv6, number];
  try {
    range = ipaddr.parseCIDR(cidr);
  } catch {
    return fail(raw, "isn't a hostname or an address range");
  }
  if ((range[0].kind() === "ipv6") !== ipv6) {
    fail(raw, "isn't a hostname or an address range");
  }
  if (!rangeInside(range, PRIVATE_SPACE_RANGES)) {
    fail(
      raw,
      `must lie inside private address space (${PRIVATE_SPACE.join(", ")})`
    );
  }
  if (ipv6 && range[1] < MIN_IPV6_PREFIX) {
    fail(
      raw,
      `is too wide: an IPv6 range must be /${MIN_IPV6_PREFIX} or narrower`
    );
  }
  return range;
}

function parseEntry(raw: string): PrivateHostEntry {
  if (raw.startsWith("[")) {
    const close = raw.indexOf("]");
    if (close < 0) fail(raw, "isn't a hostname or an address range");
    const rest = raw.slice(close + 1);
    if (rest !== "" && !rest.startsWith(":")) {
      fail(raw, "isn't a hostname or an address range");
    }
    return {
      kind: "range",
      range: parseRange(raw, raw.slice(1, close), true),
      ports: parsePorts(raw, rest === "" ? undefined : rest.slice(1)),
      raw,
    };
  }
  const colons = raw.split(":").length - 1;
  if (colons > 1) {
    fail(
      raw,
      "looks like an IPv6 address: write it in brackets, e.g. [fd12::1]:8443"
    );
  }
  const [hostText, portText] = raw.split(":");
  const ports = parsePorts(raw, portText);
  if (IPV4_RANGE.test(hostText)) {
    return {
      kind: "range",
      range: parseRange(raw, hostText, false),
      ports,
      raw,
    };
  }
  const host = hostText.toLowerCase().replace(/\.$/, "");
  if (host === "localhost") fail(raw, "names localhost, which can't be listed");
  if (host.length > 253 || !host.split(".").every((l) => LABEL.test(l))) {
    fail(raw, "isn't a hostname or an address range");
  }
  return { kind: "host", host, ports, raw };
}

/**
 * Parse an `OUTBOUND_ALLOWED_PRIVATE_HOSTS` value. Unset or blank is an empty
 * list. Throws `OutboundAllowlistConfigError` naming the first bad entry.
 */
export function parseAllowedPrivateHosts(
  raw: string | undefined
): readonly PrivateHostEntry[] {
  if (raw === undefined || raw.trim() === "") return [];
  const parts = raw.split(",").map((p) => p.trim());
  if (parts.some((p) => p === "")) {
    throw new OutboundAllowlistConfigError(
      "OUTBOUND_ALLOWED_PRIVATE_HOSTS has an empty entry"
    );
  }
  if (parts.length > MAX_PRIVATE_HOST_ENTRIES) {
    throw new OutboundAllowlistConfigError(
      `OUTBOUND_ALLOWED_PRIVATE_HOSTS has ${parts.length} entries; the most is ${MAX_PRIVATE_HOST_ENTRIES}`
    );
  }
  return parts.map(parseEntry);
}

/** Whether `addr` lies in private address space (RFC1918, CGNAT, ULA). */
export function isPrivateSpace(addr: ipaddr.IPv4 | ipaddr.IPv6): boolean {
  return PRIVATE_SPACE_RANGES.some((range) => inRange(addr, range));
}

/** Whether `ip` is in the always-refused set, an IPv4-mapped form included. */
export function isAlwaysRefused(ip: string): boolean {
  if (!ipaddr.isValid(ip)) return false;
  const addr = ipaddr.process(ip);
  return ALWAYS_REFUSED_RANGES.some((range) => inRange(addr, range));
}

function portsAllow(ports: AllowedPorts, port: number): boolean {
  if (ports === "any") return true;
  if (ports === "default") return port === 80 || port === 443;
  return ports === port;
}

/** A URL host lower-cased, unbracketed and without a trailing dot. */
export function normalizeHost(host: string): string {
  return host
    .replace(/^\[(.*)\]$/, "$1")
    .toLowerCase()
    .replace(/\.$/, "");
}

/** The parsed IP literal `host` names, or `null` for a hostname. */
export function literalAddress(host: string): ipaddr.IPv4 | ipaddr.IPv6 | null {
  const h = normalizeHost(host);
  if (IPV4.test(h) && ipaddr.IPv4.isValidFourPartDecimal(h)) {
    return ipaddr.IPv4.parse(h);
  }
  return ipaddr.IPv6.isValid(h) ? ipaddr.IPv6.parse(h) : null;
}

/** Whether a range entry contains `addr` (no IPv4-mapped conversion). */
export function rangeEntryContains(
  entry: PrivateHostEntry,
  addr: ipaddr.IPv4 | ipaddr.IPv6
): boolean {
  return entry.kind === "range" && inRange(addr, entry.range);
}

/**
 * The entries that could allow `host:port`, before its addresses are known:
 * those whose ports include `port` and that name `host` (a host entry) or
 * could hold its addresses (a range entry; for an IP literal, only one that
 * contains it).
 */
export function candidateEntries(
  host: string,
  port: number,
  entries: readonly PrivateHostEntry[]
): readonly PrivateHostEntry[] {
  if (entries.length === 0) return [];
  const name = normalizeHost(host);
  const literal = literalAddress(name);
  return entries.filter((entry) => {
    if (!portsAllow(entry.ports, port)) return false;
    if (entry.kind === "host") return literal === null && entry.host === name;
    return literal === null || inRange(literal, entry.range);
  });
}

let memo: {
  raw: string | undefined;
  entries: readonly PrivateHostEntry[];
} | null = null;

export const OutboundAllowlist = {
  /** The install's parsed list; throws `OutboundAllowlistConfigError`. */
  entries(): readonly PrivateHostEntry[] {
    const raw = environment.OUTBOUND_ALLOWED_PRIVATE_HOSTS;
    if (memo === null || memo.raw !== raw) {
      memo = { raw, entries: parseAllowedPrivateHosts(raw) };
    }
    return memo.entries;
  },
};
