/**
 * `db:invite-member` — invite someone to an organization from the operator
 * CLI (#1184, `portalai member invite`). It goes through `SeatService.invite`,
 * so it refuses what Settings → Members refuses. `--send-email` emails the
 * invitation when this process can send email; when it can't, the
 * invitation is still made and its link printed, which is how it's shared.
 *
 * The invitation is made as the organization's earliest owner: an invitation
 * names a real inviting user (`invited_by_user_id` is a user), and that is the
 * person the invitee will find in charge when they join. The audit row's user
 * agent marks it as the CLI's.
 *
 * Prints one JSON line: the invitation and its one-time `inviteUrl`, or
 * `{ "error": { code, message } }` for a refusal, so the CLI can map it to an
 * exit code. The link is a join credential: the CLI prints it to the
 * operator, and nothing here logs it.
 *
 * Usage: tsx src/db/invite-member.ts --org <orgId> --email <email>
 *          --role <admin|member> [--send-email]
 */
import { InviteCreateRequestSchema } from "@portalai/core/contracts";

import { ApiError } from "../services/http.service.js";
import { DbService } from "../services/db.service.js";
import { SeatService } from "../services/seat.service.js";
import { MailerService } from "../services/mailer.service.js";
import type { PermissionContext } from "../services/permission.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { closeDatabase } from "./client.js";

const CLI_AUDIT = { sourceIp: null, userAgent: "portalai-cli" } as const;

function arg(flag: string): string | undefined {
  const i = process.argv.indexOf(flag);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

class Refusal extends Error {
  constructor(
    readonly code: string,
    message: string
  ) {
    super(message);
  }
}

/** The org's earliest owner, as the context the invitation is made in. */
async function ownerContext(orgId: string): Promise<PermissionContext> {
  const org = await DbService.repository.organizations.findById(orgId);
  if (!org) {
    throw new Refusal(
      ApiCode.ORGANIZATION_NOT_FOUND,
      `Organization ${orgId} not found`
    );
  }
  const memberships = (
    await DbService.repository.organizationUsers.findByOrganizationId(orgId)
  ).sort((a, b) => a.created - b.created);
  for (const m of memberships) {
    const roles = await DbService.repository.userRole.findEffectiveRoleNames(
      m.userId,
      orgId
    );
    if (roles.includes("owner")) {
      return {
        userId: m.userId,
        organizationId: orgId,
        roles: roles as PermissionContext["roles"],
      };
    }
  }
  throw new Refusal(
    ApiCode.ORGANIZATION_NOT_FOUND,
    `Organization ${orgId} has no owner to invite as`
  );
}

async function main() {
  const orgId = arg("--org");
  const parsed = InviteCreateRequestSchema.safeParse({
    email: arg("--email"),
    role: arg("--role"),
    sendEmail:
      process.argv.includes("--send-email") && MailerService.isEnabled(),
  });
  if (!orgId || !parsed.success) {
    throw new Refusal(
      "INVALID_INPUT",
      parsed.success
        ? "Usage: db:invite-member -- --org <orgId> --email <email> --role <admin|member> [--send-email]"
        : (parsed.error.issues[0]?.message ?? "Invalid invitation")
    );
  }
  const ctx = await ownerContext(orgId);
  const inv = await SeatService.invite(ctx, parsed.data, CLI_AUDIT);
  console.log(
    JSON.stringify({
      invitationId: inv.id,
      organizationId: orgId,
      email: inv.email,
      role: inv.role,
      expiresAt: inv.expiresAt,
      inviteUrl: inv.inviteUrl ?? null,
      emailDelivery: inv.emailDelivery ?? { status: "not_requested" },
    })
  );
}

main()
  .then(async () => {
    await closeDatabase();
    process.exit(0);
  })
  .catch(async (err) => {
    // A refusal is an answer, not a failure: report it on stdout for the CLI.
    if (err instanceof Refusal || err instanceof ApiError) {
      console.log(
        JSON.stringify({ error: { code: err.code, message: err.message } })
      );
      await closeDatabase().catch(() => {});
      process.exit(0);
    }
    console.error(err instanceof Error ? err.message : err);
    await closeDatabase().catch(() => {});
    process.exit(1);
  });
