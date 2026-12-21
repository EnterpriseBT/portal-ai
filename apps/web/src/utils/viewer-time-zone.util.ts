import { resolveDisplayZone, type DisplayZone } from "@portalai/core/utils";

/**
 * The viewer's zone (#1407): the browser's own, labelled UTC when the browser
 * names none we recognise. A plain function, so the SDK can read it when a
 * request is built; components read it through `useViewerTimeZone`. A later
 * per-user setting slots in here, ahead of the browser zone.
 */
export function viewerTimeZone(): DisplayZone {
  return resolveDisplayZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
}

/**
 * The zone a portal turn carries, or `undefined` when the browser's isn't
 * recognised, so the agent uses the organization's rather than a UTC nobody
 * chose.
 */
export function viewerTimeZoneForTurn(): string | undefined {
  const zone = viewerTimeZone();
  return zone.fallback ? undefined : zone.timeZone;
}
