import type { ConnectorSlug } from "../config/connector-types.config.js";
import { connectorDefinitionsRepo } from "../db/repositories/connector-definitions.repository.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "./http.service.js";

/**
 * #1276: whether this install offers a connector type. The seed writes each
 * definition's `isActive` from CONNECTOR_TYPES; this is the one refusal for
 * setting up, syncing or changing a connection of a type that isn't offered.
 * Reads and deletes never call it.
 */
export class ConnectorTypePolicy {
  /** Throws 409 CONNECTOR_TYPE_NOT_OFFERED when the type isn't offered. */
  static assertActive(definition: {
    isActive: boolean;
    display: string;
  }): void {
    if (!definition.isActive) {
      throw new ApiError(
        409,
        ApiCode.CONNECTOR_TYPE_NOT_OFFERED,
        `${definition.display} isn't available on this install.`
      );
    }
  }

  /** Loads the type by slug (404 when missing), then {@link assertActive}. */
  static async assertSlugActive(slug: ConnectorSlug): Promise<void> {
    const definition = await connectorDefinitionsRepo.findBySlug(slug);
    if (!definition) {
      throw new ApiError(
        404,
        ApiCode.CONNECTOR_DEFINITION_NOT_FOUND,
        "Connector definition not found"
      );
    }
    ConnectorTypePolicy.assertActive(definition);
  }
}
