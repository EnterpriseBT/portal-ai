/**
 * Repository for `units` (#1349): an organization's own named units.
 * Built-in units and currencies live in core's registry, not here.
 */

import { and, asc, count, eq, isNull } from "drizzle-orm";

import { units } from "../schema/index.js";
import type { UnitInsert, UnitSelect } from "../schema/zod.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";

export class UnitsRepository extends Repository<
  typeof units,
  UnitSelect,
  UnitInsert
> {
  constructor() {
    super(units);
  }

  /** The org's live units, by label then id. */
  async findByOrganizationId(
    organizationId: string,
    client: DbClient = db
  ): Promise<UnitSelect[]> {
    return (client as typeof db)
      .select()
      .from(units)
      .where(
        and(eq(units.organizationId, organizationId), isNull(units.deleted))
      )
      .orderBy(asc(units.label), asc(units.id));
  }

  /** One of the org's units by id; null when it's another org's or gone. */
  async findInOrganization(
    organizationId: string,
    id: string,
    client: DbClient = db
  ): Promise<UnitSelect | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(units)
      .where(
        and(
          eq(units.id, id),
          eq(units.organizationId, organizationId),
          isNull(units.deleted)
        )
      );
    return row ?? null;
  }

  async findByKey(
    organizationId: string,
    key: string,
    client: DbClient = db
  ): Promise<UnitSelect | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(units)
      .where(
        and(
          eq(units.organizationId, organizationId),
          eq(units.key, key),
          isNull(units.deleted)
        )
      );
    return row ?? null;
  }

  async countByOrganization(
    organizationId: string,
    client: DbClient = db
  ): Promise<number> {
    const [row] = await (client as typeof db)
      .select({ n: count() })
      .from(units)
      .where(
        and(eq(units.organizationId, organizationId), isNull(units.deleted))
      );
    return Number(row?.n ?? 0);
  }
}

export const unitsRepo = new UnitsRepository();
