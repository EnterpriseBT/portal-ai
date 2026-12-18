/**
 * Repository for `pin_viewer_sources` (#1248): each viewer's chosen source
 * per view key of a pin that runs as each viewer.
 */

import { and, eq } from "drizzle-orm";
import type { IndexColumn } from "drizzle-orm/pg-core";
import { isNull } from "drizzle-orm";

import { pinViewerSources } from "../schema/index.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type {
  PinViewerSourceSelect,
  PinViewerSourceInsert,
} from "../schema/zod.js";

export class PinViewerSourcesRepository extends Repository<
  typeof pinViewerSources,
  PinViewerSourceSelect,
  PinViewerSourceInsert
> {
  constructor() {
    super(pinViewerSources);
  }

  /** The viewer's live choices on one pin, by view key. */
  async findForViewer(
    portalResultId: string,
    userId: string,
    client: DbClient = db
  ): Promise<PinViewerSourceSelect[]> {
    return (await (client as typeof db)
      .select()
      .from(pinViewerSources)
      .where(
        this.withSoftDelete(
          and(
            eq(pinViewerSources.portalResultId, portalResultId),
            eq(pinViewerSources.userId, userId)
          )
        )
      )
      .orderBy(pinViewerSources.viewKey)) as PinViewerSourceSelect[];
  }

  /** Record or replace the viewer's choice for one key (the live row is
   *  unique per pin, viewer and key). */
  async upsertChoice(
    data: PinViewerSourceInsert,
    client: DbClient = db
  ): Promise<PinViewerSourceSelect> {
    const [row] = await (client as typeof db)
      .insert(pinViewerSources)
      .values(data as never)
      .onConflictDoUpdate({
        target: [
          pinViewerSources.portalResultId,
          pinViewerSources.userId,
          pinViewerSources.viewKey,
        ] as IndexColumn[],
        targetWhere: isNull(pinViewerSources.deleted),
        set: {
          curatedViewId: data.curatedViewId,
          updated: data.created,
          updatedBy: data.createdBy,
        },
      })
      .returning();
    return row as PinViewerSourceSelect;
  }
}

export const pinViewerSourcesRepo = new PinViewerSourcesRepository();
