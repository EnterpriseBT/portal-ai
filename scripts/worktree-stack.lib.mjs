/**
 * The rules behind `npm run worktree:*` (#1237): which slot a worktree holds,
 * what that slot's stack uses, and what may be removed. Everything a slot uses
 * comes from its number, so nothing else is stored. Tested by
 * scripts/worktree-stack.self-test.mjs.
 */

import fs from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/** Bounded by Auth0, which needs each web address listed, and by Redis's 16
 *  databases (the main stack uses 0, the e2e stack 5, the job redispatch
 *  integration suite 6). */
export const SLOTS = [1, 2, 3, 4, 5, 6, 7, 8];

/** A failure the user can act on: `message` says what, `fix` what to run. */
export class StackError extends Error {
  constructor(message, fix) {
    super(message);
    this.fix = fix;
  }
}

// ── Slots ───────────────────────────────────────────────────────────────────

export const MAIN_CONFIG = {
  slot: 0,
  webPort: 3000,
  apiPort: 3001,
  sitePort: 3002,
  coreStorybookPort: 7006,
  webStorybookPort: 7007,
  database: "portal_ai",
  testDatabase: "portal_ai_test",
  redisDb: 0,
  logPath: "/tmp/portalai-dev.log",
};

export function slotConfig(n) {
  if (!SLOTS.includes(n)) {
    throw new StackError(`"${n}" isn't a slot`, `use a number from 1 to ${SLOTS.length}`);
  }
  return {
    slot: n,
    webPort: MAIN_CONFIG.webPort + 10 * n,
    apiPort: MAIN_CONFIG.apiPort + 10 * n,
    sitePort: MAIN_CONFIG.sitePort + 10 * n,
    coreStorybookPort: MAIN_CONFIG.coreStorybookPort + 10 * n,
    webStorybookPort: MAIN_CONFIG.webStorybookPort + 10 * n,
    database: `portal_ai_w${n}`,
    testDatabase: `portal_ai_test_w${n}`,
    redisDb: 7 + n,
    logPath: `/tmp/portalai-dev-w${n}.log`,
  };
}

export const portsOf = (cfg) =>
  Object.entries(cfg)
    .filter(([key]) => key.endsWith("Port"))
    .map(([, port]) => port);

/** Throws unless `target` is slot `n`'s own database name or Redis number.
 *  Every drop and every clear goes through this. */
export function assertSlotTarget(target, n) {
  const { database, testDatabase, redisDb } = slotConfig(n);
  if (![database, testDatabase, redisDb].includes(target)) {
    throw new StackError(
      `refusing to touch "${target}": it isn't slot ${n}'s`,
      "report this as a bug; nothing was removed"
    );
  }
}

// ── Slot files ──────────────────────────────────────────────────────────────

const slotFile = (dir, n) => path.join(dir, `${n}.json`);

/** Every claimed slot, lowest first. A file that can't be read still counts
 *  as held, with a null `path`: another run may be writing it. */
export function readSlots(dir) {
  return SLOTS.flatMap((slot) => {
    let text;
    try {
      text = fs.readFileSync(slotFile(dir, slot), "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
    try {
      return [{ slot, path: JSON.parse(text).path ?? null }];
    } catch {
      return [{ slot, path: null }];
    }
  });
}

export const slotOf = (dir, root) => readSlots(dir).find((s) => s.path === root)?.slot;

export const releaseSlot = (dir, n) => fs.rmSync(slotFile(dir, n), { force: true });

/**
 * The slot `root` holds, claiming the lowest free one if it has none. The file
 * is created exclusively, so two worktrees starting together can't share one.
 * `beforeWrite` is a test seam for that race.
 */
export function claimSlot(dir, root, { beforeWrite } = {}) {
  const held = slotOf(dir, root);
  if (held) return { slot: held, isNew: false };

  fs.mkdirSync(dir, { recursive: true });
  const record = { path: root, createdAt: new Date().toISOString() };
  for (const slot of SLOTS) {
    beforeWrite?.(slot);
    try {
      fs.writeFileSync(slotFile(dir, slot), JSON.stringify({ slot, ...record }, null, 2), {
        flag: "wx",
      });
    } catch (err) {
      if (err.code === "EEXIST") continue;
      throw err;
    }
    // Two runs for one worktree can each claim a slot: both keep the lower.
    const lowest = slotOf(dir, root);
    if (lowest !== slot) {
      releaseSlot(dir, slot);
      return { slot: lowest, isNew: false };
    }
    return { slot, isNew: true };
  }
  const holders = readSlots(dir).map((s) => `  ${s.slot}: ${s.path ?? "(unreadable)"}`);
  throw new StackError(
    `all ${SLOTS.length} slots are taken:\n${holders.join("\n")}`,
    "remove one: npm run worktree:down -- <slot>"
  );
}

// ── Env files ───────────────────────────────────────────────────────────────

/** The same server with another database name or number. */
function withPath(url, name) {
  const next = new URL(url);
  next.pathname = `/${name}`;
  return next.href;
}

/** The same Redis with database `n`. ioredis prefers a number in the URL, path
 *  or `?db=`, over its `db` option, so the URL itself must name the slot's. */
export function redisUrlFor(url, n) {
  const next = new URL(url);
  next.searchParams.delete("db");
  return withPath(next.href, n);
}

/** Throws unless `url` names a server on this machine or a compose service:
 *  slots create, drop and clear data there. */
export function assertLocalServer(key, url) {
  const { hostname } = new URL(url);
  const isLocal =
    /^(127\.[\d.]+|\[::1\]|host\.docker\.internal)$/.test(hostname) || !/[.:]/.test(hostname);
  if (!isLocal) {
    throw new StackError(
      `the main checkout's ${key} names ${hostname}, which isn't a local server`,
      "point it at the local one; worktree stacks never use a remote server"
    );
  }
}

/** `keys` whose URL is on this machine, moved to `port`. Any other value, an
 *  ngrok address or none, is left out, so the copied line stays as it is. */
function localUrlsOnPort(keys, port) {
  return Object.fromEntries(
    Object.entries(keys).flatMap(([key, value]) => {
      const url = URL.parse(value ?? "");
      if (!url || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) return [];
      url.port = String(port);
      return [[key, url.href]];
    })
  );
}

/** Each env file a slot's stack reads and the keys the slot owns in it. A file
 *  with `copy: false` holds only those keys. */
export function envFilesFor(cfg, main) {
  const url = (port) => `http://localhost:${port}`;
  const databaseUrl = withPath(main.databaseUrl, cfg.database);
  const redisUrl = redisUrlFor(main.redisUrl, cfg.redisDb);
  return [
    {
      file: "apps/api/.env",
      copy: true,
      keys: {
        PORT: String(cfg.apiPort),
        CORS_ORIGIN: `${url(cfg.webPort)},${url(cfg.apiPort)}`,
        WEB_APP_URL: url(cfg.webPort),
        PUBLIC_API_BASE_URL: url(cfg.apiPort),
        ...localUrlsOnPort(main.oauthRedirectUris ?? {}, cfg.apiPort),
        DATABASE_URL: databaseUrl,
        REDIS_URL: redisUrl,
        DEV_TUNNEL: "off",
      },
    },
    {
      file: "apps/api/.env.test",
      copy: false,
      keys: {
        INTEGRATION_TEST_DATABASE_URL: withPath(main.testDatabaseUrl, cfg.testDatabase),
        REDIS_URL: redisUrl,
      },
    },
    {
      file: "apps/web/.env",
      copy: true,
      keys: {
        WEB_PORT: String(cfg.webPort),
        API_PORT: String(cfg.apiPort),
        STORYBOOK_PORT: String(cfg.webStorybookPort),
        VITE_SITE_URL: url(cfg.sitePort),
      },
    },
    {
      file: "apps/site/.env",
      copy: false,
      keys: { SITE_PORT: String(cfg.sitePort), SITE_APP_URL: url(cfg.webPort) },
    },
    {
      file: "packages/core/.env",
      copy: false,
      keys: { STORYBOOK_PORT: String(cfg.coreStorybookPort) },
    },
    { file: "packages/devops-cli/.env", copy: true, keys: { DATABASE_URL: databaseUrl } },
    { file: "packages/admin-cli/.env", copy: true, keys: { DATABASE_URL: databaseUrl } },
    { file: "packages/e2e/.env", copy: true, keys: { E2E_BASE_URL: url(cfg.webPort) } },
  ];
}

/**
 * Sets `keys` in `target`, starting from `source` when it doesn't exist yet.
 * A `fill` key is taken from `source` only while `target` has no value for it.
 * Every other line is kept, so a second run changes nothing. A symlink is
 * replaced by a copy: writing through it would change the main checkout's
 * file. Returns whether it wrote.
 */
export function writeEnvFile({ source, target, keys, fill = [] }) {
  const read = (file) => (file && fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null);
  const before = read(target);
  const isLink = fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
  const from = read(source) ?? "";
  let text = before ?? from;
  const linesOf = (key) => new RegExp(`^[ \\t]*(?:export[ \\t]+)?${key}[ \\t]*=.*$`, "gm");
  const set = (key, line) => {
    if (linesOf(key).test(text)) text = text.replace(linesOf(key), () => line);
    else text += `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`;
  };
  for (const key of fill) {
    const line = from.match(linesOf(key))?.at(-1);
    if (line && !parseEnv(text)[key]) set(key, line);
  }
  for (const [key, value] of Object.entries(keys)) set(key, `${key}=${value}`);
  if (text === before && !isLink) return false;
  if (isLink) fs.unlinkSync(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, text, { mode: 0o600 });
  return true;
}

// ── Teardown ────────────────────────────────────────────────────────────────

/**
 * Removes a slot's data and frees it. `slot` is the one named on the command
 * line, or undefined for `cwdRoot`'s own. Returns the slot removed, or null if
 * there was none. The slot file goes last, so a failure can be run again.
 */
export async function downSlot({ dir, cwdRoot, slot, deps }) {
  const n = slot ?? slotOf(dir, cwdRoot);
  if (n === undefined) return null;
  const cfg = slotConfig(n);
  const record = readSlots(dir).find((s) => s.slot === n);

  if (record && !record.path) {
    throw new StackError(
      `can't read who holds slot ${n}`,
      `check ${slotFile(dir, n)}; if no worktree uses the slot, delete it and run this again`
    );
  }
  const root = record?.path;
  if (root && root !== cwdRoot && fs.existsSync(root)) {
    throw new StackError(
      `slot ${n} belongs to ${root}, which still exists`,
      `run npm run worktree:down in that folder`
    );
  }
  const busy = await deps.portsInUse(portsOf(cfg));
  if (busy.length) {
    throw new StackError(
      `slot ${n}'s stack is running (port ${busy.join(", ")} in use)`,
      "stop it, then run this again"
    );
  }

  for (const [kind, name] of [
    ["dev", cfg.database],
    ["test", cfg.testDatabase],
  ]) {
    assertSlotTarget(name, n);
    await deps.dropDatabase(kind, name);
  }
  assertSlotTarget(cfg.redisDb, n);
  await deps.clearRedis(cfg.redisDb);
  if (root && fs.existsSync(root)) deps.removeEnvFiles(root);
  releaseSlot(dir, n);
  return n;
}

// ── Which checkout serves a stack ───────────────────────────────────────────

/**
 * The web URL of `root`'s own stack. Throws unless both servers on its ports
 * run from `root`. `readCheckout(url)` returns what a server reports: null when
 * it isn't running, undefined when it doesn't say.
 */
export async function checkStack({ cfg, root, readCheckout }) {
  const webUrl = `http://localhost:${cfg.webPort}`;
  const servers = await Promise.all(
    [
      ["API", `http://localhost:${cfg.apiPort}/api/health`, cfg.apiPort],
      ["web", `${webUrl}/__checkout`, cfg.webPort],
    ].map(async ([name, url, port]) => ({ name, port, checkout: await readCheckout(url) }))
  );
  const down = servers.filter((s) => s.checkout === null);
  if (down.length) {
    const names = down.map((s) => s.name).join(" and ");
    const ports = down.map((s) => s.port).join(", ");
    throw new StackError(
      `${names} (port ${ports}) ${down.length > 1 ? "aren't" : "isn't"} running`,
      `start this checkout's stack: npm run dev:agent in ${root}`
    );
  }
  for (const { name, port, checkout } of servers) {
    if (!checkout) {
      throw new StackError(
        `the ${name} server on port ${port} doesn't say which checkout it serves`,
        "stop it and start this checkout's own: npm run dev:agent"
      );
    }
    if (checkout.path !== root) {
      throw new StackError(
        `the ${name} server on port ${port} serves ${checkout.path} (${checkout.branch ?? "detached HEAD"}), not ${root}`,
        "in a worktree, run npm run worktree:up, then npm run dev:agent"
      );
    }
  }
  return webUrl;
}

/** Runs `work` against a running stack. One that was already up is left up;
 *  one started for this is stopped again, whether or not `work` succeeds. */
export async function withStack({ isUp, start, stop }, work) {
  if (await isUp()) return work();
  try {
    await start();
    return await work();
  } finally {
    await stop();
  }
}
