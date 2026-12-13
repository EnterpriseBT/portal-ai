#!/usr/bin/env node
/**
 * portalops — thin commander wiring over the exported command functions
 * (#192). Owns: flag parsing, env resolution, output rendering, and the
 * published exit-code contract. All behavior lives in the library modules.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  Command,
  CommanderError,
  InvalidArgumentError,
  Option,
} from "commander";

import {
  getEnvironment,
  loadLocalEnv,
  type EnvironmentDefinition,
} from "@portalai/cli-env";
import {
  OverageSchema,
  TierCtaSchema,
  type Overage,
  type TierCta,
} from "@portalai/core/models";

/** This package's root (holds the local `.env`), resolved from the running
 *  module — `dist/bin.js` and `src/bin.ts` both sit one dir under the root. */
const PACKAGE_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

import {
  describeVars,
  listVars,
  getVar,
  setVar,
  applyVars,
  templateVars,
} from "./commands/vars.js";
import {
  dbTunnel,
  dbPsql,
  dbReset,
  dbSeed,
  dbResetSeed,
  dbUpgrade,
  dbUrl,
  type DbUrlResult,
} from "./commands/db.js";
import {
  tierApply,
  tierCreate,
  tierUpdate,
  tierDescription,
  parseAllowedModelsFlag,
  parseBooleanFlag,
  parseEnumFlag,
  parseNonBlankFlag,
  type TierApplyResult,
} from "./commands/tier.js";
import {
  localProvision,
  type LocalProvisionResult,
  type ProvisionStep,
} from "./commands/local.js";
import { jobsRedispatch, jobsStatus } from "./commands/jobs.js";
import { cacheStatus } from "./commands/cache.js";
import { serviceScale } from "./commands/service.js";
import { exitCodeFor, fromDbError, jsonError, printBanner } from "./output.js";
import type { AllowedModels } from "@portalai/core/models";

interface GlobalOpts {
  env: string;
  json?: boolean;
  yes?: boolean;
  confirmProd?: boolean;
  unmask?: boolean;
  localPort?: string;
  dbName?: string;
  sslMode?: string;
  write?: boolean;
}

/** Shared flags on every leaf command — no implicit env, ever. */
function common(cmd: Command): Command {
  return cmd
    .requiredOption("--env <name>", "target environment (required; no default)")
    .option("--json", "machine-readable output on stdout")
    .option("--yes", "confirm a mutating operation (staging and above)")
    .option("--confirm-prod", "the production barrier flag");
}

async function execute(
  opts: GlobalOpts,
  fn: (def: EnvironmentDefinition) => Promise<unknown>,
  render: (payload: never) => string = (p) => JSON.stringify(p, null, 2)
): Promise<void> {
  try {
    // Local convenience (#632): for `--env local`, load this package's own
    // `.env` so `DATABASE_URL` need not be exported by hand. No-op for AWS envs
    // (they resolve from Secrets Manager/SSM), non-overriding.
    loadLocalEnv(opts.env, PACKAGE_DIR);
    const def = getEnvironment(opts.env);
    printBanner(def);
    const payload = await fn(def);
    if (payload !== undefined) {
      process.stdout.write(
        (opts.json ? JSON.stringify(payload) : render(payload as never)) + "\n"
      );
    }
  } catch (caught) {
    // #1255: a database rule violation gets a typed code, without the SQL.
    const err = fromDbError(caught);
    if (opts.json) process.stdout.write(jsonError(err) + "\n");
    else process.stderr.write(`error: ${(err as Error)?.message}\n`);
    process.exitCode = exitCodeFor(err);
  }
}

const flags = (o: GlobalOpts) => ({ yes: o.yes, confirmProd: o.confirmProd });

export function buildProgram(): Command {
  const program = new Command("portalops")
    .description(
      "Portal infrastructure operator CLI (see packages/devops-cli/COMMANDS.md)"
    )
    .exitOverride();

  // ── vars ───────────────────────────────────────────────────────────
  const vars = program
    .command("vars")
    .description("managed Secrets Manager / SSM config");

  common(
    vars
      .command("describe")
      .description("the catalog + resolved paths (no values)")
  ).action(async (o: GlobalOpts) =>
    execute(
      o,
      (def) => describeVars(def),
      (p: Awaited<ReturnType<typeof describeVars>>) =>
        p.entries
          .map((e) => `${e.key.padEnd(32)} ${e.kind.padEnd(8)} ${e.path}`)
          .join("\n")
    )
  );

  common(
    vars
      .command("list")
      .description("every key with its live value (secrets masked)")
  )
    .option("--unmask", "reveal secret values")
    .action(async (o: GlobalOpts) =>
      execute(
        o,
        (def) => listVars(def, { unmask: o.unmask }),
        (p: Awaited<ReturnType<typeof listVars>>) =>
          p.entries
            .map((e) => `${e.key.padEnd(32)} ${e.kind.padEnd(8)} ${e.value}`)
            .join("\n")
      )
    );

  common(
    vars.command("get").description("one raw value").argument("<key>")
  ).action(async (key: string, o: GlobalOpts) =>
    execute(
      o,
      (def) => getVar(def, key),
      (p: Awaited<ReturnType<typeof getVar>>) => p.value
    )
  );

  common(
    vars
      .command("set")
      .description("write one value ('-' reads stdin)")
      .argument("<key>")
      .argument("<value>")
  ).action(async (key: string, value: string, o: GlobalOpts) =>
    execute(o, async (def) => {
      const res = await setVar(def, key, value, flags(o));
      if (res.created) {
        process.stderr.write(
          "warning: created a NEW secret — add its ARN to the deploy workflow / CloudFormation before deploying\n"
        );
      }
      return res;
    })
  );

  common(
    vars
      .command("apply")
      .description("batch-apply a KEY=VALUE env file")
      .argument("<file>")
  ).action(async (file: string, o: GlobalOpts) =>
    execute(o, (def) => applyVars(def, file, flags(o)))
  );

  common(
    vars
      .command("template")
      .description("write a pre-filled env file (0600, plaintext!)")
      .argument("[out]")
  ).action(async (outPath: string | undefined, o: GlobalOpts) =>
    execute(o, async (def) => {
      const res = await templateVars(def, outPath);
      process.stderr.write(`warning: ${res.warning}\n`);
      return res;
    })
  );

  // ── db ─────────────────────────────────────────────────────────────
  const db = program
    .command("db")
    .description("database operations over the env connection");

  common(
    db.command("tunnel").description("open the DB tunnel and stay attached")
  )
    .option("--local-port <n>", "local port (default 15432)")
    .option(
      "--db-name <name>",
      "database name override (bootstrap: `postgres` before portal_ai exists)"
    )
    .action(async (o: GlobalOpts) =>
      execute(o, async (def) => {
        const t = await dbTunnel(def, {
          confirmProd: o.confirmProd,
          localPort: o.localPort ? Number(o.localPort) : undefined,
          dbName: o.dbName,
        });
        process.stderr.write(
          `tunnel open — connect with:\n  psql "${t.connectionString}"\nCtrl+C to close\n`
        );
        await new Promise(() => {}); // hold open; cli-env signal hooks clean up
        return undefined;
      })
    );

  common(
    db
      .command("url")
      .description(
        "compose DATABASE_URL from the stack's exports + the RDS master secret (password redacted unless --write)"
      )
      .option(
        "--db-name <name>",
        "database name (default portal_ai; use `postgres` to reach the maintenance DB during bootstrap)"
      )
      .option("--ssl-mode <mode>", "sslmode query value (default require)")
      .option("--write", "store the composed value at the database-url secret")
  ).action(async (o: GlobalOpts) =>
    execute(
      o,
      (def) =>
        dbUrl(def, {
          ...flags(o),
          dbName: o.dbName,
          sslMode: o.sslMode,
          write: o.write,
        }),
      (p: DbUrlResult) =>
        p.written
          ? `wrote database-url for ${p.endpoint}:${p.port}${p.created ? "\n  NOTE: secret CREATED — add its ARN to the deploy workflow" : ""}`
          : `${p.connectionString}\n  (password redacted — re-run with --write to store the real value)`
    )
  );

  common(
    db
      .command("psql")
      .description("psql through the tunnel (args after -- pass through)")
      .argument("[args...]")
      .option(
        "--db-name <name>",
        "database name override (bootstrap: `postgres` before portal_ai exists)"
      )
      .allowUnknownOption(true)
  ).action(async (args: string[], o: GlobalOpts) =>
    execute(o, async (def) => {
      const { exitCode } = await dbPsql(def, {
        confirmProd: o.confirmProd,
        args: args ?? [],
        dbName: o.dbName,
      });
      if (exitCode !== 0) process.exitCode = exitCode;
      return undefined;
    })
  );

  common(
    db
      .command("reset")
      .description("DROP er__* + TRUNCATE the rest (destructive; never prod)")
  ).action(async (o: GlobalOpts) =>
    execute(o, (def) => dbReset(def, flags(o)))
  );

  common(
    db
      .command("seed")
      .description(
        "restore system rows (tier + connector defs): ECS one-off task, or the app's db:seed script for local"
      )
  ).action(async (o: GlobalOpts) => execute(o, (def) => dbSeed(def, flags(o))));

  common(
    db
      .command("reset-seed")
      .description("total truncate + re-seed (destructive; never prod)")
  ).action(async (o: GlobalOpts) =>
    execute(o, (def) => dbResetSeed(def, flags(o)))
  );

  common(
    db
      .command("upgrade")
      .description(
        "apply pending migrations + seed as one advisory-locked op: ECS one-off task, or the app's db:upgrade script for local"
      )
  ).action(async (o: GlobalOpts) =>
    execute(o, (def) => dbUpgrade(def, flags(o)))
  );

  // ── cache + service (#852) ─────────────────────────────────────────
  const cache = program
    .command("cache")
    .description("the encrypted ElastiCache Redis (the jobs queue)");

  common(
    cache
      .command("status")
      .description(
        "each cache's encryption (a leftover plaintext one included), service counts"
      )
  ).action(async (o: GlobalOpts) => execute(o, (def) => cacheStatus(def)));

  const service = program.command("service").description("the API ECS service");

  common(
    service
      .command("scale")
      .description(
        "set the API task count through the backend stack; scale to 0 refuses while jobs are active"
      )
      .argument("<count>", "task count", (v) => {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0) {
          throw new InvalidArgumentError("count must be a whole number ≥ 0");
        }
        return n;
      })
  )
    .option("--allow-active", "scale to 0 even while jobs are active")
    .action(async (count: number, o: GlobalOpts & { allowActive?: boolean }) =>
      execute(o, (def) =>
        serviceScale(def, count, { ...flags(o), allowActive: o.allowActive })
      )
    );

  // ── jobs (#852) ────────────────────────────────────────────────────
  const jobs = program
    .command("jobs")
    .description("the job queue across a Redis replacement");

  common(
    jobs
      .command("status")
      .description("live non-terminal job rows by status and type")
  ).action(async (o: GlobalOpts) =>
    execute(o, (def) => jobsStatus(def, { confirmProd: o.confirmProd }))
  );

  common(
    jobs
      .command("redispatch")
      .description(
        "re-queue live non-terminal jobs missing from the queue: ECS one-off task, or the app's jobs:redispatch script for local"
      )
  )
    .option("--dry-run", "report what would be re-queued; write nothing")
    .action(async (o: GlobalOpts & { dryRun?: boolean }) =>
      execute(o, (def) =>
        jobsRedispatch(def, { ...flags(o), dryRun: o.dryRun })
      )
    );

  // ── tier (#218) ────────────────────────────────────────────────────
  const tier = program
    .command("tier")
    .description("tier catalog provisioning over Stripe lookup keys");

  common(
    tier
      .command("apply")
      .description("converge declared tier rows to the in-repo catalog")
  )
    .option("--dry-run", "compute and print the diff; write nothing")
    .action(async (o: GlobalOpts & { dryRun?: boolean }) =>
      execute(
        o,
        (def) => tierApply(def, { ...flags(o), dryRun: o.dryRun }),
        renderTierApply as never
      )
    );

  // #241: per-client custom tier lifecycle (create/update/describe). Switching
  // an org ONTO a tier stays in `portalai org set-tier` (customer app data).
  type TierWriteFlags = GlobalOpts & {
    slug?: string;
    displayName?: string;
    cta?: TierCta;
    overage?: Overage;
    stripePriceId?: string;
    visibleToOrg?: string;
    description?: string;
    allowedModels?: AllowedModels;
    byoModelCredentials?: boolean;
    advancedViewFilters?: boolean;
    customRbac?: boolean;
  };
  const writeInput = (o: TierWriteFlags) => ({
    slug: o.slug as string,
    displayName: o.displayName,
    cta: o.cta,
    overage: o.overage,
    stripePriceId: o.stripePriceId,
    visibleToOrganizationId: o.visibleToOrg,
    description: o.description,
    allowedModels: o.allowedModels,
    byoModelCredentials: o.byoModelCredentials,
    advancedViewFilters: o.advancedViewFilters,
    customRbac: o.customRbac,
  });

  common(
    tier
      .command("create")
      .description(
        "create a custom tier row (defaults: contact CTA, unlimited)"
      )
      .requiredOption(
        "--slug <slug>",
        "unique tier slug (e.g. acme_enterprise)"
      )
      .requiredOption("--display-name <name>", "human display name")
      .option(
        "--cta <kind>",
        "subscribe | contact | none (default: contact)",
        parseEnumFlag(TierCtaSchema)
      )
      .option("--visible-to-org <orgId>", "scope to one org (omit = public)")
      .option("--description <text>", "operator blurb")
      .option(
        "--overage <mode>",
        "hard-deny | soft-alert (default: hard-deny)",
        parseEnumFlag(OverageSchema)
      )
      .option(
        "--stripe-price-id <id>",
        "for a subscribe custom tier",
        parseNonBlankFlag
      )
      .option(
        "--allowed-models <json>",
        'AI models per role beyond each default, e.g. {"agent":["model-id"]}',
        parseAllowedModelsFlag
      )
      .option(
        "--byo-model-credentials <true|false>",
        "let the org use its own AI provider accounts",
        parseBooleanFlag
      )
      .option(
        "--advanced-view-filters <true|false>",
        "SQL view filters and their suggester",
        parseBooleanFlag
      )
      .option(
        "--custom-rbac <true|false>",
        "custom roles and groups",
        parseBooleanFlag
      )
  ).action(async (o: TierWriteFlags) =>
    execute(o, (def) => tierCreate(def, writeInput(o), flags(o)))
  );

  common(
    tier
      .command("update")
      .description("update a custom tier's fields (only those provided)")
      .requiredOption("--slug <slug>", "the tier to update")
      .option("--display-name <name>", "human display name")
      .option(
        "--cta <kind>",
        "subscribe | contact | none",
        parseEnumFlag(TierCtaSchema)
      )
      .option("--visible-to-org <orgId>", "scope to one org")
      .option("--description <text>", "operator blurb")
      .option(
        "--overage <mode>",
        "hard-deny | soft-alert",
        parseEnumFlag(OverageSchema)
      )
      .option("--stripe-price-id <id>", "Stripe price id", parseNonBlankFlag)
      .option(
        "--allowed-models <json>",
        'AI models per role beyond each default, e.g. {"agent":["model-id"]}',
        parseAllowedModelsFlag
      )
      .option(
        "--byo-model-credentials <true|false>",
        "let the org use its own AI provider accounts",
        parseBooleanFlag
      )
      .option(
        "--advanced-view-filters <true|false>",
        "SQL view filters and their suggester",
        parseBooleanFlag
      )
      .option(
        "--custom-rbac <true|false>",
        "custom roles and groups",
        parseBooleanFlag
      )
  ).action(async (o: TierWriteFlags) =>
    execute(o, (def) => tierUpdate(def, writeInput(o), flags(o)))
  );

  common(
    tier
      .command("description")
      .description("set or clear a tier's blurb (excluded from tier apply)")
      .requiredOption("--slug <slug>", "the tier to edit")
      .option("--set <text>", "the blurb text")
      .option("--clear", "clear the blurb (set to null)")
  ).action(
    async (o: GlobalOpts & { slug?: string; set?: string; clear?: boolean }) =>
      execute(o, (def) => {
        if (o.clear && o.set !== undefined) {
          throw new Error("pass either --set or --clear, not both");
        }
        if (!o.clear && o.set === undefined) {
          throw new Error("pass --set <text> or --clear");
        }
        return tierDescription(
          def,
          o.slug as string,
          o.clear ? null : (o.set as string),
          flags(o)
        );
      })
  );

  // ── local (#490) ───────────────────────────────────────────────────
  const local = program
    .command("local")
    .description("local-env developer provisioning");

  local
    .command("provision")
    .description(
      "one-shot local provisioning: migrate → seed → tier apply (+ optional e2e fixture org)"
    )
    // NOT common(): --env is gated to `local` at the commander layer so
    // app-dev/prod fail as usage errors (exit 2) before any env resolution.
    .addOption(
      new Option("--env <name>", "target environment (local only)")
        .choices(["local"])
        .makeOptionMandatory()
    )
    .option("--json", "machine-readable output on stdout")
    .option("--yes", "confirm a mutating operation (staging and above)")
    .option(
      "--e2e-org [member-email]",
      "also seed the e2e-fixture org; bare flag defaults the email from E2E_AUTH0_USERNAME"
    )
    .option(
      "--owner-tier <slug>",
      "assign this tier to the seeded e2e org (e.g. `demo` for unlimited); requires --e2e-org"
    )
    .action(
      async (
        o: GlobalOpts & { e2eOrg?: string | boolean; ownerTier?: string },
        cmd: Command
      ) => {
        let e2eOrgEmail: string | undefined;
        if (o.e2eOrg !== undefined) {
          e2eOrgEmail =
            typeof o.e2eOrg === "string"
              ? o.e2eOrg
              : process.env.E2E_AUTH0_USERNAME;
          if (!e2eOrgEmail) {
            // Usage error (exit 2 via runCli) — before any step runs.
            cmd.error(
              "error: --e2e-org needs a member email — pass one, or export E2E_AUTH0_USERNAME"
            );
          }
        }
        if (o.ownerTier && !e2eOrgEmail) {
          cmd.error("error: --owner-tier requires --e2e-org");
        }
        return execute(
          o,
          async (def) => {
            const res = await localProvision(def, {
              ...flags(o),
              e2eOrgEmail,
              ownerTier: o.ownerTier,
            });
            const failed = res.steps.find((s) => s.status === "failed");
            if (failed?.error) {
              process.exitCode = exitCodeFor({ code: failed.error.code });
            }
            return res;
          },
          renderLocalProvision as never
        );
      }
    );

  return program;
}

/** One-line-per-step summary for the ok path. */
function summarizeStep(step: ProvisionStep): string {
  if (step.name === "tier-apply") {
    const changes = (step.result as TierApplyResult | undefined)?.changes;
    if (!changes) return "";
    const count = (action: string) =>
      changes.filter((c) => c.action === action).length;
    return ` (${count("insert")} insert, ${count("update")} update, ${count("noop")} noop)`;
  }
  const script = (step.result as { script?: string } | undefined)?.script;
  return script ? ` (${script})` : "";
}

/** Human render for `local provision` — per-step status + verdict. */
function renderLocalProvision(result: LocalProvisionResult): string {
  const lines = result.steps.map((step) => {
    if (step.status === "failed" && step.error) {
      return `${step.name}: FAILED — ${step.error.code}: ${step.error.message}`;
    }
    if (step.status === "skipped") {
      const reason = (step.result as { reason?: string } | undefined)?.reason;
      return `${step.name}: skipped${reason ? ` — ${reason}` : ""}`;
    }
    return `${step.name}: ok${summarizeStep(step)}`;
  });
  const failed = result.steps.find((s) => s.status === "failed");
  lines.push(
    failed
      ? `provisioning failed at ${failed.name} — earlier steps' results stand`
      : "local fully provisioned"
  );
  return lines.join("\n");
}

/** Human render for `tier apply` — per-slug field diff + unmanaged note. */
function renderTierApply(result: TierApplyResult): string {
  const lines: string[] = [];
  for (const change of result.changes) {
    lines.push(`${change.slug}: ${change.action}`);
    for (const [field, { from, to }] of Object.entries(change.fields)) {
      lines.push(`  ${field}: ${JSON.stringify(from)} → ${JSON.stringify(to)}`);
    }
  }
  if (result.unmanaged.length > 0) {
    lines.push(`unmanaged (untouched): ${result.unmanaged.join(", ")}`);
  }
  const allNoop = result.changes.every((c) => c.action === "noop");
  lines.push(
    result.dryRun
      ? "dry run — nothing written"
      : allNoop
        ? "nothing to apply — already converged"
        : "applied"
  );
  return lines.join("\n");
}

/** Parse + run; returns the process exit code (the published contract). */
export async function runCli(argv: string[]): Promise<number> {
  const program = buildProgram();
  const prior = process.exitCode;
  process.exitCode = undefined;
  try {
    await program.parseAsync(argv, { from: "user" });
    const code = typeof process.exitCode === "number" ? process.exitCode : 0;
    process.exitCode = prior;
    return code;
  } catch (err) {
    process.exitCode = prior;
    if (err instanceof CommanderError) {
      if (
        err.code === "commander.helpDisplayed" ||
        err.code === "commander.version"
      )
        return 0;
      // The contract puts the --json error envelope on stdout; commander
      // has already written its message to stderr.
      if (argv.includes("--json")) {
        process.stdout.write(
          `${jsonError({
            code: "USAGE",
            message: err.message.replace(/^error: /, ""),
          })}\n`
        );
      }
      return 2; // usage errors
    }
    process.stderr.write(`error: ${(err as Error)?.message}\n`);
    return 1;
  }
}

// Binary entrypoint (skipped under test, where bin.js is imported).
// realpath both sides: npm installs bins as symlinks into node_modules/.bin.
const invokedAs = process.argv[1]
  ? (() => {
      try {
        return fs.realpathSync(process.argv[1]);
      } catch {
        return process.argv[1];
      }
    })()
  : null;
if (invokedAs && invokedAs === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
