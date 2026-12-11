/**
 * Repository for `organization_ai_credentials` (#1181): an org's saved AI
 * provider credentials.
 *
 * The only code that encrypts or decrypts `secrets`. Each blob is bound by
 * AAD to `org:<organizationId>|credential:<id>`, so a ciphertext copied to
 * another row or org fails to decrypt rather than serving the wrong
 * tenant's key. Reads that don't make a call never decrypt for the caller:
 * `findByOrganizationId` decrypts only to tell a poison row apart, and
 * returns no secret.
 *
 * Rows are hard-deleted: a removed key must not linger, even encrypted.
 */

import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";

import type {
  AiCredentialRejection,
  AiCredentialStatus,
} from "@portalai/core/contracts";
import type { AiConnectionType, AiModelRole } from "@portalai/core/registries";

import {
  organizationAiCredentials,
  organizationAiModels,
} from "../schema/index.js";
import type {
  OrganizationAiCredentialSelect,
  OrganizationAiCredentialInsert,
} from "../schema/zod.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import {
  CredentialDecryptError,
  decryptCredentials,
  encryptCredentials,
} from "../../utils/crypto.util.js";
import type {
  AiCredentialSecrets,
  AiCredentialSettings,
} from "../../utils/ai-credential-fields.util.js";
import { createLogger } from "../../utils/logger.util.js";
import { SystemUtilities } from "../../utils/system.util.js";

const logger = createLogger({
  module: "organization-ai-credentials-repository",
});

/** A stored credential without its secret. */
export type AiCredentialRow = Omit<
  typeof organizationAiCredentials.$inferSelect,
  "secrets"
>;

/** A listed credential: a poison row reads as rejected/undecryptable. */
export type AiCredentialListRow = AiCredentialRow & { usedBy: AiModelRole[] };

/** What a create or Replace stores besides the secret. */
export interface AiCredentialWrite extends AiCredentialSettings {
  keyHint: string;
}

export interface AiCredentialCreate extends AiCredentialWrite {
  name: string;
  provider: AiConnectionType;
}

/** The AAD a credential's blob is bound to. */
export const credentialAad = (organizationId: string, id: string): string =>
  `org:${organizationId}|credential:${id}`;

function withoutSecrets(
  row: typeof organizationAiCredentials.$inferSelect
): AiCredentialRow {
  const { secrets: _secrets, ...rest } = row;
  return rest;
}

/** Decrypts a row's secret; null when it can't (a poison row). */
function readSecrets(
  row: typeof organizationAiCredentials.$inferSelect
): AiCredentialSecrets | null {
  try {
    return decryptCredentials(row.secrets, {
      aad: credentialAad(row.organizationId, row.id),
    }) as unknown as AiCredentialSecrets;
  } catch (error) {
    // Log the reason only: never the blob, never the error's message chain.
    logger.warn(
      {
        credentialId: row.id,
        organizationId: row.organizationId,
        reason:
          error instanceof CredentialDecryptError ? error.reason : "corrupt",
      },
      "organization_ai_credentials row can't be decrypted; treating it as undecryptable"
    );
    return null;
  }
}

export class OrganizationAiCredentialsRepository extends Repository<
  typeof organizationAiCredentials,
  OrganizationAiCredentialSelect,
  OrganizationAiCredentialInsert
> {
  constructor() {
    super(organizationAiCredentials);
  }

  /** The org's credentials by name, each with the roles that run on it. */
  async findByOrganizationId(
    organizationId: string,
    client: DbClient = db
  ): Promise<AiCredentialListRow[]> {
    const rows = await (client as typeof db)
      .select()
      .from(organizationAiCredentials)
      .where(
        and(
          eq(organizationAiCredentials.organizationId, organizationId),
          isNull(organizationAiCredentials.deleted)
        )
      )
      .orderBy(
        asc(organizationAiCredentials.name),
        asc(organizationAiCredentials.id)
      );
    if (rows.length === 0) return [];

    const uses = await (client as typeof db)
      .select({
        credentialId: organizationAiModels.credentialId,
        role: organizationAiModels.role,
      })
      .from(organizationAiModels)
      .where(
        and(
          eq(organizationAiModels.organizationId, organizationId),
          isNull(organizationAiModels.deleted),
          inArray(
            organizationAiModels.credentialId,
            rows.map((r) => r.id)
          )
        )
      )
      .orderBy(asc(organizationAiModels.role));
    const usedBy = new Map<string, AiModelRole[]>();
    for (const use of uses) {
      const list = usedBy.get(use.credentialId!) ?? [];
      list.push(use.role);
      usedBy.set(use.credentialId!, list);
    }

    return rows.map((row) => {
      const listed: AiCredentialListRow = {
        ...withoutSecrets(row),
        usedBy: usedBy.get(row.id) ?? [],
      };
      if (readSecrets(row) === null) {
        return {
          ...listed,
          status: "rejected" as AiCredentialStatus,
          rejectedReason: "undecryptable" as AiCredentialRejection,
        };
      }
      return listed;
    });
  }

  /** One of the org's credentials, without its secret. */
  async findOneForOrganization(
    organizationId: string,
    id: string,
    client: DbClient = db
  ): Promise<AiCredentialRow | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(organizationAiCredentials)
      .where(
        and(
          eq(organizationAiCredentials.id, id),
          eq(organizationAiCredentials.organizationId, organizationId),
          isNull(organizationAiCredentials.deleted)
        )
      );
    return row ? withoutSecrets(row) : null;
  }

  /**
   * A credential with its secret, for a model call. `secrets` is null when
   * the blob can't be decrypted (a poison row, or a blob moved from another
   * row); the caller fails closed.
   */
  async findForCall(
    organizationId: string,
    id: string,
    client: DbClient = db
  ): Promise<{
    row: AiCredentialRow;
    secrets: AiCredentialSecrets | null;
  } | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(organizationAiCredentials)
      .where(
        and(
          eq(organizationAiCredentials.id, id),
          eq(organizationAiCredentials.organizationId, organizationId),
          isNull(organizationAiCredentials.deleted)
        )
      );
    if (!row) return null;
    return { row: withoutSecrets(row), secrets: readSecrets(row) };
  }

  /** How many credentials the org holds (the per-org limit's count). */
  async countForOrganization(
    organizationId: string,
    client: DbClient = db
  ): Promise<number> {
    const [{ n }] = await (client as typeof db)
      .select({ n: sql<number>`count(*)::int` })
      .from(organizationAiCredentials)
      .where(
        and(
          eq(organizationAiCredentials.organizationId, organizationId),
          isNull(organizationAiCredentials.deleted)
        )
      );
    return n;
  }

  /** Stores a new credential. The id is generated first so the AAD can
   *  name it. */
  async createWithSecrets(
    organizationId: string,
    input: AiCredentialCreate,
    secrets: AiCredentialSecrets,
    actorId: string,
    client: DbClient = db
  ): Promise<AiCredentialRow> {
    const id = SystemUtilities.id.v4.generate();
    const [row] = await (client as typeof db)
      .insert(organizationAiCredentials)
      .values({
        id,
        created: Date.now(),
        createdBy: actorId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
        organizationId,
        name: input.name,
        provider: input.provider,
        region: input.region,
        resourceName: input.resourceName,
        location: input.location,
        project: input.project,
        keyHint: input.keyHint,
        secrets: encryptCredentials(
          secrets as unknown as Record<string, unknown>,
          { aad: credentialAad(organizationId, id) }
        ),
        version: 1,
        status: "active",
        rejectedReason: null,
        rejectedAt: null,
      })
      .returning();
    return withoutSecrets(row!);
  }

  /** Replaces the secret and settings: the version goes up and any
   *  rejection clears. Returns null when the credential isn't the org's. */
  async replaceSecrets(
    organizationId: string,
    id: string,
    secrets: AiCredentialSecrets,
    fields: AiCredentialWrite,
    actorId: string,
    client: DbClient = db
  ): Promise<AiCredentialRow | null> {
    const current = await this.findOneForOrganization(
      organizationId,
      id,
      client
    );
    if (!current) return null;
    const [row] = await (client as typeof db)
      .update(organizationAiCredentials)
      .set({
        region: fields.region,
        resourceName: fields.resourceName,
        location: fields.location,
        project: fields.project,
        keyHint: fields.keyHint,
        secrets: encryptCredentials(
          secrets as unknown as Record<string, unknown>,
          { aad: credentialAad(organizationId, id) }
        ),
        version: current.version + 1,
        status: "active",
        rejectedReason: null,
        rejectedAt: null,
        updated: Date.now(),
        updatedBy: actorId,
      })
      .where(
        and(
          eq(organizationAiCredentials.id, id),
          eq(organizationAiCredentials.organizationId, organizationId),
          eq(organizationAiCredentials.version, current.version)
        )
      )
      .returning();
    return row ? withoutSecrets(row) : null;
  }

  /**
   * Marks a credential rejected after a provider refused it. Only when the
   * stored version still matches the one the call used, so a rejection that
   * lands after a Replace doesn't pause the new key.
   */
  async markRejected(
    organizationId: string,
    id: string,
    version: number,
    reason: AiCredentialRejection,
    client: DbClient = db
  ): Promise<void> {
    await (client as typeof db)
      .update(organizationAiCredentials)
      .set({
        status: "rejected",
        rejectedReason: reason,
        rejectedAt: Date.now(),
      })
      .where(
        and(
          eq(organizationAiCredentials.id, id),
          eq(organizationAiCredentials.organizationId, organizationId),
          eq(organizationAiCredentials.version, version)
        )
      );
  }

  /**
   * Hard-deletes a credential. Soft-deleted selections still naming it go
   * first (they never run), so the FK doesn't block. The caller refuses a
   * credential a live selection uses.
   */
  async hardDeleteForOrg(
    organizationId: string,
    id: string,
    client: DbClient = db
  ): Promise<boolean> {
    await (client as typeof db)
      .delete(organizationAiModels)
      .where(
        and(
          eq(organizationAiModels.organizationId, organizationId),
          eq(organizationAiModels.credentialId, id),
          isNotNull(organizationAiModels.deleted)
        )
      );
    const deleted = await (client as typeof db)
      .delete(organizationAiCredentials)
      .where(
        and(
          eq(organizationAiCredentials.id, id),
          eq(organizationAiCredentials.organizationId, organizationId)
        )
      )
      .returning({ id: organizationAiCredentials.id });
    return deleted.length > 0;
  }
}

export const organizationAiCredentialsRepo =
  new OrganizationAiCredentialsRepository();
