/**
 * An org's saved AI model per role (#1179): loaded for each AI call,
 * described for Settings, and saved from Settings.
 *
 * Nothing is cached. A run reads the org's live rows once (at most one per
 * role, on an index): a multi-call run (an interpret, a chart's retries)
 * loads before its first call and passes the result to each, and a single
 * call loads its own. So a save reaches every API instance on the next run; the
 * plan comes from `TierService`, which #1252 keeps fresh. What serves is
 * decided by `servingForSelection`, for calls and for the GET alike, so the
 * GET's `effective` is what the next call runs on.
 */

import crypto from "node:crypto";

import { sql } from "drizzle-orm";

import type {
  AiModelChoice,
  AiModelSelection,
  BillingTierRoleModels,
  OrganizationAiModelRole,
  OrganizationAiModelsGetResponsePayload,
} from "@portalai/core/contracts";
import {
  AI_MODEL_ROLES,
  AI_MODEL_ROLE_INFO,
  type AiModelRole,
} from "@portalai/core/registries";
import type { AllowedModels } from "@portalai/core/models";

import {
  entriesForRole,
  entryConnection,
  getAiConfig,
  isRetired,
  roleEntry,
  servingForSelection,
  tierEntriesForRole,
  type AiCatalogEntry,
} from "../config/ai-catalog.config.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";
import type { AiPlatformSelection } from "./ai.service.js";
import { DbService } from "./db.service.js";
import { EntitlementService } from "./entitlement.service.js";
import { ApiError } from "./http.service.js";
import { TierService } from "./tier.service.js";

const logger = createLogger({ module: "ai-model-selection" });

/** The advisory-lock key serialising one org's model saves, and since #1181
 *  its credential writes, so a delete can't race an assignment. */
export const aiModelsLockKey = (organizationId: string): bigint =>
  crypto
    .createHash("sha256")
    .update(`organization_ai_models:${organizationId}`)
    .digest()
    .readBigInt64BE(0);

/** One role's stored value before and after a save; `null` is the default. */
export interface AiModelSelectionChange {
  role: AiModelRole;
  from: AiModelSelection | null;
  to: AiModelSelection | null;
}

/** A save's new state, and the roles whose stored value it changed. */
export interface AiModelSelectionUpdate {
  payload: OrganizationAiModelsGetResponsePayload;
  changes: AiModelSelectionChange[];
}

/** The selections a PATCH names: a role to a choice, or `null` to reset. */
export type AiModelSelectionInput = Partial<
  Record<AiModelRole, AiModelSelection | null>
>;

const toChoice = (entry: AiCatalogEntry): AiModelChoice => ({
  modelId: entry.id,
  displayName: entry.displayName,
  retiresOn: entry.deprecated?.retiresOn ?? null,
  provider: entryConnection(entry).type,
});

const sameSelection = (
  a: AiModelSelection | null,
  b: AiModelSelection | null
): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.modelId === b.modelId &&
    a.account === b.account);

export class AiModelSelectionService {
  /**
   * The models a plan lets each AI feature use on this install (#1180), for
   * the plan cards: per feature, its default and then what the plan adds,
   * as {@link tierEntriesForRole} admits them at `now`.
   */
  static tierModels(
    allowed: AllowedModels,
    now: number = Date.now()
  ): BillingTierRoleModels[] {
    return AI_MODEL_ROLES.map((role) => ({
      role,
      models: tierEntriesForRole(role, allowed, now).map(toChoice),
    }));
  }

  /**
   * The org's saved choice for `role`, with its plan's model list, for one AI
   * call; `undefined` when the role follows its default. Fails open: a read
   * that throws serves the default, with a warning, and never fails the call.
   */
  static async forCall(
    organizationId: string | undefined,
    role: AiModelRole
  ): Promise<AiPlatformSelection | undefined> {
    if (!organizationId) return undefined;
    try {
      const [rows, org] = await Promise.all([
        DbService.repository.organizationAiModels.findByOrganizationId(
          organizationId
        ),
        DbService.repository.organizations.findById(organizationId),
      ]);
      const row = rows.find((r) => r.role === role);
      if (!row) return undefined;
      // Only the platform's account can serve a call until #1181 routes an
      // org's own; serving any other row here would run it, and bill it, on
      // Portals AI's account. `describe` reports it as not_in_install.
      if (row.account !== "platform") {
        logger.warn(
          {
            event: "ai.selection_account_unsupported",
            organizationId,
            role,
            account: row.account,
          },
          "The org's model choice names an account this install can't route; serving the default"
        );
        return undefined;
      }
      const policy = await TierService.resolveTier(org ?? { tier: "" });
      return {
        modelId: row.modelId,
        allowedModels: policy.entitlements.allowedModels,
      };
    } catch (err) {
      // Fails open by design: without the plan the choice can't be checked,
      // so the call serves the default rather than an unchecked model. An
      // error, not a warning: the org's saved choice is being ignored, and
      // Settings (`describe`) answers 500 on the same failure.
      logger.error(
        { event: "ai.selection_load_failed", organizationId, role, err },
        "Couldn't load the org's model choice; serving the default"
      );
      return undefined;
    }
  }

  /** The selection a call serves: the caller's when it passed one (`null`
   *  for "follows the default"), otherwise loaded for this call. */
  static async orLoad(
    selection: AiPlatformSelection | null | undefined,
    organizationId: string | undefined,
    role: AiModelRole
  ): Promise<AiPlatformSelection | undefined> {
    if (selection !== undefined) return selection ?? undefined;
    return AiModelSelectionService.forCall(organizationId, role);
  }

  /** Every role's default, saved choice, what serves and what the plan
   *  offers, in `AI_MODEL_ROLES` order. Throws when the plan can't be
   *  resolved: Settings shows an error rather than a guess. */
  static async describe(
    organizationId: string
  ): Promise<OrganizationAiModelsGetResponsePayload> {
    const [org, rows] = await Promise.all([
      DbService.repository.organizations.findById(organizationId),
      DbService.repository.organizationAiModels.findByOrganizationId(
        organizationId
      ),
    ]);
    const policy = await TierService.resolveTier(org ?? { tier: "" });
    const allowed = policy.entitlements.allowedModels;
    const now = Date.now();
    const { catalog } = getAiConfig();

    const roles = AI_MODEL_ROLES.map((role): OrganizationAiModelRole => {
      const row = rows.find((r) => r.role === role);
      const saved: AiModelSelection | null = row
        ? { modelId: row.modelId, account: row.account }
        : null;
      const { entry, fallback } = servingForSelection(
        role,
        saved ?? undefined,
        allowed,
        now
      );
      const offered = tierEntriesForRole(role, allowed, now);
      const offeredIds = new Set(offered.map((e) => e.id));
      return {
        role,
        name: AI_MODEL_ROLE_INFO[role].name,
        description: AI_MODEL_ROLE_INFO[role].description,
        sends: AI_MODEL_ROLE_INFO[role].sends,
        default: toChoice(roleEntry(role)),
        selected: saved
          ? {
              ...saved,
              displayName:
                catalog.find((e) => e.id === saved.modelId)?.displayName ??
                null,
            }
          : null,
        effective: { ...toChoice(entry), account: "platform" },
        fallback: fallback ? { reason: fallback } : null,
        choices: offered.map(toChoice),
        excluded: entriesForRole(role, now)
          .filter((e) => !offeredIds.has(e.id))
          .map(toChoice),
      };
    });
    return { roles };
  }

  /**
   * Save `selections` all-or-nothing. Every named role is checked before
   * anything is written, in role order, and the first refusal fails the
   * request. Every choice is stored as made, the role's current default
   * included, so it stays when the operator changes the default; only
   * `null` resets a role to follow the default (#1178 review).
   */
  static async update(
    organizationId: string,
    selections: AiModelSelectionInput,
    actorId: string
  ): Promise<AiModelSelectionUpdate> {
    const named = AI_MODEL_ROLES.filter((role) => role in selections);
    const target = new Map<AiModelRole, AiModelSelection | null>();
    for (const role of named) {
      const sel = selections[role] ?? null;
      if (sel)
        await AiModelSelectionService.assertSelectable(
          organizationId,
          role,
          sel
        );
      target.set(role, sel);
    }

    const changes = await DbService.transaction(async (tx) => {
      // One save per org at a time, so each change's `from` is the value
      // the previous save left (the audit trail has no gaps).
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${aiModelsLockKey(organizationId)}::bigint)`
      );
      const repo = DbService.repository.organizationAiModels;
      const rows = await repo.findByOrganizationId(organizationId, tx);
      const out: AiModelSelectionChange[] = [];
      for (const role of named) {
        const row = rows.find((r) => r.role === role);
        const from: AiModelSelection | null = row
          ? { modelId: row.modelId, account: row.account }
          : null;
        const to = target.get(role) ?? null;
        if (sameSelection(from, to)) continue;
        if (to) await repo.upsertForRole(organizationId, role, to, actorId, tx);
        else await repo.resetRole(organizationId, role, actorId, tx);
        out.push({ role, from, to });
      }
      return out;
    });

    return {
      payload: await AiModelSelectionService.describe(organizationId),
      changes,
    };
  }

  /** Refuse a choice the install can't serve or the plan doesn't include. */
  private static async assertSelectable(
    organizationId: string,
    role: AiModelRole,
    sel: AiModelSelection
  ): Promise<void> {
    const name = AI_MODEL_ROLE_INFO[role].name;
    if (sel.account !== "platform") {
      throw new ApiError(
        400,
        ApiCode.AI_MODEL_ACCOUNT_UNSUPPORTED,
        `${name} can only use models on Portals AI's account.`,
        { role, account: sel.account }
      );
    }
    const entry = getAiConfig().catalog.find((e) => e.id === sel.modelId);
    if (
      !entry ||
      entry.byoOnly ||
      !entry.roles.includes(role) ||
      isRetired(entry, Date.now())
    ) {
      throw new ApiError(
        400,
        ApiCode.AI_MODEL_NOT_AVAILABLE,
        `"${sel.modelId}" isn't available for ${name}.`,
        { role, modelId: sel.modelId }
      );
    }
    if (
      !(await EntitlementService.modelEntitled(
        organizationId,
        role,
        sel.modelId
      ))
    ) {
      throw new ApiError(
        403,
        ApiCode.AI_MODEL_NOT_IN_PLAN,
        `Your plan doesn't include ${entry.displayName} for ${name}.`,
        { role, modelId: sel.modelId }
      );
    }
  }
}
