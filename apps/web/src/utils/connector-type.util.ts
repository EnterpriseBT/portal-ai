/**
 * #1276: an install can offer only some connector types. A connection of a
 * type it doesn't offer stays readable, but can't be synced or changed until
 * the type is offered again; the API refuses those with 409
 * CONNECTOR_TYPE_NOT_OFFERED.
 */

/** The disable reason on every action an inactive type pauses. */
export const TYPE_INACTIVE_REASON = "Not available on this install";

/**
 * Whether a connection's type is offered on this install. True unless its
 * definition says otherwise, so a payload without the definition keeps
 * today's gates and the server's refusal stays the backstop.
 */
export function isConnectorTypeActive(instance?: {
  connectorDefinition?: { isActive: boolean } | null;
}): boolean {
  return instance?.connectorDefinition?.isActive !== false;
}
