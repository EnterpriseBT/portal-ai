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

import {
  AI_CREDENTIAL_REJECTION_COPY,
  type AiCredentialRejection,
} from "@portalai/core/contracts";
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
  AI_PROVIDER_NAMES,
  type AiConnectionType,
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
  type AiConfig,
  type OrgAccountContext,
} from "../config/ai-catalog.config.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";
import type { AiCredentialRow } from "../db/repositories/organization-ai-credentials.repository.js";
import type { AiCredentialSecrets } from "../utils/ai-credential-fields.util.js";
import {
  AiCredentialTestError,
  AiCredentialTestService,
} from "./ai-credential-test.service.js";
import type { LoadedCredential } from "./ai-providers/org-client-cache.js";
import {
  AiCallError,
  type AiOrgSelection,
  type AiSelection,
} from "./ai.service.js";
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
    a.account === b.account &&
    a.credentialId === b.credentialId);

/** A stored row as the selection it saves. */
const savedSelection = (row: {
  modelId: string;
  account: AiModelSelection["account"];
  credentialId: string | null;
}): AiModelSelection =>
  row.account === "org" && row.credentialId
    ? { modelId: row.modelId, account: "org", credentialId: row.credentialId }
    : { modelId: row.modelId, account: row.account };

/** A credential row and its decrypted secrets, as a call runs on them. */
const loadedCredential = (
  row: AiCredentialRow,
  secrets: AiCredentialSecrets
): LoadedCredential & {
  status: AiCredentialRow["status"];
  rejectedReason: AiCredentialRow["rejectedReason"];
} => ({
  id: row.id,
  version: row.version,
  name: row.name,
  provider: row.provider,
  region: row.region,
  resourceName: row.resourceName,
  location: row.location,
  project: row.project,
  secrets,
  status: row.status,
  rejectedReason: row.rejectedReason,
});

export class AiModelSelectionService {
  /**
   * The providers an org may run on its own accounts: none without the
   * plan's entitlement or with the install's policy off (#1181). Settings,
   * credential use and the public pricing page (#1183) all ask here.
   */
  static ownProviders(
    byoEntitled: boolean,
    config: AiConfig = getAiConfig()
  ): AiConnectionType[] {
    return byoEntitled && config.byoPolicy.enabled
      ? [...config.byoPolicy.connectionTypes]
      : [];
  }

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
  ): Promise<AiSelection | undefined> {
    if (!organizationId) return undefined;
    let row;
    let org;
    try {
      const [rows, found] = await Promise.all([
        DbService.repository.organizationAiModels.findByOrganizationId(
          organizationId
        ),
        DbService.repository.organizations.findById(organizationId),
      ]);
      row = rows.find((r) => r.role === role);
      org = found;
    } catch (err) {
      // Fails open by design: without the org's rows the call serves the
      // default rather than an unchecked model. An error, not a warning:
      // the org's saved choice is being ignored, and Settings (`describe`)
      // answers 500 on the same failure.
      logger.error(
        { event: "ai.selection_load_failed", organizationId, role, err },
        "Couldn't load the org's model choice; serving the default"
      );
      return undefined;
    }
    if (!row) return undefined;
    if (row.account === "org") {
      return AiModelSelectionService.forOrgCall(organizationId, role, row);
    }
    try {
      const policy = await TierService.resolveTier(org ?? { tier: "" });
      return {
        account: "platform",
        modelId: row.modelId,
        allowedModels: policy.entitlements.allowedModels,
      };
    } catch (err) {
      // Without the plan the choice can't be checked, so the call serves
      // the default rather than an unchecked model.
      logger.error(
        { event: "ai.selection_load_failed", organizationId, role, err },
        "Couldn't load the org's model choice; serving the default"
      );
      return undefined;
    }
  }

  /** An org-account row with its credential, plan and the install's
   *  policy (#1181). A failed read throws: an org account never serves
   *  the platform's instead. */
  private static async forOrgCall(
    organizationId: string,
    role: AiModelRole,
    row: { modelId: string; credentialId: string | null }
  ): Promise<AiOrgSelection> {
    try {
      const [found, byoEntitled] = await Promise.all([
        row.credentialId
          ? DbService.repository.organizationAiCredentials.findForCall(
              organizationId,
              row.credentialId
            )
          : Promise.resolve(null),
        EntitlementService.byoModelCredentialsEntitled(organizationId),
      ]);
      return {
        account: "org",
        modelId: row.modelId,
        credential:
          found && found.secrets
            ? loadedCredential(found.row, found.secrets)
            : null,
        // A row whose key can't be decrypted here: the call fails closed
        // saying so, not as a removed account.
        ...(found && !found.secrets
          ? {
              unreadableCredential: {
                id: found.row.id,
                provider: found.row.provider,
              },
            }
          : {}),
        byoEntitled,
        byoPolicy: getAiConfig().byoPolicy,
      };
    } catch (err) {
      logger.error(
        { event: "ai.org_credential_load_failed", organizationId, role, err },
        "Couldn't load the org's own AI provider account; the call fails"
      );
      throw new AiCallError(role, "org_credential_unavailable", {
        cause: err,
      });
    }
  }

  /** Whose account `role` runs on for the org (#1181): "org" when its saved
   *  choice is on the org's own account. Billing reads it; a failed read
   *  answers "platform", so the platform's limits apply. */
  static async accountFor(
    organizationId: string | undefined,
    role: AiModelRole
  ): Promise<"platform" | "org"> {
    if (!organizationId) return "platform";
    try {
      const rows =
        await DbService.repository.organizationAiModels.findByOrganizationId(
          organizationId
        );
      return rows.find((r) => r.role === role)?.account === "org"
        ? "org"
        : "platform";
    } catch (err) {
      logger.warn(
        { event: "ai.account_load_failed", organizationId, role, err },
        "Couldn't read whose account the role runs on; applying the platform's rules"
      );
      return "platform";
    }
  }

  /** Marks the org's credential rejected after a provider refused it
   *  (#1181). Best-effort and never awaited by the call: a stale version
   *  (the key was replaced meanwhile) changes nothing. */
  static markCredentialRejected(
    organizationId: string,
    credential: Pick<LoadedCredential, "id" | "version">,
    reason: AiCredentialRejection
  ): void {
    void DbService.repository.organizationAiCredentials
      .markRejected(organizationId, credential.id, credential.version, reason)
      .catch((err: unknown) =>
        logger.warn(
          {
            event: "ai.credential_mark_failed",
            organizationId,
            credentialId: credential.id,
            err,
          },
          "Couldn't mark the org's AI provider key rejected"
        )
      );
  }

  /** The selection a call serves: the caller's when it passed one (`null`
   *  for "follows the default"), otherwise loaded for this call. */
  static async orLoad(
    selection: AiSelection | null | undefined,
    organizationId: string | undefined,
    role: AiModelRole
  ): Promise<AiSelection | undefined> {
    if (selection !== undefined) return selection ?? undefined;
    return AiModelSelectionService.forCall(organizationId, role);
  }

  /** Every role's default, saved choice, what serves and what the plan
   *  offers, in `AI_MODEL_ROLES` order. Throws when the plan can't be
   *  resolved: Settings shows an error rather than a guess. */
  static async describe(
    organizationId: string
  ): Promise<OrganizationAiModelsGetResponsePayload> {
    const [org, rows, credentials, byoEntitled] = await Promise.all([
      DbService.repository.organizations.findById(organizationId),
      DbService.repository.organizationAiModels.findByOrganizationId(
        organizationId
      ),
      DbService.repository.organizationAiCredentials.findByOrganizationId(
        organizationId
      ),
      EntitlementService.byoModelCredentialsEntitled(organizationId),
    ]);
    const policy = await TierService.resolveTier(org ?? { tier: "" });
    const allowed = policy.entitlements.allowedModels;
    const now = Date.now();
    const config = getAiConfig();
    const { catalog } = config;
    const providers = AiModelSelectionService.ownProviders(byoEntitled, config);

    const roles = AI_MODEL_ROLES.map((role): OrganizationAiModelRole => {
      const row = rows.find((r) => r.role === role);
      const saved = row ? savedSelection(row) : null;
      const credential =
        saved?.account === "org"
          ? (credentials.find((c) => c.id === saved.credentialId) ?? null)
          : null;
      const orgContext: OrgAccountContext = {
        byoPolicy: config.byoPolicy,
        byoEntitled,
        credential: credential
          ? {
              id: credential.id,
              provider: credential.provider,
              status: credential.status,
              rejectedReason: credential.rejectedReason,
            }
          : null,
      };
      const { entry, fallback, accountProblem } = servingForSelection(
        role,
        saved ?? undefined,
        allowed,
        now,
        config,
        orgContext
      );
      const offered = tierEntriesForRole(role, allowed, now);
      const offeredIds = new Set(offered.map((e) => e.id));
      const account =
        saved?.account === "org"
          ? {
              account: "org" as const,
              credentialId: saved.credentialId ?? null,
              accountName: credential?.name ?? null,
            }
          : {
              account: "platform" as const,
              credentialId: null,
              accountName: null,
            };
      return {
        role,
        name: AI_MODEL_ROLE_INFO[role].name,
        description: AI_MODEL_ROLE_INFO[role].description,
        sends: AI_MODEL_ROLE_INFO[role].sends,
        default: toChoice(roleEntry(role)),
        selected: saved
          ? {
              modelId: saved.modelId,
              ...account,
              displayName:
                catalog.find((e) => e.id === saved.modelId)?.displayName ??
                null,
            }
          : null,
        effective: { ...toChoice(entry), ...account },
        fallback: fallback
          ? { reason: fallback, ...(accountProblem ? { accountProblem } : {}) }
          : null,
        choices: offered.map(toChoice),
        excluded: entriesForRole(role, now)
          .filter((e) => !offeredIds.has(e.id))
          .map(toChoice),
        orgChoices: catalog
          .filter(
            (e) =>
              e.roles.includes(role) &&
              !isRetired(e, now) &&
              providers.includes(entryConnection(e).type)
          )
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
    // The key each org-account target was checked against: a remove or a
    // replace can land while the tests run, outside the lock.
    const credentials = DbService.repository.organizationAiCredentials;
    const checkedVersions = new Map<string, number>();
    for (const sel of target.values()) {
      if (sel?.account !== "org" || !sel.credentialId) continue;
      const row = await credentials.findOneForOrganization(
        organizationId,
        sel.credentialId
      );
      if (row) checkedVersions.set(sel.credentialId, row.version);
    }
    await AiModelSelectionService.testMovedOrgRoles(organizationId, target);

    const changes = await DbService.transaction(async (tx) => {
      // One save per org at a time, so each change's `from` is the value
      // the previous save left (the audit trail has no gaps). A credential
      // remove or replace takes the same lock.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${aiModelsLockKey(organizationId)}::bigint)`
      );
      for (const [credentialId, version] of checkedVersions) {
        const now = await credentials.findOneForOrganization(
          organizationId,
          credentialId,
          tx
        );
        if (!now) {
          throw new ApiError(
            404,
            ApiCode.AI_CREDENTIAL_NOT_FOUND,
            "That provider account was removed while its key was being checked.",
            { credentialId }
          );
        }
        if (now.version !== version) {
          throw new ApiError(
            409,
            ApiCode.AI_CREDENTIAL_CHANGED,
            "That provider account's key was replaced while it was being checked. Try again.",
            { credentialId }
          );
        }
      }
      const repo = DbService.repository.organizationAiModels;
      const rows = await repo.findByOrganizationId(organizationId, tx);
      const out: AiModelSelectionChange[] = [];
      for (const role of named) {
        const row = rows.find((r) => r.role === role);
        const from: AiModelSelection | null = row ? savedSelection(row) : null;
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
    if (sel.account === "org") {
      return AiModelSelectionService.assertOrgSelectable(
        organizationId,
        role,
        sel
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

  /** Whether a save names the org's own account, or replaces a role saved
   *  on it (#1181): such a save also needs `ai_credential.manage`. */
  static async touchesOrgAccount(
    organizationId: string,
    selections: AiModelSelectionInput
  ): Promise<boolean> {
    const named = AI_MODEL_ROLES.filter((role) => role in selections);
    if (named.some((role) => selections[role]?.account === "org")) return true;
    const rows =
      await DbService.repository.organizationAiModels.findByOrganizationId(
        organizationId
      );
    return rows.some(
      (r) => r.account === "org" && named.includes(r.role as AiModelRole)
    );
  }

  /** Refuse an org-account choice the org can't make (#1181): its
   *  credential, plan, the install's policy, the model, and a key the
   *  provider hasn't refused. */
  private static async assertOrgSelectable(
    organizationId: string,
    role: AiModelRole,
    sel: AiModelSelection
  ): Promise<void> {
    const name = AI_MODEL_ROLE_INFO[role].name;
    const credential = sel.credentialId
      ? await DbService.repository.organizationAiCredentials.findOneForOrganization(
          organizationId,
          sel.credentialId
        )
      : null;
    if (!credential) {
      throw new ApiError(
        404,
        ApiCode.AI_CREDENTIAL_NOT_FOUND,
        "That provider account doesn't exist.",
        { role, credentialId: sel.credentialId }
      );
    }
    const config = getAiConfig();
    const byoEntitled =
      await EntitlementService.byoModelCredentialsEntitled(organizationId);
    if (!byoEntitled) {
      throw new ApiError(
        403,
        ApiCode.AI_CREDENTIAL_NOT_ENTITLED,
        "Your plan doesn't include using your own AI provider accounts.",
        { role }
      );
    }
    if (
      !AiModelSelectionService.ownProviders(byoEntitled, config).includes(
        credential.provider
      )
    ) {
      throw new ApiError(
        403,
        ApiCode.AI_CREDENTIAL_PROVIDER_NOT_ALLOWED,
        `This installation doesn't allow your own ${AI_PROVIDER_NAMES[credential.provider]} accounts.`,
        { role, provider: credential.provider }
      );
    }
    const entry = config.catalog.find((e) => e.id === sel.modelId);
    if (
      !entry ||
      !entry.roles.includes(role) ||
      isRetired(entry, Date.now()) ||
      entryConnection(entry, config).type !== credential.provider
    ) {
      throw new ApiError(
        400,
        ApiCode.AI_MODEL_NOT_AVAILABLE,
        `"${sel.modelId}" isn't available for ${name} on this account.`,
        { role, modelId: sel.modelId }
      );
    }
    if (credential.status === "rejected") {
      const cause = credential.rejectedReason ?? "invalid_key";
      throw new ApiError(
        409,
        ApiCode.AI_CREDENTIAL_TEST_FAILED,
        AI_CREDENTIAL_REJECTION_COPY[cause],
        { role, cause }
      );
    }
  }

  /** Each role moving onto (or to another model on) an org account runs
   *  the capability check on its key before anything is written (#1181).
   *  All or nothing: the first failure refuses the whole save. */
  private static async testMovedOrgRoles(
    organizationId: string,
    target: Map<AiModelRole, AiModelSelection | null>
  ): Promise<void> {
    const moved = [...target].filter(
      (pair): pair is [AiModelRole, AiModelSelection] =>
        pair[1]?.account === "org"
    );
    if (moved.length === 0) return;
    const rows =
      await DbService.repository.organizationAiModels.findByOrganizationId(
        organizationId
      );
    const config = getAiConfig();
    for (const [role, sel] of moved) {
      const row = rows.find((r) => r.role === role);
      if (row && sameSelection(savedSelection(row), sel)) continue;
      const found =
        await DbService.repository.organizationAiCredentials.findForCall(
          organizationId,
          sel.credentialId!
        );
      if (!found?.secrets) {
        throw new ApiError(
          409,
          ApiCode.AI_CREDENTIAL_TEST_FAILED,
          AI_CREDENTIAL_REJECTION_COPY.undecryptable,
          { role, cause: "undecryptable" }
        );
      }
      const { status: _status, ...credential } = loadedCredential(
        found.row,
        found.secrets
      );
      const entry = config.catalog.find((e) => e.id === sel.modelId)!;
      try {
        await AiCredentialTestService.testRole(
          organizationId,
          role,
          entry,
          credential
        );
      } catch (err) {
        if (!(err instanceof AiCredentialTestError)) throw err;
        throw new ApiError(
          422,
          ApiCode.AI_CREDENTIAL_TEST_FAILED,
          AI_CREDENTIAL_REJECTION_COPY[err.rejection],
          { cause: err.rejection, role, modelId: sel.modelId }
        );
      }
    }
  }
}
