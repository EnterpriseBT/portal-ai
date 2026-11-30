/**
 * #1083: name the object each job ran on, for `GET /api/jobs?include=target`
 * (the dashboard's Needs attention).
 *
 * A job's target is its first lock scope (`instance:<id>` / `entity:<id>`,
 * #769): a connector for sync, import and clear, an entity for revalidation,
 * geocode and transform. It's named only when that object is live, in the
 * caller's org and readable to them under the same visibility predicate its
 * own list applies; otherwise `target` is null. Attach after redaction
 * (#692): a redacted job's scopes are emptied, so it never gets a target.
 */

import type { JobTarget } from "@portalai/core/contracts";

import { connectorEntitiesRepo } from "../db/repositories/connector-entities.repository.js";
import { connectorInstancesRepo } from "../db/repositories/connector-instances.repository.js";
import { connectorEntities, connectorInstances } from "../db/schema/index.js";
import type { PermissionContext } from "./permission.service.js";
import type { PermissionSet } from "./permission-set.js";

type Scoped = { lockScopes: string[] };

/** The first lock scope as a kind and id, or null for an unscoped job. */
function firstScope(
  job: Scoped
): { kind: JobTarget["kind"]; id: string } | null {
  const key = job.lockScopes[0];
  if (!key) return null;
  const [prefix, id] = [
    key.slice(0, key.indexOf(":")),
    key.slice(key.indexOf(":") + 1),
  ];
  if (!id) return null;
  if (prefix === "instance") return { kind: "connector_instance", id };
  if (prefix === "entity") return { kind: "entity", id };
  return null;
}

export class JobTargetService {
  /** The rows with `target` attached: one query per kind, at most (the
   *  repositories' `findNamesByIds`). */
  static async attach<T extends Scoped>(
    set: PermissionSet,
    ctx: PermissionContext,
    rows: T[]
  ): Promise<(T & { target: JobTarget | null })[]> {
    const scopes = rows.map(firstScope);
    const ids = (kind: JobTarget["kind"]) => [
      ...new Set(scopes.filter((s) => s?.kind === kind).map((s) => s!.id)),
    ];
    const [instances, entities] = await Promise.all([
      connectorInstancesRepo.findNamesByIds(
        ids("connector_instance"),
        ctx.organizationId,
        set.visibilityPredicate("connector_instance", {
          createdByCol: connectorInstances.createdBy,
          idCol: connectorInstances.id,
        })
      ),
      connectorEntitiesRepo.findNamesByIds(
        ids("entity"),
        ctx.organizationId,
        set.visibilityPredicate("entity", {
          createdByCol: connectorEntities.createdBy,
          idCol: connectorEntities.id,
        })
      ),
    ]);
    const names = {
      connector_instance: new Map(instances.map((r) => [r.id, r.name])),
      entity: new Map(entities.map((r) => [r.id, r.name])),
    };

    return rows.map((row, i) => {
      const scope = scopes[i];
      const name = scope ? names[scope.kind].get(scope.id) : undefined;
      return {
        ...row,
        target: scope && name !== undefined ? { ...scope, name } : null,
      };
    });
  }
}
