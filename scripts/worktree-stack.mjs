#!/usr/bin/env node
/**
 * Gives a git worktree its own dev stack: ports, databases, Redis number and
 * env files (#1237). See docs/LOCAL_DEVELOPMENT.md → "Worktree stacks".
 *
 * Usage, from inside the worktree:
 *   npm run worktree:up [-- --e2e]      set it up, or bring it up to date;
 *                                       --e2e also signs in the test users and
 *                                       creates the e2e-fixture org
 *   npm run worktree:status             every slot and who holds it
 *   npm run worktree:down [-- <slot>]   remove its data and free the slot
 *   npm run worktree:check              fail unless this checkout serves its own
 *                                       ports; prints the web URL (main too)
 *
 * `log-path` prints where this checkout's `dev:agent` log goes.
 *
 * Exit codes: 0 done, 1 failed, 2 wrong usage. The rules are in
 * worktree-stack.lib.mjs.
 */

import { execFileSync, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseEnv } from "node:util";

import {
  MAIN_CONFIG,
  SLOTS,
  StackError,
  assertLocalServer,
  assertSlotTarget,
  checkStack,
  claimSlot,
  downSlot,
  envFilesFor,
  portsOf,
  readSlots,
  redisUrlFor,
  releaseSlot,
  slotConfig,
  slotOf,
  withStack,
  writeEnvFile,
} from "./worktree-stack.lib.mjs";

/** The integration suite's own default (apps/api `__integration__/setup.ts`). */
const DEFAULT_TEST_DATABASE_URL =
  "postgresql://postgres:postgres@postgres-test:5432/portal_ai_test";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

const root = git(process.cwd(), "rev-parse", "--show-toplevel");
const commonDir = git(root, "rev-parse", "--path-format=absolute", "--git-common-dir");
const mainRoot = path.dirname(commonDir);
const slotDir = path.join(commonDir, "portalai-stacks");

// ── Services ────────────────────────────────────────────────────────────────

/** Whether something listens on `host:port`. */
const answers = (host, port) =>
  new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (up) => {
      socket.destroy();
      resolve(up);
    };
    socket.setTimeout(2000, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });

async function portsInUse(ports) {
  const used = await Promise.all(
    ports.map(async (p) => (await answers("127.0.0.1", p)) || (await answers("::1", p)))
  );
  return ports.filter((_, i) => used[i]);
}

/** The main checkout's connection settings; every slot's are derived from them. */
function mainUrls() {
  const required = ["apps/api/.env", "apps/web/.env", "packages/devops-cli/.env"];
  const missing = required.filter((f) => !fs.existsSync(path.join(mainRoot, f)));
  if (missing.length) {
    throw new StackError(
      `the main checkout has no ${missing.join(", ")}`,
      `create it in ${mainRoot} from its .env.example`
    );
  }
  const env = parseEnv(fs.readFileSync(path.join(mainRoot, "apps/api/.env"), "utf8"));
  for (const key of ["DATABASE_URL", "REDIS_URL"]) {
    if (!env[key]) throw new StackError(`${mainRoot}/apps/api/.env has no ${key}`, "set it there");
    assertLocalServer(key, env[key]);
  }
  return {
    databaseUrl: env.DATABASE_URL,
    testDatabaseUrl: DEFAULT_TEST_DATABASE_URL,
    redisUrl: env.REDIS_URL,
    oauthRedirectUris: {
      GOOGLE_OAUTH_REDIRECT_URI: env.GOOGLE_OAUTH_REDIRECT_URI,
      MICROSOFT_OAUTH_REDIRECT_URI: env.MICROSOFT_OAUTH_REDIRECT_URI,
    },
  };
}

/** Database clients come from the main checkout: a new worktree has none yet,
 *  and a removed one never will. */
function mainRequire(name) {
  try {
    return createRequire(path.join(mainRoot, "apps/api/package.json"))(name);
  } catch {
    throw new StackError(`can't load ${name} from ${mainRoot}`, `run npm install in ${mainRoot}`);
  }
}

/** Runs `fn` on the server `url` names, connected to its `postgres` database. */
async function onServer(url, fn) {
  const postgres = mainRequire("postgres");
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const sql = postgres(admin.href, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

const databaseExists = (url, name) =>
  onServer(url, async (sql) => (await sql`SELECT 1 FROM pg_database WHERE datname = ${name}`).length > 0);

async function onRedis(url, n, fn) {
  const { Redis } = mainRequire("ioredis");
  const redis = new Redis(redisUrlFor(url, n), { lazyConnect: true, retryStrategy: () => null });
  if (redis.options.db !== n) {
    throw new StackError(`Redis would use database ${redis.options.db}, not ${n}`, "report this as a bug");
  }
  redis.on("error", () => {});
  try {
    await redis.connect();
    return await fn(redis);
  } finally {
    redis.disconnect();
  }
}

/** What a slot's databases and Redis number already hold, in words. */
async function leftovers(cfg, main) {
  const [dev, test, keys] = await Promise.all([
    databaseExists(main.databaseUrl, cfg.database),
    databaseExists(main.testDatabaseUrl, cfg.testDatabase),
    onRedis(main.redisUrl, cfg.redisDb, (r) => r.dbsize()),
  ]);
  return [
    dev && `database ${cfg.database}`,
    test && `database ${cfg.testDatabase}`,
    keys > 0 && `${keys} keys in Redis ${cfg.redisDb}`,
  ].filter(Boolean);
}

async function checkServices(main) {
  const services = [
    ["Postgres", main.databaseUrl, 5432],
    ["the test Postgres", main.testDatabaseUrl, 5432],
    ["Redis", main.redisUrl, 6379],
  ];
  const down = await Promise.all(
    services.map(async ([name, href, port]) => {
      const url = new URL(href);
      const at = [url.hostname, Number(url.port) || port];
      return (await answers(...at)) ? null : `${name} (${at.join(":")})`;
    })
  );
  const missing = down.filter(Boolean);
  if (missing.length) {
    throw new StackError(
      `can't reach ${missing.join(" or ")}`,
      "start the services: docker compose up -d postgres postgres-test redis"
    );
  }
}

// ── Commands ────────────────────────────────────────────────────────────────

const say = (text) => console.log(`[worktree] ${text}`);

/** `slotEnv` is set explicitly, so a DATABASE_URL exported in the shell can't
 *  send a migration to the main database. */
function run(label, command, args, slotEnv = {}, fix = "fix the error above") {
  say(label);
  const { status } = spawnSync(command, args, {
    cwd: root,
    env: { ...process.env, ...slotEnv },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (status !== 0) {
    throw new StackError(`${label} failed`, `${fix}, then run the same command again`);
  }
}

const isInstalled = () => {
  const installed = path.join(root, "node_modules/.package-lock.json");
  return (
    fs.existsSync(installed) &&
    fs.statSync(installed).mtimeMs >= fs.statSync(path.join(root, "package-lock.json")).mtimeMs
  );
};

async function claim(main) {
  const { slot, isNew } = claimSlot(slotDir, root);
  const cfg = slotConfig(slot);
  try {
    // An earlier run writes the env files before it creates a database, so
    // data without them is from a removed worktree.
    if (isNew || !fs.existsSync(path.join(root, "apps/api/.env"))) {
      const held = await leftovers(cfg, main);
      if (held.length) {
        throw new StackError(
          `slot ${slot} still holds ${held.join(", ")}`,
          `if no worktree uses it, in this clone or another: npm run worktree:down -- ${slot}`
        );
      }
    }
    if (isNew) {
      const busy = await portsInUse(portsOf(cfg));
      if (busy.length) {
        throw new StackError(
          `slot ${slot} needs port ${busy.join(", ")}, which is in use`,
          "stop whatever is using it, then run this again"
        );
      }
    }
  } catch (err) {
    if (isNew) releaseSlot(slotDir, slot);
    throw err;
  }
  return cfg;
}

// ── Test sign-in ────────────────────────────────────────────────────────────

const TEST_USER_KEYS = ["", "_ADMIN", "_MEMBER"].flatMap((who) => [
  `E2E_AUTH0_USERNAME${who}`,
  `E2E_AUTH0_PASSWORD${who}`,
]);

/** `--e2e` needs the test users' credentials, from the worktree's own file or
 *  the main checkout's; checked before any work. */
function checkTestUsers() {
  const [own, main] = [root, mainRoot].map((at) => {
    const file = path.join(at, "packages/e2e/.env");
    return fs.existsSync(file) ? parseEnv(fs.readFileSync(file, "utf8")) : {};
  });
  const missing = TEST_USER_KEYS.filter((key) => !own[key] && !main[key]);
  if (missing.length) {
    throw new StackError(
      `${mainRoot}/packages/e2e/.env has no ${missing.join(", ")}`,
      "see packages/e2e/README.md"
    );
  }
}

/** This slot's dev stack, started in its own process group so that stopping it
 *  reaches every server. */
function devStack(cfg) {
  let child;
  const isUp = async () => {
    if ((await portsInUse([cfg.webPort, cfg.apiPort])).length === 0) return false;
    // Something answers: only this checkout's own stack will do.
    await checkStack({ cfg, root, readCheckout });
    return true;
  };
  const start = async () => {
    say(`starting the stack (log: ${cfg.logPath})`);
    const log = fs.openSync(cfg.logPath, "w");
    child = spawn("npm", ["run", "dev"], {
      cwd: root,
      detached: true,
      stdio: ["ignore", log, log],
    });
    fs.closeSync(log);
    for (const deadline = Date.now() + 180_000; ; await sleep(1000)) {
      const ready = await checkStack({ cfg, root, readCheckout }).catch(() => null);
      if (ready) return;
      if (child.exitCode !== null || Date.now() > deadline) {
        throw new StackError("the stack didn't start", `read ${cfg.logPath}`);
      }
    }
  };
  const stop = async () => {
    if (!child) return;
    say("stopping the stack");
    for (const signal of ["SIGTERM", "SIGKILL"]) {
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The group is already gone.
      }
      for (let i = 0; i < 15; i += 1) {
        if ((await portsInUse(portsOf(cfg))).length === 0) return;
        await sleep(1000);
      }
    }
    throw new StackError("the stack didn't stop", `stop what holds its ports: ${portsOf(cfg)}`);
  };
  return { isUp, start, stop };
}

/** The users' rows are created by signing in, so the org comes second. */
async function setUpTestOrg(cfg, slotEnv) {
  const stack = devStack(cfg);
  const interrupted = () => stack.stop().finally(() => process.exit(1));
  process.once("SIGINT", interrupted);
  process.once("SIGTERM", interrupted);
  await withStack(stack, async () => {
    const e2e = (label, script, fix) =>
      run(label, "npm", ["run", "--workspace", "@portalai/e2e", script], slotEnv, fix);
    e2e(
      "signing in the test users",
      "e2e:auth:all",
      `if Auth0 refused the callback, add http://localhost:${cfg.webPort} to the local tenant (docs/AUTH0_CLI_OPS.md)`
    );
    e2e("creating the e2e-fixture org", "e2e:seed");
  });
}

async function up(flag) {
  if (root === mainRoot) {
    throw new StackError(
      "this is the main checkout, which already has its own stack",
      "run this inside a worktree: git worktree add .claude/worktrees/<name>"
    );
  }
  const main = mainUrls();
  if (flag) checkTestUsers();
  await checkServices(main);
  const cfg = await claim(main);
  say(`slot ${cfg.slot}`);

  const files = envFilesFor(cfg, main);
  for (const { file, copy, keys } of files) {
    const wrote = writeEnvFile({
      source: copy ? path.join(mainRoot, file) : null,
      target: path.join(root, file),
      keys,
      // An earlier run may have copied the file before the test users existed.
      fill: flag && file === "packages/e2e/.env" ? TEST_USER_KEYS : [],
    });
    if (wrote) say(`wrote ${file}`);
  }
  const keysOf = (file) => files.find((f) => f.file === file).keys;
  const slotEnv = { ...keysOf("apps/api/.env"), ...keysOf("packages/e2e/.env") };

  if (!isInstalled()) run("installing packages", "npm", ["ci", "--no-audit", "--no-fund"]);
  run("building shared packages", "npx", [
    "turbo",
    "run",
    "build",
    "--filter=@portalai/devops-cli...",
    "--filter=@portalai/spreadsheet-parsing...",
    "--output-logs=errors-only",
  ]);

  for (const [url, name] of [
    [main.databaseUrl, cfg.database],
    [main.testDatabaseUrl, cfg.testDatabase],
  ]) {
    assertSlotTarget(name, cfg.slot);
    if (await databaseExists(url, name)) continue;
    await onServer(url, (sql) => sql.unsafe(`CREATE DATABASE "${name}"`));
    say(`created database ${name}`);
  }
  run(
    "migrating, seeding and applying tiers",
    process.execPath,
    ["packages/devops-cli/dist/bin.js", "local", "provision", "--env", "local", "--yes"],
    slotEnv
  );
  if (flag) await setUpTestOrg(cfg, slotEnv);

  say(`ready. Start it with: npm run dev
  web   http://localhost:${cfg.webPort}
  api   http://localhost:${cfg.apiPort}
  site  http://localhost:${cfg.sitePort}
  data  ${cfg.database}, tests ${cfg.testDatabase}, Redis ${cfg.redisDb}`);
}

async function status() {
  const slots = readSlots(slotDir);
  if (slots.length === 0) return say("no worktree has a slot");
  for (const { slot, path: at } of slots) {
    const cfg = slotConfig(slot);
    const exists = at && fs.existsSync(at);
    const running = (await portsInUse([cfg.webPort, cfg.apiPort])).length > 0;
    let branch = "-";
    try {
      if (exists) branch = git(at, "rev-parse", "--abbrev-ref", "HEAD");
    } catch {
      // The folder is there but isn't a checkout any more.
    }
    const state = [running ? "running" : "stopped", !exists && "folder missing"];
    console.log(
      `${slot}  http://localhost:${cfg.webPort}  ${state.filter(Boolean).join(", ")}  ${branch}  ${at ?? "(unreadable)"}`
    );
  }
}

/** The env files `up` wrote and the sign-ins made against this slot's port.
 *  Left behind, they would point here after another worktree takes the slot. */
function removeEnvFiles(at) {
  const auth = path.join(at, "packages/e2e/.auth");
  const states = fs.existsSync(auth)
    ? fs.readdirSync(auth).filter((f) => f.endsWith("storageState.json"))
    : [];
  const placeholder = { databaseUrl: "x://x", testDatabaseUrl: "x://x", redisUrl: "x://x" };
  for (const file of [
    ...envFilesFor(slotConfig(1), placeholder).map((f) => f.file),
    ...states.map((f) => `packages/e2e/.auth/${f}`),
  ]) {
    fs.rmSync(path.join(at, file), { force: true });
  }
}

async function down(arg) {
  const slot = arg === undefined ? undefined : Number(arg);
  if (slot === undefined && root === mainRoot) {
    throw new StackError("the main checkout has no slot", "name one: npm run worktree:down -- <slot>");
  }
  const main = mainUrls();
  const removed = await downSlot({
    dir: slotDir,
    cwdRoot: root,
    slot,
    deps: {
      portsInUse,
      // Without FORCE: a database someone is connected to stops the command.
      dropDatabase: (kind, name) =>
        onServer(kind === "dev" ? main.databaseUrl : main.testDatabaseUrl, (sql) =>
          sql.unsafe(`DROP DATABASE IF EXISTS "${name}"`)
        ),
      clearRedis: (n) => onRedis(main.redisUrl, n, (r) => r.flushdb()),
      removeEnvFiles,
    },
  });
  say(removed ? `slot ${removed} is free` : "this worktree has no slot; nothing to remove");
}

/** This checkout's slot, or the main ports when it has none. */
function ownConfig() {
  const slot = root === mainRoot ? undefined : slotOf(slotDir, root);
  return slot ? slotConfig(slot) : MAIN_CONFIG;
}

const logPath = () => console.log(ownConfig().logPath);

async function readCheckout(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  } catch {
    return null;
  }
  // A dev server without the route answers with the app's page.
  const body = await res.json().catch(() => ({}));
  const checkout = body.payload ? body.payload.checkout : body;
  return checkout?.path ? checkout : undefined;
}

async function check() {
  console.log(await checkStack({ cfg: ownConfig(), root, readCheckout }));
}

const COMMANDS = { up: [up, 1], status: [status, 0], down: [down, 1], check: [check, 0], "log-path": [logPath, 0] };

const [name, ...args] = process.argv.slice(2);
const [command, maxArgs] = COMMANDS[name] ?? [];
const badSlot = name === "down" && args.length > 0 && !SLOTS.includes(Number(args[0]));
const badFlag = name === "up" && args.length > 0 && args[0] !== "--e2e";
if (!command || args.length > maxArgs || badSlot || badFlag) {
  console.error("usage: npm run worktree:up [-- --e2e] | worktree:status | worktree:down [-- <slot 1-8>] | worktree:check");
  process.exit(2);
}
try {
  await command(...args);
} catch (err) {
  console.error(`[worktree] ${err.message}`);
  if (err.fix) console.error(`[worktree] ${err.fix}`);
  process.exit(1);
}
