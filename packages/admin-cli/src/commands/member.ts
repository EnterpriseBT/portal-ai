/**
 * `portalai member …` — org membership (#190). Commands take EMAILS (how
 * humans identify users) and resolve them to ids via the store; the store
 * stays id-keyed. `member switch` bumps the membership's lastLogin — the
 * app's current-org selector — making the CLI the org switcher the UI
 * doesn't have yet.
 */

import {
  npmSpawner,
  runApiScript,
  type WorkspaceSpawner,
} from "@portalai/cli-env";
import type { EnvironmentDefinition } from "@portalai/cli-env";

import {
  AdminConflictError,
  AdminInvalidInputError,
  AdminNotFoundError,
} from "../errors.js";
import { audit, beginMutation, withStore, type MutateFlags } from "./common.js";
import { appEmailEnv } from "./email-env.js";
import { lastJsonLine } from "./provision.js";

export async function memberAdd(
  def: EnvironmentDefinition,
  orgId: string,
  email: string,
  flags: MutateFlags
): Promise<{ orgId: string; userId: string; added: true }> {
  const operator = await beginMutation(def, flags, false);
  const userId = await withStore(def, async (s) => {
    const user = await s.getUserByEmail(email);
    await s.addMember(orgId, user.id, operator);
    return user.id;
  });
  await audit(def, operator, "member add", { orgId, userId });
  return { orgId, userId, added: true };
}

export async function memberRemove(
  def: EnvironmentDefinition,
  orgId: string,
  email: string,
  flags: MutateFlags
): Promise<{ orgId: string; userId: string; removed: true }> {
  const operator = await beginMutation(def, flags, false);
  const userId = await withStore(def, async (s) => {
    const user = await s.getUserByEmail(email);
    await s.removeMember(orgId, user.id, operator);
    return user.id;
  });
  await audit(def, operator, "member remove", { orgId, userId });
  return { orgId, userId, removed: true };
}

export async function memberSwitch(
  def: EnvironmentDefinition,
  orgId: string,
  email: string,
  flags: MutateFlags
): Promise<{ orgId: string; userId: string; switched: true }> {
  const operator = await beginMutation(def, flags, false);
  const userId = await withStore(def, async (s) => {
    const user = await s.getUserByEmail(email);
    await s.switchMember(orgId, user.id, operator);
    return user.id;
  });
  await audit(def, operator, "member switch", { orgId, userId });
  return { orgId, userId, switched: true };
}

/** The roles an invitation can carry (owner is never invitable). */
export const INVITABLE_ROLES = ["admin", "member"] as const;

export interface MemberInviteResult {
  invitationId: string;
  organizationId: string;
  email: string;
  role: string;
  expiresAt: number;
  inviteUrl: string;
  emailDelivery: { status: string; retryAfterSeconds?: number };
}

/** The app's refusals, as the CLI's exit codes (8 not found, 9 conflict). */
function refusal(code: string, message: string): Error {
  switch (code) {
    case "ORGANIZATION_NOT_FOUND":
      return new AdminNotFoundError(message);
    case "MEMBER_ALREADY_EXISTS":
    case "INVITATION_ALREADY_PENDING":
    case "SEAT_LIMIT_EXCEEDED":
      return new AdminConflictError(message);
    default:
      return new AdminInvalidInputError(message);
  }
}

/**
 * `portalai member invite` (#1184): an invitation made through the app's own
 * SeatService (`db:invite-member`), as Settings → Members makes one. The link
 * is always returned, so the operator can share it; with email on (and no
 * `--no-email`) the invitee is emailed too. The audit line never holds the
 * link.
 */
export async function memberInvite(
  def: EnvironmentDefinition,
  orgId: string,
  email: string,
  opts: { role: string; email?: boolean },
  flags: MutateFlags,
  spawner: WorkspaceSpawner = npmSpawner
): Promise<MemberInviteResult> {
  if (!(INVITABLE_ROLES as readonly string[]).includes(opts.role)) {
    throw new AdminInvalidInputError(
      `--role must be admin or member (an invitation can't make an owner), got "${opts.role}"`
    );
  }
  const operator = await beginMutation(def, flags, false);
  const extraEnv = await appEmailEnv(def, { send: opts.email !== false });
  const args = ["--org", orgId, "--email", email, "--role", opts.role];
  if (opts.email !== false) args.push("--send-email");

  const out = lastJsonLine(
    await runApiScript(def, "db:invite-member", args, spawner, extraEnv)
  );
  const error = out.error as { code?: string; message?: string } | undefined;
  if (error) {
    throw refusal(String(error.code), error.message ?? "Invitation refused");
  }
  const result = out as unknown as MemberInviteResult;
  await audit(def, operator, "member invite", {
    organizationId: orgId,
    invitationId: result.invitationId,
    role: result.role,
    emailed: result.emailDelivery?.status === "sent",
  });
  return result;
}

/** Human output: what happened to the email, then the link on its own line. */
export function renderMemberInvite(r: MemberInviteResult): string {
  const delivery: Record<string, string> = {
    sent: `Emailed the invitation to ${r.email}.`,
    failed: `Couldn't email ${r.email}; send them the link yourself.`,
    rate_limited:
      "The organization has reached today's invitation email limit; send the link yourself.",
    not_requested: `Invited ${r.email} (not emailed); send them the link.`,
  };
  return [
    delivery[r.emailDelivery?.status] ?? `Invited ${r.email}.`,
    `Role: ${r.role} · expires ${new Date(r.expiresAt).toISOString()}`,
    r.inviteUrl,
  ].join("\n");
}
