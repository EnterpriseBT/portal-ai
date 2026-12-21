import type { AuditLogEntry } from "@portalai/core/models";
import {
  AI_MODEL_ROLE_INFO,
  BUILTIN_AI_MODELS,
  type AiModelRole,
} from "@portalai/core/registries";

/**
 * A one-line, human summary of an audit entry's metadata, shown under its
 * action in Settings → Activity (#907). Only actions whose metadata reads well
 * as a sentence get one; every other entry returns `null` and shows the action
 * alone, so metadata never reaches the screen unvetted.
 */
export function auditActionSummary(
  entry: Pick<AuditLogEntry, "action" | "metadata">
): string | null {
  if (entry.action === "org.update") {
    const { field, from, to } = entry.metadata ?? {};
    if (field === "name" && typeof from === "string" && typeof to === "string")
      return `Renamed from "${from}" to "${to}"`;
    if (field === "defaultStationId")
      return defaultStationSummary(entry.metadata ?? {});
  }
  if (entry.action === "ai_model.update")
    return aiModelSummary(entry.metadata ?? {});
  if (
    entry.action === "period_set.create" ||
    entry.action === "period_set.update" ||
    entry.action === "period_set.delete"
  )
    return periodSetSummary(entry.action, entry.metadata ?? {});
  if (
    entry.action === "unit.create" ||
    entry.action === "unit.update" ||
    entry.action === "unit.delete"
  )
    return unitSummary(entry.action, entry.metadata ?? {});
  return null;
}

/** #1349: what happened to one of the organization's units. */
function unitSummary(
  action: "unit.create" | "unit.update" | "unit.delete",
  metadata: Record<string, unknown>
): string | null {
  const { label, suffix, before } = metadata;
  if (typeof label !== "string") return null;
  if (action === "unit.create") return `Added the unit "${label}"`;
  if (action === "unit.delete") return `Deleted the unit "${label}"`;
  const prior = before as { label?: unknown; suffix?: unknown } | undefined;
  if (typeof prior?.label === "string" && prior.label !== label)
    return `Renamed the unit "${prior.label}" to "${label}"`;
  if (typeof prior?.suffix === "string" && prior.suffix !== suffix)
    return `Changed how "${label}" shows, from "${prior.suffix}" to "${String(suffix)}"`;
  return null;
}

interface PeriodSetState {
  name: string;
  definition: unknown;
  isFiscalYear: boolean;
}

const isPeriodSetState = (value: unknown): value is PeriodSetState => {
  const v = value as Partial<PeriodSetState> | null | undefined;
  return (
    !!v && typeof v.name === "string" && typeof v.isFiscalYear === "boolean"
  );
};

/** #1350: what happened to a period set, named as it was. A change reads as
 *  its most consequential part: the fiscal-year mark, then a rename, then
 *  its periods. */
function periodSetSummary(
  action: "period_set.create" | "period_set.update" | "period_set.delete",
  metadata: Record<string, unknown>
): string | null {
  const { name, before, after } = metadata;
  if (typeof name !== "string") return null;
  if (action === "period_set.create") {
    return isPeriodSetState(after) && after.isFiscalYear
      ? `Added the period set "${name}" as the fiscal year`
      : `Added the period set "${name}"`;
  }
  if (action === "period_set.delete") return `Deleted the period set "${name}"`;
  if (!isPeriodSetState(before) || !isPeriodSetState(after)) return null;
  if (before.isFiscalYear !== after.isFiscalYear) {
    return after.isFiscalYear
      ? `Made "${after.name}" the fiscal year`
      : `"${after.name}" is no longer the fiscal year`;
  }
  if (before.name !== after.name)
    return `Renamed the period set "${before.name}" to "${after.name}"`;
  if (JSON.stringify(before.definition) !== JSON.stringify(after.definition))
    return `Changed the periods of "${after.name}"`;
  return null;
}

/** #1179: "Portal agent changed from the default to Claude Opus 4.8". A model
 *  this build doesn't name (an install's own catalog entry) shows its id. */
function aiModelSummary(metadata: Record<string, unknown>): string | null {
  const { role, from, to } = metadata;
  if (typeof role !== "string" || !(role in AI_MODEL_ROLE_INFO)) return null;
  const model = (value: unknown): string | null => {
    if (value === null) return "the default";
    const id = (value as { modelId?: unknown } | undefined)?.modelId;
    if (typeof id !== "string") return null;
    return BUILTIN_AI_MODELS.find((m) => m.id === id)?.displayName ?? id;
  };
  const before = model(from);
  const after = model(to);
  if (before === null || after === null) return null;
  return `${AI_MODEL_ROLE_INFO[role as AiModelRole].name} changed from ${before} to ${after}`;
}

const isStationId = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

/** #935: the stations are named as they were when the change was recorded.
 *  Every write captured the names, so a missing one is only an odd or legacy
 *  entry, which reads a neutral "a station" rather than guessing why.
 *
 *  #1114 removed the default station: nothing writes these entries any more,
 *  but past ones still render in Settings → Activity. */
function defaultStationSummary(
  metadata: Record<string, unknown>
): string | null {
  const { from, to, fromName, toName } = metadata;
  if (!isStationId(from) || !isStationId(to) || from === to) return null;
  const named = (name: unknown) =>
    typeof name === "string" ? `"${name}"` : "a station";
  if (from === null) return `Default station set to ${named(toName)}`;
  if (to === null) return `Default station cleared (was ${named(fromName)})`;
  return `Default station changed from ${named(fromName)} to ${named(toName)}`;
}
