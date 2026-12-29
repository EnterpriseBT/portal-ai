#!/usr/bin/env node
/**
 * The regression proof (#1478): on a bug-fix branch, runs the branch's new and
 * changed tests against the source from before the fix, then against the fix,
 * and prints the smoke doc's `## Regression proof` section. `/smoke` runs it;
 * the person confirming smoke reviews the result. The logic, and why it
 * reverts the way it does, is in regression-proof.lib.mjs.
 *
 * Usage:
 *   npm run regression-proof [-- --base <ref>] [--no-fetch] [--timeout <min>] [--heading-level 2|3]
 *   npm run regression-proof -- --restore     put the source back after a killed run
 *
 * Exit: 0 proven · 1 no proof · 2 usage · 3 precondition or infrastructure ·
 * 4 the restore failed (run --restore).
 */

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  EXIT,
  ProofError,
  classifyPath,
  resolveBase,
  restoreSource,
  runProof,
} from "./regression-proof.lib.mjs";

const HELP = `Usage: npm run regression-proof [-- --base <ref>] [--no-fetch] [--timeout <minutes>] [--heading-level 2|3]
       npm run regression-proof -- --restore`;

function parseArgs(argv) {
  const opts = {
    fetch: true,
    timeoutMin: 15,
    headingLevel: 2,
    restore: false,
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

let current = null;

/** Spawns a command, streaming its output to stderr and keeping a tail. */
function exec(cmd, args, { cwd, timeoutMs }) {
  return new Promise((resolve) => {
    let tail = "";
    let timedOut = false;
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    current = child;
    const keep = (chunk) => {
      process.stderr.write(chunk);
      tail = (tail + chunk).slice(-4000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
        }, timeoutMs)
      : null;
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      current = null;
      resolve({ exitCode, timedOut, stderr: tail });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      current = null;
      resolve({ exitCode: null, timedOut, stderr: error.message });
    });
  });
}

function makeBuilder(root, names) {
  return async (dirs) => {
    const filters = dirs.map((d) => `--filter=${names.get(d)}`);
    say(`building ${dirs.join(", ")}`);
    const { exitCode, stderr } = await exec(
      "npx",
      ["turbo", "run", "build", ...filters, "--output-logs=errors-only"],
      { cwd: root }
    );
    return exitCode === 0
      ? { ok: true }
      : { ok: false, error: stderr.trim().split("\n").slice(-3).join(" ") };
  };
}

function makeRunner(root, timeoutMs) {
  return async (run) => {
    const outputFile = path.join(
      os.tmpdir(),
      `regression-proof-${process.pid}-${Date.now()}.json`
    );
    say(`${run.suite} in ${run.pkg}: ${run.files.length} file(s)`);
    // The pattern is never empty (testPathPattern refuses), so this never
    // runs a whole suite: the same rule the scoped-tests hook enforces.
    const result = await exec(
      "npm",
      [
        "run",
        run.suite,
        "--workspace",
        run.pkg,
        "--",
        "--testPathPattern",
        run.pattern,
        "--json",
        "--outputFile",
        outputFile,
      ],
      { cwd: root, timeoutMs }
    );
    let report = null;
    if (fs.existsSync(outputFile)) {
      try {
        report = JSON.parse(fs.readFileSync(outputFile, "utf8"));
      } catch {
        report = null;
      }
      fs.rmSync(outputFile, { force: true });
    }
    return { ...result, report };
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    encoding: "utf8",
  }).trim();
  const libs = libraries(root);
  const builder = makeBuilder(root, libs);

  if (opts.restore) {
    const revert = restoreSource(root);
    if (!revert) {
      say("nothing to restore");
      return EXIT.PROVEN;
    }
    say("the branch's source is back; git status is clean");
    const dirs = [
      ...new Set(
        [...revert.modified, ...revert.added, ...revert.deleted].map(
          (f) => classifyPath(f).pkg
        )
      ),
    ].filter((d) => libs.has(d));
    if (dirs.length && !(await builder(dirs)).ok) {
      say(
        `rebuild failed; run npx turbo run build ${dirs.map((d) => `--filter=${libs.get(d)}`).join(" ")}`
      );
      return EXIT.PRECONDITION;
    }
    return EXIT.PROVEN;
  }

  const base = resolveBase(root, { override: opts.base, fetch: opts.fetch });
  say(`base ${base.ref} at ${base.mergeBase.slice(0, 8)} (${base.reason})`);

  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ]) {
    process.on(signal, () => {
      current?.kill("SIGTERM");
      try {
        if (restoreSource(root))
          say("interrupted: the branch's source is back");
      } catch (error) {
        say(
          `${error.message}\nThen run: npm run regression-proof -- --restore`
        );
        process.exit(EXIT.RESTORE_FAILED);
      }
      process.exit(code);
    });
  }

  const command = ["npm run regression-proof --", "--base", base.ref].join(" ");
  const { result, markdown } = await runProof({
    root,
    baseRef: base.ref,
    mergeBase: base.mergeBase,
    libraries: new Set(libs.keys()),
    runner: makeRunner(root, opts.timeoutMin * 60_000),
    builder,
    headingLevel: opts.headingLevel,
    command,
  });
  process.stdout.write(markdown);
  say(`verdict: ${result.verdict}`);
  return result.exitCode;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    if (error instanceof ProofError) {
      say(error.message);
      if (error.exitCode === EXIT.RESTORE_FAILED)
        say("then run: npm run regression-proof -- --restore");
      process.exit(error.exitCode);
    }
    say(error?.stack ?? String(error));
    process.exit(EXIT.PRECONDITION);
  }
);
