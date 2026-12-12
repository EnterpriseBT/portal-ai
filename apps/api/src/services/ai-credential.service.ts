/**
 * An org's saved AI provider credentials (#1181): list, save, replace and
 * delete, behind `/api/organization/ai-credentials`.
 *
 * Saving needs the plan's `byoModelCredentials` and the install's BYO
 * policy for the provider; listing and deleting don't, so an org that
 * downgrades can still see and remove its keys. A key is tested against the
 * provider before it's stored (and on Replace, against each feature already
 * running on it). Tests run outside the transaction; the write then takes
 * the org's AI settings lock and re-reads, so a concurrent Replace, delete
 * or role assignment can't interleave.
 */

import { sql } from "drizzle-orm";

import {
  AI_CREDENTIAL_LIMIT,
  AI_CREDENTIAL_REJECTION_COPY,
  type AiCredential,
  type AiCredentialCreateBody,
  type AiCredentialReplaceBody,
  type AiCredentialsListResponsePayload,
} from "@portalai/core/contracts";
import {
  AI_PROVIDER_NAMES,
  type AiConnectionType,
  type AiModelRole,
} from "@portalai/core/registries";

import { getAiConfig } from "../config/ai-catalog.config.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import type {
  AiCredentialListRow,
  AiCredentialRow,
} from "../db/repositories/organization-ai-credentials.repository.js";
import {
  AiCredentialFieldsError,
  credentialFieldsFromBody,
} from "../utils/ai-credential-fields.util.js";
import { createLogger } from "../utils/logger.util.js";
import {
  AiCredentialTestError,
  AiCredentialTestService,
} from "./ai-credential-test.service.js";
import { aiModelsLockKey } from "./ai-model-selection.service.js";
import {
  OrgClientCache,
  type LoadedCredential,
} from "./ai-providers/org-client-cache.js";
import { environment } from "../environment.js";
import { DbService } from "./db.service.js";
import { EntitlementService } from "./entitlement.service.js";
import { ApiError } from "./http.service.js";

const logger = createLogger({ module: "ai-credential" });

/** Lowercased, trimmed, inner whitespace collapsed: how names are compared
 *  against the reserved ones. */
const normalizeName = (name: string): string =>
  name.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The names an AI result's platform account is shown by (the web's
 * `aiAccountName`): "Portals AI" on the hosted service, and on a residency
 * install the name its operator set or, with none, its default. An org's
 * own account can't take one, or an answer billed to the org would carry
 * the platform's label (#1181 adversarial A2).
 */
export function reservedAccountNames(): string[] {
  const names = ["Portals AI"];
  const install = environment.AI_PLATFORM_ACCOUNT_NAME?.trim();
  if (install) names.push(install);
  else if (environment.DEPLOY_MODE === "residency")
    names.push("your organization's install");
  return names;
}

/** Postgres's unique-violation code: a name taken by a concurrent save. */
const UNIQUE_VIOLATION = "23505";

function toResponse(row: AiCredentialRow, usedBy: AiModelRole[]): AiCredential {
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    region: row.region,
    resourceName: row.resourceName,
    location: row.location,
    project: row.project,
    keyHint: row.keyHint,
    status: row.status,
    rejectedReason: row.rejectedReason,
    rejectedAt: row.rejectedAt,
    usedBy,
    created: row.created,
    updated: row.updated,
  };
}

function testFailed(
  err: AiCredentialTestError,
  role?: AiModelRole,
  modelId?: string
): ApiError {
  return new ApiError(
    422,
    ApiCode.AI_CREDENTIAL_TEST_FAILED,
    AI_CREDENTIAL_REJECTION_COPY[err.rejection],
    { cause: err.rejection, ...(role ? { role, modelId } : {}) }
  );
}

function fieldsOrThrow(body: AiCredentialCreateBody | AiCredentialReplaceBody) {
  try {
    return credentialFieldsFromBody(body);
  } catch (err) {
    if (err instanceof AiCredentialFieldsError) {
      throw new ApiError(
        400,
        ApiCode.AI_CREDENTIAL_INVALID_PAYLOAD,
        err.message
      );
    }
    throw err;
  }
}

const notFound = () =>
  new ApiError(
    404,
    ApiCode.AI_CREDENTIAL_NOT_FOUND,
    "Provider account not found"
  );

/** Whether a unique violation (a concurrent save of the same name). */
const isUniqueViolation = (err: unknown): boolean =>
  (err as { code?: unknown })?.code === UNIQUE_VIOLATION ||
  (err as { cause?: { code?: unknown } })?.cause?.code === UNIQUE_VIOLATION;

export class AiCredentialService {
  /** The providers the org may save a credential for: the install's BYO
   *  policy, when the plan includes own accounts. */
  static async allowedProviders(
    organizationId: string
  ): Promise<{ entitled: boolean; providers: AiConnectionType[] }> {
    const entitled =
      await EntitlementService.byoModelCredentialsEntitled(organizationId);
    const { byoPolicy } = getAiConfig();
    return {
      entitled,
      providers:
        entitled && byoPolicy.enabled ? [...byoPolicy.connectionTypes] : [],
    };
  }

  /** Throws unless the org may save a credential for `provider`. */
  static async assertMaySave(
    organizationId: string,
    provider: AiConnectionType
  ): Promise<void> {
    const { entitled, providers } =
      await AiCredentialService.allowedProviders(organizationId);
    if (!entitled) {
      throw new ApiError(
        403,
        ApiCode.AI_CREDENTIAL_NOT_ENTITLED,
        "Your plan doesn't include using your own AI provider accounts."
      );
    }
    if (!providers.includes(provider)) {
      throw new ApiError(
        403,
        ApiCode.AI_CREDENTIAL_PROVIDER_NOT_ALLOWED,
        `This installation doesn't allow your own ${AI_PROVIDER_NAMES[provider]} account.`
      );
    }
  }

  static async list(
    organizationId: string
  ): Promise<AiCredentialsListResponsePayload> {
    const [rows, allowed] = await Promise.all([
      DbService.repository.organizationAiCredentials.findByOrganizationId(
        organizationId
      ),
      AiCredentialService.allowedProviders(organizationId),
    ]);
    return {
      credentials: rows.map((r: AiCredentialListRow) =>
        toResponse(r, r.usedBy)
      ),
      ...allowed,
    };
  }

  static async create(
    organizationId: string,
    body: AiCredentialCreateBody,
    actorId: string
  ): Promise<AiCredential> {
    const repo = DbService.repository.organizationAiCredentials;
    await AiCredentialService.assertMaySave(organizationId, body.provider);
    const reserved = reservedAccountNames().find(
      (r) => normalizeName(r) === normalizeName(body.name)
    );
    if (reserved) {
      throw new ApiError(
        409,
        ApiCode.AI_CREDENTIAL_NAME_RESERVED,
        `"${reserved}" is the name of the AI account this service provides, so answers on your organization's account couldn't be told apart from it. Choose another name.`
      );
    }
    const assertRoom = async (
      client?: Parameters<typeof repo.countForOrganization>[1]
    ) => {
      if (
        (await repo.countForOrganization(organizationId, client)) >=
        AI_CREDENTIAL_LIMIT
      ) {
        throw new ApiError(
          409,
          ApiCode.AI_CREDENTIAL_LIMIT_REACHED,
          `An organization can save up to ${AI_CREDENTIAL_LIMIT} provider accounts.`
        );
      }
    };
    const nameTaken = () =>
      new ApiError(
        409,
        ApiCode.AI_CREDENTIAL_NAME_TAKEN,
        `Another provider account is already called "${body.name}".`
      );
    const assertNameFree = async (
      client?: Parameters<typeof repo.findByOrganizationId>[1]
    ) => {
      const existing = await repo.findByOrganizationId(organizationId, client);
      if (existing.some((c) => c.name === body.name)) throw nameTaken();
    };
    await assertRoom();
    await assertNameFree();

    const fields = fieldsOrThrow(body);
    try {
      await AiCredentialTestService.testKey(
        organizationId,
        body.provider,
        fields.settings,
        fields.secrets
      );
    } catch (err) {
      if (err instanceof AiCredentialTestError) throw testFailed(err);
      throw err;
    }

    try {
      const row = await DbService.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(${aiModelsLockKey(organizationId)}::bigint)`
        );
        await assertRoom(tx);
        await assertNameFree(tx);
        return repo.createWithSecrets(
          organizationId,
          {
            name: body.name,
            provider: body.provider,
            ...fields.settings,
            keyHint: fields.keyHint,
          },
          fields.secrets,
          actorId,
          tx
        );
      });
      logger.info(
        { organizationId, credentialId: row.id, provider: row.provider },
        "Saved an AI provider credential"
      );
      return toResponse(row, []);
    } catch (err) {
      if (isUniqueViolation(err)) throw nameTaken();
      throw err;
    }
  }

  static async replace(
    organizationId: string,
    id: string,
    body: AiCredentialReplaceBody,
    actorId: string
  ): Promise<AiCredential> {
    const repo = DbService.repository.organizationAiCredentials;
    const current = await repo.findOneForOrganization(organizationId, id);
    if (!current) throw notFound();
    if (body.provider !== current.provider) {
      throw new ApiError(
        400,
        ApiCode.AI_CREDENTIAL_INVALID_PAYLOAD,
        `This account is for ${AI_PROVIDER_NAMES[current.provider]}. To use another provider, add a new account.`
      );
    }
    await AiCredentialService.assertMaySave(organizationId, current.provider);

    const fields = fieldsOrThrow(body);
    const usedBy = await AiCredentialService.rolesUsing(organizationId, id);
    try {
      await AiCredentialTestService.testKey(
        organizationId,
        current.provider,
        fields.settings,
        fields.secrets
      );
    } catch (err) {
      if (err instanceof AiCredentialTestError) throw testFailed(err);
      throw err;
    }
    // The new key may sit on another account: each feature already running
    // on the credential must still run on it.
    const candidate: LoadedCredential = {
      id,
      version: current.version + 1,
      name: current.name,
      provider: current.provider,
      ...fields.settings,
      secrets: fields.secrets,
    };
    const config = getAiConfig();
    for (const { role, modelId } of usedBy) {
      const entry = config.catalog.find((e) => e.id === modelId);
      // A selection whose model left the catalog resolves on its own rules
      // at call time; there is nothing to test here.
      if (!entry) continue;
      try {
        await AiCredentialTestService.testRole(
          organizationId,
          role,
          entry,
          candidate
        );
      } catch (err) {
        if (err instanceof AiCredentialTestError) {
          throw testFailed(err, role, modelId);
        }
        throw err;
      }
    }

    const row = await DbService.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${aiModelsLockKey(organizationId)}::bigint)`
      );
      const now = await repo.findOneForOrganization(organizationId, id, tx);
      if (!now) throw notFound();
      // A feature moved onto (or off) the account during the tests was
      // never checked against the new key.
      const usedNow = await AiCredentialService.rolesUsing(
        organizationId,
        id,
        tx
      );
      const key = (u: { role: string; modelId: string }) =>
        `${u.role}:${u.modelId}`;
      const sameUse =
        usedNow.length === usedBy.length &&
        usedNow.map(key).sort().join() === usedBy.map(key).sort().join();
      if (now.version !== current.version || !sameUse) {
        throw new ApiError(
          409,
          ApiCode.AI_CREDENTIAL_CHANGED,
          "This provider account changed while its key was being tested. Try again."
        );
      }
      const replaced = await repo.replaceSecrets(
        organizationId,
        id,
        fields.secrets,
        { ...fields.settings, keyHint: fields.keyHint },
        actorId,
        tx
      );
      if (!replaced) {
        throw new ApiError(
          409,
          ApiCode.AI_CREDENTIAL_CHANGED,
          "This provider account changed while its key was being tested. Try again."
        );
      }
      return replaced;
    });
    OrgClientCache.evict(id);
    logger.info(
      { organizationId, credentialId: id, version: row.version },
      "Replaced an AI provider credential's key"
    );
    return toResponse(
      row,
      usedBy.map((u) => u.role)
    );
  }

  /** Deletes a credential no feature runs on. Returns what was deleted,
   *  for the audit entry. */
  static async remove(
    organizationId: string,
    id: string
  ): Promise<AiCredentialRow> {
    const repo = DbService.repository.organizationAiCredentials;
    const row = await DbService.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${aiModelsLockKey(organizationId)}::bigint)`
      );
      const current = await repo.findOneForOrganization(organizationId, id, tx);
      if (!current) throw notFound();
      const roles = (
        await AiCredentialService.rolesUsing(organizationId, id, tx)
      ).map((u) => u.role);
      if (roles.length > 0) {
        throw new ApiError(
          409,
          ApiCode.AI_CREDENTIAL_IN_USE,
          "AI features run on this provider account. Move them to another account first.",
          { roles }
        );
      }
      await repo.hardDeleteForOrg(organizationId, id, tx);
      return current;
    });
    OrgClientCache.evict(id);
    logger.info(
      { organizationId, credentialId: id },
      "Deleted an AI provider credential"
    );
    return row;
  }

  /** The live selections running on a credential. */
  static async rolesUsing(
    organizationId: string,
    credentialId: string,
    client?: Parameters<
      typeof DbService.repository.organizationAiModels.findByOrganizationId
    >[1]
  ): Promise<Array<{ role: AiModelRole; modelId: string }>> {
    const rows =
      await DbService.repository.organizationAiModels.findByOrganizationId(
        organizationId,
        client
      );
    return rows
      .filter((r) => r.credentialId === credentialId)
      .map((r) => ({ role: r.role, modelId: r.modelId }));
  }
}
