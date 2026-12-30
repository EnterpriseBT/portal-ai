#!/usr/bin/env node
/**
 * The regression proof (#1478): on a bug-fix branch, runs the branch's new and
 * changed tests against the source from before the fix, then against the fix,
 * and prints the smoke doc's `## Regression proof` section. `/smoke` runs it;
 * the person confirming smoke reviews the result. The logic, and why it
 * reverts the way it does, is in regression-proof.lib.mjs.
 *
 * Usage:
 *   npm run regression-proof [-- --base <ref>] [--no-fetch] [--timeout <min>] [--heading-level 2|3] [--allow-running-stack]
 *   npm run regression-proof -- --restore     put the source back after a killed run
 *
 * Exit: 0 proven · 1 no proof · 2 usage · 3 precondition or infrastructure ·
 * 4 the restore or rebuild failed (run --restore) · 130 interrupted (source
 * and builds put back first).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  EXIT,
  ProofError,
  assertNoRunningStack,
  buildArgs,
  buildCommand,
  jestArgs,
  killActiveGroups,
  pendingRebuild,
  resolveBase,
  restoreAll,
  runProof,
  spawnGroup,
} from "./regression-proof.lib.mjs";

const HELP = `Usage: npm run regression-proof [-- --base <ref>] [--no-fetch] [--timeout <minutes>] [--heading-level 2|3] [--allow-running-stack]
       npm run regression-proof -- --restore`;

function parseArgs(argv) {
  const opts = {
    fetch: true,
    timeoutMin: 15,
    headingLevel: 2,
    restore: false,
    allowRunningStack: false,
    base: undefined,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (v === undefined)
        throw new ProofError(`${arg} needs a value\n${HELP}`, EXIT.USAGE);
      return v;
    };
    if (arg === "--base") opts.base = value();
    else if (arg === "--no-fetch") opts.fetch = false;
    else if (arg === "--restore") opts.restore = true;
    else if (arg === "--allow-running-stack") opts.allowRunningStack = true;
    else if (arg === "--timeout") opts.timeoutMin = Number(value());
    else if (arg === "--heading-level") opts.headingLevel = Number(value());
    else if (arg === "--help" || arg === "-h") {
      console.log(HELP);
      process.exit(EXIT.PROVEN);
    } else
      throw new ProofError(`unknown argument "${arg}"\n${HELP}`, EXIT.USAGE);
  }
  if (!(opts.timeoutMin > 0))
    throw new ProofError(
      "--timeout must be a positive number of minutes",
      EXIT.USAGE
    );
  if (![2, 3].includes(opts.headingLevel))
    throw new ProofError("--heading-level must be 2 or 3", EXIT.USAGE);
  return opts;
}

const say = (msg) => process.stderr.write(`regression-proof: ${msg}\n`);

/** Library packages (their `main` is in dist/), by dir, with their names. */
function libraries(root) {
  const byDir = new Map();
  for (const group of ["apps", "packages"]) {
    const dir = path.join(root, group);
    if (!fs.existsSync(dir)) continue;
    for (const name of fs.readdirSync(dir)) {
      const manifest = path.join(dir, name, "package.json");
      if (!fs.existsSync(manifest)) continue;
      const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
      if (/^(?:\.\/)?dist\//.test(pkg.main ?? ""))
        byDir.set(`${group}/${name}`, pkg.name);
    }
  }
  return byDir;
}

/** How soon a second signal counts as the same Ctrl-C (npm forwards it). */
const REPEAT_MS = 1000;

const tailOf = (text) => text.trim().split("\n").slice(-3).join(" ");

function makeBuilder(root, names) {
  return async (dirs) => {
    const args = buildArgs(dirs, names);
    say(`building ${dirs.join(", ")}`);
    // Not aborted by an interrupt: the rebuild after one has to finish.
    const out = await spawnGroup("npx", args, { cwd: root, echo: true });
    return out.exitCode === 0
      ? { ok: true }
      : {
          ok: false,
          error: tailOf(out.output),
          command: buildCommand(dirs, names),
        };
  };
}

function makeRunner(root, timeoutMs, signal) {
  return async (run) => {
    const outputFile = path.join(
      os.tmpdir(),
      `regression-proof-${process.pid}-${Date.now()}.json`
    );
    say(`${run.suite} in ${run.pkg}: ${run.files.length} file(s)`);
    // The pattern is never empty (testPathPattern refuses), so this never
    // runs a whole suite: the same rule the scoped-tests hook enforces.
    const out = await spawnGroup("npm", jestArgs(run, outputFile), {
      cwd: root,
      timeoutMs,
      signal,
      echo: true,
    });
    let report = null;
    if (fs.existsSync(outputFile)) {
      try {
        report = JSON.parse(fs.readFileSync(outputFile, "utf8"));
      } catch {
        report = null;
      }
      fs.rmSync(outputFile, { force: true });
    }
    return { ...out, stderr: out.output, report };
  };
}

const gitStatus = (root) =>
  execFileSync("git", ["-C", root, "status", "--porcelain"], {
    encoding: "utf8",
  }).trim();

/** Says the checkout is clean only when `git status` says so. */
function reportStatus(root) {
  const status = gitStatus(root);
  if (status)
    say(`git status isn't clean; check these before committing:\n${status}`);
  else say("git status is clean");
}

async function restore(root, builder, libs) {
  const out = await restoreAll(root, builder, libs);
  if (out.nothing) {
    say("nothing to restore");
  } else if (!out.ok) {
    say(
      `the source is back, but the rebuild failed (${out.error}). Run: ${out.command}, or this command again`
    );
    return EXIT.RESTORE_FAILED;
  } else {
    say("the branch's source and builds are back");
  }
  reportStatus(root);
  return EXIT.PROVEN;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  const libs = libraries(root);
  const controller = new AbortController();
  const builder = makeBuilder(root, libs);

  if (opts.restore) return restore(root, builder, libs);

  await assertNoRunningStack(root, { allow: opts.allowRunningStack });
  const base = resolveBase(root, { override: opts.base, fetch: opts.fetch });
  say(`base ${base.ref} at ${base.mergeBase.slice(0, 8)} (${base.reason})`);

  // An interrupt stops the running group; runProof then restores the source
  // and rebuilds before it reports. `npm run` forwards a terminal Ctrl-C, so
  // one keypress arrives twice: a repeat within REPEAT_MS is the same one. A
  // later signal gives up: it kills the running group and says how to recover.
  let firstAt = 0;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      if (!controller.signal.aborted) {
        firstAt = Date.now();
        say(`${signal}: stopping, then putting the source and builds back`);
        controller.abort();
        return;
      }
      if (Date.now() - firstAt < REPEAT_MS) return;
      killActiveGroups("SIGKILL");
      const dirs = pendingRebuild(root);
      say(
        "interrupted again: stopped without putting everything back. Run: npm run regression-proof -- --restore" +
          (dirs?.length
            ? ` (it also rebuilds; by hand: ${buildCommand(dirs, libs)})`
            : "")
      );
      process.exit(EXIT.RESTORE_FAILED);
    });
  }

  const command = ["npm run regression-proof --", "--base", base.ref].join(" ");
  const { result, markdown, strayChanges } = await runProof({
    root,
    baseRef: base.ref,
    mergeBase: base.mergeBase,
    libraries: new Set(libs.keys()),
    runner: makeRunner(root, opts.timeoutMin * 60_000, controller.signal),
    builder,
    signal: controller.signal,
    headingLevel: opts.headingLevel,
    command,
  });
  process.stdout.write(markdown);
  say(`verdict: ${result.verdict}`);
  if (strayChanges.length) {
    say(
      `the run left changes outside the reverted paths:\n${strayChanges.join("\n")}`
    );
  } else reportStatus(root);
  return result.exitCode;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    if (error instanceof ProofError) {
      say(error.message);
      if (
        error.exitCode === EXIT.RESTORE_FAILED &&
        !/--restore/.test(error.message)
      )
        say("then run: npm run regression-proof -- --restore");
      process.exit(error.exitCode);
    }
    say(error?.stack ?? String(error));
    process.exit(EXIT.PRECONDITION);
  }
);
