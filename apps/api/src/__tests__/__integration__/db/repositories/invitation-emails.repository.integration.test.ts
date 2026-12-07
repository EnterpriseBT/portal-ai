/**
 * Integration tests for InvitationEmailsRepository (#1184): the rolling-window
 * count behind the per-org email limit, the latest send per invitation that
 * Members shows, and the upgrade-only bounce update.
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { InvitationEmailsRepository } from "../../../../db/repositories/invitation-emails.repository.js";
import { InvitationsRepository } from "../../../../db/repositories/invitations.repository.js";
import type { DbClient } from "../../../../db/repositories/base.repository.js";
import type {
  InvitationEmailInsert,
  InvitationInsert,
} from "../../../../db/schema/zod.js";
import * as schema from "../../../../db/schema/index.js";
import {
  generateId,
  createUser,
  createOrganization,
  teardownOrg,
} from "../../utils/application.util.js";

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

describe("InvitationEmailsRepository Integration Tests", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let repo: InvitationEmailsRepository;
  let orgId: string;
  let otherOrgId: string;
  let ownerId: string;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
    repo = new InvitationEmailsRepository();

    const client = db as ReturnType<typeof drizzle>;
    await teardownOrg(client);

    const user = createUser(`auth0|${generateId()}`);
    await client.insert(schema.users).values(user as never);
    ownerId = user.id;
    const org = createOrganization(user.id);
    await client.insert(schema.organizations).values(org as never);
    orgId = org.id;
    const other = createOrganization(user.id);
    await client.insert(schema.organizations).values(other as never);
    otherOrgId = other.id;
  });

  afterEach(async () => {
    await teardownOrg(db as ReturnType<typeof drizzle>);
    await connection.end();
  });

  async function invitation(org = orgId): Promise<string> {
    const row: InvitationInsert = {
      id: generateId(),
      created: NOW,
      createdBy: ownerId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: org,
      email: `invitee-${generateId()}@example.com`,
      role: "member",
      tokenHash: `hash-${generateId()}`,
      status: "pending",
      expiresAt: NOW + 7 * 24 * HOUR,
      invitedByUserId: ownerId,
      acceptedByUserId: null,
      acceptedAt: null,
    };
    await new InvitationsRepository().create(row, db);
    return row.id;
  }

  function send(
    invitationId: string,
    overrides: Partial<InvitationEmailInsert> = {}
  ): InvitationEmailInsert {
    return {
      id: generateId(),
      created: NOW,
      createdBy: ownerId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      organizationId: orgId,
      invitationId,
      provider: "ses",
      status: "sent",
      providerMessageId: null,
      errorCode: null,
      statusAt: NOW,
      ...overrides,
    };
  }

  it("countSince / oldestSince count the org's sends in the window, failed ones included", async () => {
    const inv = await invitation();
    const otherInv = await invitation(otherOrgId);
    await repo.createMany(
      [
        send(inv, { created: NOW - 25 * HOUR }), // outside the window
        send(inv, { created: NOW - 23 * HOUR }),
        send(inv, {
          created: NOW - HOUR,
          status: "failed",
          errorCode: "timeout",
        }),
        send(inv, { created: NOW - 2 * HOUR, deleted: NOW }), // tombstoned
        send(otherInv, { organizationId: otherOrgId, created: NOW }),
      ],
      db
    );

    const since = NOW - 24 * HOUR;
    expect(await repo.countSince(orgId, since, db)).toBe(2);
    expect(await repo.oldestSince(orgId, since, db)).toBe(NOW - 23 * HOUR);
    expect(await repo.oldestSince(orgId, NOW + 1, db)).toBeNull();
  });

  it("latestByInvitationIds returns the newest send per invitation", async () => {
    const a = await invitation();
    const b = await invitation();
    const never = await invitation();
    const newestA = send(a, {
      created: NOW,
      status: "failed",
      errorCode: "rejected",
    });
    const newestB = send(b, { created: NOW - HOUR });
    await repo.createMany(
      [send(a, { created: NOW - HOUR }), newestA, newestB],
      db
    );

    const latest = await repo.latestByInvitationIds([a, b, never], db);
    expect(latest.get(a)?.id).toBe(newestA.id);
    expect(latest.get(a)?.status).toBe("failed");
    expect(latest.get(b)?.id).toBe(newestB.id);
    expect(latest.has(never)).toBe(false);
    expect((await repo.latestByInvitationIds([], db)).size).toBe(0);
  });

  it("markByMessageId moves a sent row to bounced once, and never a failed one", async () => {
    const inv = await invitation();
    const sent = send(inv, { providerMessageId: "ses-msg-1" });
    await repo.create(sent, db);

    expect(
      await repo.markByMessageId("ses-msg-1", "bounced", NOW + 5, db)
    ).toBe(true);
    const row = await repo.findById(sent.id, db);
    expect(row?.status).toBe("bounced");
    expect(row?.statusAt).toBe(NOW + 5);

    // Already moved: a duplicate SNS delivery changes nothing.
    expect(
      await repo.markByMessageId("ses-msg-1", "complained", NOW + 9, db)
    ).toBe(false);
    expect((await repo.findById(sent.id, db))?.status).toBe("bounced");
  });

  it("markByMessageId ignores an unknown message id", async () => {
    expect(await repo.markByMessageId("never-sent", "bounced", NOW, db)).toBe(
      false
    );
  });

  it("refuses two live rows with the same provider message id", async () => {
    const inv = await invitation();
    await repo.create(send(inv, { providerMessageId: "dup" }), db);
    await expect(
      repo.create(send(inv, { providerMessageId: "dup" }), db)
    ).rejects.toThrow();
  });
});
