import type { PortalResultGetResponsePayload } from "@portalai/core/contracts";

/**
 * #1389: what a pin of a view or an entity says about its source: its name
 * (shown to every reader: a name carries no record data), a link when the
 * reader can open it, or that it was deleted.
 */
export interface PinSourceLine {
  kind: "curated_view" | "connector_entity";
  name: string | null;
  deleted: boolean;
  /** The source's page, or null when the reader can't open it. */
  href: string | null;
}

type PinRow = Pick<
  PortalResultGetResponsePayload["portalResult"],
  | "curatedViewId"
  | "connectorEntityId"
  | "sourceName"
  | "sourceDeleted"
  | "sourceReadable"
>;

/** The source line of a pin, or null for a pin of a portal result. */
export function pinSourceLine(row: PinRow): PinSourceLine | null {
  const kind = row.curatedViewId
    ? "curated_view"
    : row.connectorEntityId
      ? "connector_entity"
      : null;
  if (!kind) return null;
  const deleted = row.sourceDeleted ?? false;
  const href =
    !deleted && row.sourceReadable
      ? kind === "curated_view"
        ? `/views/${row.curatedViewId}`
        : `/entities/${row.connectorEntityId}`
      : null;
  return { kind, name: row.sourceName ?? null, deleted, href };
}

/** The source line's text when it isn't a link: its name, or that the view
 *  or entity was deleted. */
export function pinSourceText(line: PinSourceLine): string {
  if (line.deleted) {
    return line.kind === "curated_view" ? "View deleted" : "Entity deleted";
  }
  return line.name ?? (line.kind === "curated_view" ? "A view" : "An entity");
}
