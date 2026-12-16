import {
  ConnectorTypesConfig,
  ConnectorTypesOutOfSyncError,
  connectorTypeDrift,
  type ConnectorSlug,
} from "../config/connector-types.config.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";

/**
 * #1276: whether this install offers a connector type. The seed writes each
 * definition's `isActive` from CONNECTOR_TYPES; this is the one refusal for
 * setting up, syncing or changing a connection of a type that isn't offered.
 * Reads and connection deletes never call it; deleting an entity is a change
 * to the connection, so it's refused like any other.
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

  /**
   * Loads a connection's type, then {@link assertActive}. A missing type is
   * left to the caller's own handling, as every route already has one.
   */
  static async assertInstanceActive(instance: {
    connectorDefinitionId: string;
  }): Promise<void> {
    const definition = await DbService.repository.connectorDefinitions.findById(
      instance.connectorDefinitionId
    );
    if (definition) ConnectorTypePolicy.assertActive(definition);
  }

  /**
   * #1276: refuses when any of these entities belongs to a connection whose
   * type isn't offered, for a write into entities that a job does later
   * (bulk transform, bulk geocode). A missing entity, connection or type is
   * left to the caller's own handling.
   */
  static async assertEntitiesActive(entityIds: string[]): Promise<void> {
    const repo = DbService.repository;
    for (const id of new Set(entityIds)) {
      const entity = await repo.connectorEntities.findById(id);
      if (!entity) continue;
      const instance = await repo.connectorInstances.findById(
        entity.connectorInstanceId
      );
      if (instance) await ConnectorTypePolicy.assertInstanceActive(instance);
    }
  }

  /**
   * Loads the type by slug, then {@link assertActive}. Only a row marked
   * inactive is refused: every install's seed writes all five rows, and a
   * flow that needs the row already reports a missing one its own way.
   */
  static async assertSlugActive(slug: ConnectorSlug): Promise<void> {
    const definition =
      await DbService.repository.connectorDefinitions.findBySlug(slug);
    if (definition) ConnectorTypePolicy.assertActive(definition);
  }

  /**
   * Boot check: throws `ConnectorTypesOutOfSyncError` when a catalog row's
   * `isActive` disagrees with CONNECTOR_TYPES. Every check above reads the
   * row, so a setting changed without a reseed would otherwise keep offering
   * a type it leaves out while the boot log says it doesn't.
   */
  static async assertCatalogMatchesConfig(): Promise<void> {
    const rows = await DbService.repository.connectorDefinitions.findMany();
    const drift = connectorTypeDrift(rows, ConnectorTypesConfig.active());
    if (drift.length > 0) throw new ConnectorTypesOutOfSyncError(drift);
  }
}
