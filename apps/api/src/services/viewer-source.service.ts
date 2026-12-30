/**
 * #1248: a pin that runs as each viewer.
 *
 * The pin records its **sources**: each view key its SQL names, with the
 * definer's view and entity at record time. Every reader then runs the SQL
 * as themselves, with one of their own readable views of each source's
 * entity standing in under the recorded key (an alias: the SQL is never
 * rewritten). A reader's candidates are the org's views of that entity they
 * can read that project every column the SQL names; they aren't limited to
 * the pin's station. A reader's choice per key lives in `pin_viewer_sources`;
 * with none, the first candidate by label stands in.
 */

import {
  PinViewerSourceModelFactory,
  type PortalResult,
} from "@portalai/core/models";
import {
  VizPipelineSchema,
  collectViewFilterFields,
  type VizPipeline,
} from "@portalai/core/contracts";

import { db } from "../db/client.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import { PermissionService } from "./permission.service.js";
import {
  PortalSqlService,
  SOURCE_VIEW_KEY,
  type SessionPrincipal,
  type SessionSource,
  type SourceBase,
  stationScope,
} from "./portal-sql.service.js";
import {
  sqlIdentifierTokens,
  validatePortalSql,
} from "./portal-sql-validation.util.js";

export type ViewerSource = NonNullable<VizPipeline["sources"]>[number];

/** One source and the views a reader may stand in for it, by label. */
export interface ViewerSourceCandidates {
  key: string;
  connectorEntityId: string;
  /** The source's entity, by name, so a reader knows which data it is. */
  entityLabel: string;
  views: Array<{ id: string; label: string }>;
  /** #1389: on a pin of a view or an entity, whether the reader reads the
   *  entity itself, the base they get when they choose no view. */
  entityReadable?: boolean;
}

/** A source as a reader sees it: their candidates, their choice, and the
 *  view that stands in (the choice, else the first candidate). */
export interface ViewerSourceState extends ViewerSourceCandidates {
  chosenViewId: string | null;
  effectiveViewId: string | null;
}

type PinRow = Pick<PortalResult, "id" | "organizationId"> & {
  content?: unknown;
  curatedViewId?: string | null;
  connectorEntityId?: string | null;
};

/** #1389: the view or entity a pin was made from, or null for a pin of a
 *  portal result. */
function sourceOfPin(row: PinRow): SessionSource | null {
  if (row.curatedViewId) {
    return { kind: "curated_view", curatedViewId: row.curatedViewId };
  }
  if (row.connectorEntityId) {
    return {
      kind: "connector_entity",
      connectorEntityId: row.connectorEntityId,
    };
  }
  return null;
}

export class ViewerSourceService {
  /** The pin's recorded sources, or null when it has none recorded. */
  static sourcesOf(row: { content?: unknown }): ViewerSource[] | null {
    const parsed = VizPipelineSchema.safeParse(
      (row.content as { pipeline?: unknown } | null)?.pipeline
    );
    return parsed.success ? (parsed.data.sources ?? null) : null;
  }

  /**
   * Each view key the SQL names, resolved in `principal`'s session: the view
   * behind it and its entity. Null when the SQL can't be read or names a key
   * that session doesn't hold, so the sources can't be recorded.
   */
  static async recordSources(
    pipeline: Pick<VizPipeline, "sql" | "stationId">,
    organizationId: string,
    principal: SessionPrincipal,
    client: DbClient = db
  ): Promise<ViewerSource[] | null> {
    let relations: ReadonlySet<string>;
    try {
      relations = validatePortalSql(pipeline.sql).relations;
    } catch {
      return null;
    }
    const { views } = await PortalSqlService.resolveGrantedViewColumns(
      stationScope(pipeline.stationId),
      organizationId,
      principal,
      client
    );
    const byKey = new Map(views.map(({ view }) => [view.key, view]));
    const sources: ViewerSource[] = [];
    for (const key of [...relations].sort()) {
      // The session's `_meta_*` catalogue views aren't sources: every
      // session builds them, whoever it runs as.
      if (key.startsWith("_meta_")) continue;
      const view = byKey.get(key);
      if (!view) return null;
      sources.push({
        key,
        viewId: view.id,
        connectorEntityId: view.connectorEntityId,
      });
    }
    return sources;
  }

  /** The views `userId` may stand in for each recorded source. */
  static async candidates(
    row: PinRow,
    userId: string,
    client: DbClient = db
  ): Promise<ViewerSourceCandidates[]> {
    const pinned = sourceOfPin(row);
    if (pinned) {
      return ViewerSourceService.sourceCandidates(row, pinned, userId, client);
    }
    const sources = ViewerSourceService.sourcesOf(row) ?? [];
    if (sources.length === 0) return [];
    const pipeline = VizPipelineSchema.parse(
      (row.content as { pipeline?: unknown }).pipeline
    );
    const tokens = sqlIdentifierTokens(pipeline.sql);
    const set = await PermissionService.loadSetForPrincipal(
      { type: "user", id: userId },
      row.organizationId,
      client
    );
    const out: ViewerSourceCandidates[] = [];
    for (const source of sources) {
      // The columns this query names of this entity: a stand-in must project
      // every one, or the query couldn't run against it.
      const required = (
        await PortalSqlService.entityColumnNames(
          source.connectorEntityId,
          client
        )
      ).filter((name) => tokens.has(name));
      const entity = await DbService.repository.connectorEntities.findById(
        source.connectorEntityId,
        client
      );
      const views =
        await DbService.repository.curatedViews.findByConnectorEntityId(
          source.connectorEntityId,
          {},
          client
        );
      const candidates: Array<{ id: string; label: string }> = [];
      for (const view of views) {
        if (view.organizationId !== row.organizationId) continue;
        if (
          !set.can("resource.read", {
            type: "curated_view",
            id: view.id,
            createdBy: view.createdBy,
          })
        ) {
          continue;
        }
        const projected = new Set(
          (
            await PortalSqlService.projectedColumns(
              view,
              row.organizationId,
              client
            )
          ).map((c) => c.columnName)
        );
        if (required.every((name) => projected.has(name))) {
          candidates.push({ id: view.id, label: view.label });
        }
      }
      candidates.sort(
        (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
      );
      out.push({
        key: source.key,
        connectorEntityId: source.connectorEntityId,
        entityLabel: entity?.label ?? source.key,
        views: candidates,
      });
    }
    return out;
  }

  /**
   * #1389: the one base (key `source`) a reader may read a pin of a view or
   * an entity through: the entity when they read it, and each view of it
   * they read that projects every column the pinned view's filter names and
   * shares a column with it (the pinned view itself always qualifies). None
   * when the source is gone.
   */
  private static async sourceCandidates(
    row: PinRow,
    pinned: SessionSource,
    userId: string,
    client: DbClient
  ): Promise<ViewerSourceCandidates[]> {
    const pinnedView =
      pinned.kind === "curated_view"
        ? await DbService.repository.curatedViews.findById(
            pinned.curatedViewId,
            client
          )
        : null;
    if (pinnedView && pinnedView.organizationId !== row.organizationId) {
      return [];
    }
    const entityId =
      pinned.kind === "curated_view"
        ? pinnedView?.connectorEntityId
        : pinned.connectorEntityId;
    if (!entityId) return [];
    const entity = await DbService.repository.connectorEntities.findById(
      entityId,
      client
    );
    if (!entity || entity.organizationId !== row.organizationId) return [];
    const set = await PermissionService.loadSetForPrincipal(
      { type: "user", id: userId },
      row.organizationId,
      client
    );
    const filterKeys = pinnedView
      ? collectViewFilterFields(pinnedView)
      : new Set<string>();
    const pinnedKeys = pinnedView
      ? new Set(
          (
            await PortalSqlService.projectedColumns(
              pinnedView,
              row.organizationId,
              client
            )
          ).map((c) => c.normalizedKey)
        )
      : null;
    const views =
      await DbService.repository.curatedViews.findByConnectorEntityId(
        entityId,
        {},
        client
      );
    const candidates: Array<{ id: string; label: string }> = [];
    for (const view of views) {
      if (view.organizationId !== row.organizationId) continue;
      if (
        !set.can("resource.read", {
          type: "curated_view",
          id: view.id,
          createdBy: view.createdBy,
        })
      ) {
        continue;
      }
      if (pinnedView && view.id === pinnedView.id) {
        candidates.push({ id: view.id, label: view.label });
        continue;
      }
      const projected = new Set(
        (
          await PortalSqlService.projectedColumns(
            view,
            row.organizationId,
            client
          )
        ).map((c) => c.normalizedKey)
      );
      const coversFilter = [...filterKeys].every((k) => projected.has(k));
      const shares = pinnedKeys
        ? [...projected].some((k) => pinnedKeys.has(k))
        : projected.size > 0;
      if (coversFilter && shares) {
        candidates.push({ id: view.id, label: view.label });
      }
    }
    candidates.sort(
      (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
    );
    return [
      {
        key: SOURCE_VIEW_KEY,
        connectorEntityId: entityId,
        entityLabel: entity.label,
        entityReadable: set.can("resource.read", {
          type: "entity",
          id: entity.id,
          createdBy: entity.createdBy,
        }),
        views: candidates,
      },
    ];
  }

  /**
   * #1389: the base `userId` reads a pin of a view or an entity through:
   * their chosen view, else the entity if they read it, else their first
   * qualifying view; null when they have none.
   */
  static async baseFor(
    row: PinRow,
    userId: string,
    client: DbClient = db
  ): Promise<SourceBase | null> {
    const [source] = await ViewerSourceService.state(row, userId, client);
    if (!source) return null;
    if (source.effectiveViewId) {
      return { kind: "curated_view", curatedViewId: source.effectiveViewId };
    }
    return source.entityReadable
      ? {
          kind: "connector_entity",
          connectorEntityId: source.connectorEntityId,
        }
      : null;
  }

  /** Each source with `userId`'s candidates, choice and stand-in. */
  static async state(
    row: PinRow,
    userId: string,
    client: DbClient = db
  ): Promise<ViewerSourceState[]> {
    const [candidates, choices] = await Promise.all([
      ViewerSourceService.candidates(row, userId, client),
      DbService.repository.pinViewerSources.findForViewer(
        row.id,
        userId,
        client
      ),
    ]);
    const chosen = new Map(choices.map((c) => [c.viewKey, c.curatedViewId]));
    return candidates.map((c) => {
      const choice = chosen.get(c.key) ?? null;
      // A choice no longer among the candidates (unshared, or narrowed past
      // the query's columns) falls back to the first candidate. #1389: on a
      // pin of a view or an entity, the entity comes first when the reader
      // reads it (an effective view of null).
      const fallback = c.entityReadable ? null : (c.views[0]?.id ?? null);
      const effective =
        choice && c.views.some((v) => v.id === choice) ? choice : fallback;
      return { ...c, chosenViewId: choice, effectiveViewId: effective };
    });
  }

  /**
   * The aliases `userId` reads the pin through, or null when a source has
   * no view they can stand in for it.
   */
  static async aliasesFor(
    row: PinRow,
    userId: string,
    client: DbClient = db
  ): Promise<Array<{ key: string; curatedViewId: string }> | null> {
    const state = await ViewerSourceService.state(row, userId, client);
    const aliases: Array<{ key: string; curatedViewId: string }> = [];
    for (const source of state) {
      if (!source.effectiveViewId) return null;
      aliases.push({ key: source.key, curatedViewId: source.effectiveViewId });
    }
    return aliases;
  }

  /** Record `userId`'s choice of stand-in for one source. Refuses a view
   *  that isn't among their candidates for it. */
  static async choose(
    row: PinRow,
    userId: string,
    key: string,
    /** #1389: null chooses the entity itself, on a pin of a view or an
     *  entity only. */
    curatedViewId: string | null
  ): Promise<void> {
    const candidates = await ViewerSourceService.candidates(row, userId);
    const source = candidates.find((c) => c.key === key);
    if (curatedViewId === null) {
      if (!source || !sourceOfPin(row) || !source.entityReadable) {
        throw new ApiError(
          422,
          ApiCode.PORTAL_RESULT_SOURCE_INVALID,
          source
            ? "You can't read this entity, so choose one of your views of it."
            : "This pin has no source by that name."
        );
      }
      // The entity is the default: forget any view chosen before.
      const existing =
        await DbService.repository.pinViewerSources.findForViewer(
          row.id,
          userId
        );
      for (const choice of existing.filter((c) => c.viewKey === key)) {
        await DbService.repository.pinViewerSources.softDelete(
          choice.id,
          userId
        );
      }
      return;
    }
    if (!source || !source.views.some((v) => v.id === curatedViewId)) {
      throw new ApiError(
        422,
        ApiCode.PORTAL_RESULT_SOURCE_INVALID,
        source
          ? "Choose a view you can read that has every column this pin uses."
          : "This pin has no source by that name."
      );
    }
    const choice = new PinViewerSourceModelFactory()
      .create(userId)
      .update({
        organizationId: row.organizationId,
        portalResultId: row.id,
        userId,
        viewKey: key,
        curatedViewId,
      })
      .parse();
    await DbService.repository.pinViewerSources.upsertChoice(choice as never);
  }
}
