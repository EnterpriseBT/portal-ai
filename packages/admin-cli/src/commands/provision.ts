/**
 * Spawn-backed commands (#190, Decision 4): `org create`, `org reset` and
 * `seed org` run the app's OWN scripts (`npm run --workspace @portalai/api …`)
 * with DATABASE_URL injected from the env connection — the app owns its
 * provisioning/reset/fixture semantics; the CLI owns env resolution, guards,
 * session, audit, UX. No cross-package runtime import.
 *
 * The spawner itself lives in `@portalai/cli-env` (#295) — `portalops db
 * seed --env local` runs the app's seed script the same way.
 */

import {
  npmSpawner,
  runApiScript,
  EnvInfraError,
  type WorkspaceSpawner,
} from "@portalai/cli-env";
import type { EnvironmentDefinition } from "@portalai/cli-env";

import { audit, beginMutation, type MutateFlags } from "./common.js";
import { appEmailEnv } from "./email-env.js";

export {
  npmSpawner,
  type SpawnResult,
  type WorkspaceSpawner,
} from "@portalai/cli-env";

function isLogRecord(value: unknown): boolean {
  return (
    !!value &&
    typeof value === "object" &&
    ["number", "string"].includes(
      typeof (value as { level?: unknown }).level
    ) &&
    typeof (value as { msg?: unknown }).msg === "string"
  );
}

/** The script's JSON result: its last stdout line that parses as a JSON
 *  object and isn't one of the app's log records. */
export function lastJsonLine(stdout: string): Record<string, unknown> {
  const lines = stdout.trim().split("\n").reverse();
  for (const line of lines) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      continue;
    }
    // With LOG_FORMAT=json the app's own log lines (pino records: a `level`,
    // a label or a number, and a `msg`) are JSON too, and one ("Closing database connection
    // pool") follows the result.
    if (isLogRecord(parsed)) continue;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  }
  throw new EnvInfraError("Script produced no JSON result");
}

/** Full app provisioning for an EXISTING user — indistinguishable from a
 *  webhook-created org (column defs, sandbox, station, toolpack, …). Unless
 *  `email` is false, the owner is emailed that the org is ready, when the env
 *  can send email (#1184); `emailed` in the result says whether it went. */
export async function orgCreate(
  def: EnvironmentDefinition,
  opts: { name: string; ownerEmail: string; email?: boolean },
  flags: MutateFlags,
  spawner: WorkspaceSpawner = npmSpawner
): Promise<Record<string, unknown>> {
  const operator = await beginMutation(def, flags, false);
  const sendEmail = opts.email !== false;
  const args = ["--owner-email", opts.ownerEmail, "--name", opts.name];
  if (sendEmail) args.push("--send-email");
  const stdout = await runApiScript(
    def,
    "db:create-org",
    args,
    spawner,
    sendEmail ? await appEmailEnv(def, { send: true }) : {}
  );
  const result = lastJsonLine(stdout);
  await audit(def, operator, "org create", {
    name: opts.name,
    organizationId: result.organizationId,
    emailed: result.emailed === true,
  });
  return result;
}

/** Org-scoped app-data reset (the app's ResetService, via its own script). */
export async function orgReset(
  def: EnvironmentDefinition,
  orgId: string,
  flags: MutateFlags,
  spawner: WorkspaceSpawner = npmSpawner
): Promise<{ id: string; reset: true }> {
  const operator = await beginMutation(def, flags, true); // destructive
  await runApiScript(def, "db:reset", [orgId], spawner);
  await audit(def, operator, "org reset", { orgId });
  return { id: orgId, reset: true };
}

/** Idempotent org fixture with a synthetic owner; never production. */
export async function seedOrg(
  def: EnvironmentDefinition,
  opts: { name: string; memberEmail?: string },
  flags: MutateFlags,
  spawner: WorkspaceSpawner = npmSpawner
): Promise<Record<string, unknown>> {
  const operator = await beginMutation(def, flags, true); // destructive: synthetic data
  const args = ["--name", opts.name];
  if (opts.memberEmail) args.push("--member-email", opts.memberEmail);
  const stdout = await runApiScript(def, "db:seed:org", args, spawner);
  const result = lastJsonLine(stdout);
  await audit(def, operator, "seed org", {
    name: opts.name,
    organizationId: result.organizationId,
  });
  return result;
}
