import type {
  SystemToolSlug,
  ToolCapability,
} from "../models/tool-capability.model.js";
import {
  BUILTIN_TOOLPACKS,
  type BuiltinToolpackSlug,
} from "./builtin-toolpacks.js";

/**
 * Capability projections (#121).
 *
 * The capability metadata declared on every tool (the registry + the
 * system tools below) is the single source the three projections read:
 *   - **enablement** — which tools attach (always-available, write-gated)
 *   - **enforcement** — cost-ack, the entity lock
 *   - **UI/discovery** — the pack grouping (unchanged; lives in the registry)
 *
 * This module exposes the enablement + enforcement projections as pure
 * derivations over capability. `ToolService` reads `alwaysAvailable` and
 * `isWriteGated`.
 */

// ── System tools ────────────────────────────────────────────────────
//
// System tools live outside the pack registry (`tools.service.ts` in the API
// builds them directly), so their capability is declared here.

// #1370: keyed by `SystemToolSlug`, so a slug without a capability (or a
// capability without a slug) fails type-check. A system tool that isn't
// always available is built only as a companion another tool declares.
export const SYSTEM_TOOL_CAPABILITIES: Record<SystemToolSlug, ToolCapability> =
  {
    current_time: {
      pure: true,
      reads: [],
      writes: [],
      consumption: { mode: "none" },
      computeShape: "pure",
      costHint: "free",
      locks: [],
      resultKind: "scalar",
      production: { kind: "value" },
      alwaysAvailable: true,
    },
    // #1350: resolves the org's named periods (fiscal year, quarters, sprints).
    period_lookup: {
      pure: true,
      reads: [],
      writes: [],
      consumption: { mode: "none" },
      computeShape: "pure",
      costHint: "free",
      locks: [],
      resultKind: "scalar",
      production: { kind: "value" },
      alwaysAvailable: true,
    },
    // #1370: searches the SQL function library. Built only as `sql_query`'s
    // companion: a station without SQL has no use for it.
    function_lookup: {
      pure: true,
      reads: [],
      writes: [],
      consumption: { mode: "none" },
      computeShape: "pure",
      costHint: "free",
      locks: [],
      resultKind: "scalar",
      production: { kind: "value" },
      alwaysAvailable: false,
    },
    station_context: {
      pure: false,
      reads: ["entity_records"],
      writes: [],
      consumption: { mode: "none" },
      computeShape: "scan",
      costHint: "free",
      locks: [],
      // on-demand lookup the agent consumes; not auto-surfaced as a table.
      resultKind: "scalar",
      production: { kind: "value" },
      alwaysAvailable: true,
    },
  };

/**
 * #1050: built-in packs every tier is entitled to, whatever its stored
 * `builtin_toolpacks` allowlist says. `TierService` unions them into every
 * policy, so a custom tier created before a pack existed never reads it as
 * excluded. Free, never upsold: every tool in them must be `costHint: free`
 * (a guard test holds that).
 */
export const ALWAYS_ENTITLED_PACKS: readonly BuiltinToolpackSlug[] = [
  "help",
  // #847: member management is decided by permissions, not by plan.
  "member_management",
  // #1071: tagging too, like the Tags page, which no plan gates.
  "tag_management",
];

// ── Aggregate ───────────────────────────────────────────────────────

/** Every tool's capability keyed by tool name — built-in packs + system
 *  tools. The substrate the projections below read. */
export const ALL_TOOL_CAPABILITIES: Record<string, ToolCapability> = (() => {
  const map: Record<string, ToolCapability> = { ...SYSTEM_TOOL_CAPABILITIES };
  for (const pack of BUILTIN_TOOLPACKS) {
    for (const tool of pack.tools) {
      map[tool.name] = tool.capability;
    }
  }
  return map;
})();

// ── Enforcement predicates (pure derivations) ───────────────────────

/** Tool is gated by the cost-acknowledgement flow (`acknowledgeCost`). */
export function isCostGated(cap: ToolCapability): boolean {
  return cap.costHint === "expensive";
}

/** Tool requires the station's connectors to permit writes. */
export function isWriteGated(cap: ToolCapability): boolean {
  return cap.writes.length > 0;
}

/** Tool is attached to every station regardless of config. */
export function isAlwaysAvailable(cap: ToolCapability): boolean {
  return cap.alwaysAvailable;
}

/** Job-metadata keys whose ids this tool locks while in flight. */
export function entityLockKeys(cap: ToolCapability): readonly string[] {
  return cap.locks;
}

// ── Name-set projections (sorted) ───────────────────────────────────

function namesWhere(pred: (cap: ToolCapability) => boolean): string[] {
  return Object.entries(ALL_TOOL_CAPABILITIES)
    .filter(([, cap]) => pred(cap))
    .map(([name]) => name)
    .sort();
}

export function alwaysAvailableToolNames(): string[] {
  return namesWhere(isAlwaysAvailable);
}

export function writeGatedToolNames(): string[] {
  return namesWhere(isWriteGated);
}

export function costGatedToolNames(): string[] {
  return namesWhere(isCostGated);
}
