#!/usr/bin/env node
/**
 * Tests for scripts/worktree-stack.lib.mjs (#1237). They touch only a temporary
 * folder: databases, Redis and ports are passed in as fakes.
 *
 * Usage: npm run lint:worktree-stack
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
  readSlots,
  redisUrlFor,
  releaseSlot,
  slotConfig,
  withStack,
  writeEnvFile,
} from "./worktree-stack.lib.mjs";

const MAIN_ENVS = {
  databaseUrl: "postgresql://me:p%40ss@db-host:5432/portal_ai?sslmode=disable",
  testDatabaseUrl: "postgresql://me:pw@test-host:5432/portal_ai_test",
  redisUrl: "redis://:secret@cache:6379",
};

/** Fakes for `downSlot`, recording what it did, in order. */
function fakeDeps(over = {}) {
  const calls = [];
  return {
    calls,
    deps: {
      portsInUse: async () => [],
      dropDatabase: async (kind, name) => void calls.push(`drop ${kind} ${name}`),
      clearRedis: async (n) => void calls.push(`clear ${n}`),
      removeEnvFiles: (root) => void calls.push(`env ${root}`),
      ...over,
    },
  };
}

const down = (dir, cwdRoot, slot, deps) => downSlot({ dir, cwdRoot, slot, deps });

/** Runs `withStack` over a stack that is up or not, recording each step. */
async function stackRun({ up, work = async () => {} }) {
  const calls = [];
  const step = (name) => async () => void calls.push(name);
  const run = withStack({ isUp: async () => up, start: step("start"), stop: step("stop") }, async () => {
    calls.push("work");
    await work();
  });
  return { calls, error: await run.then(() => null, (err) => err) };
}

/** `checkStack` for slot 1 in /mine, with what the API and web report. */
const check = (api, web) =>
  checkStack({
    cfg: slotConfig(1),
    root: "/mine",
    readCheckout: async (url) => (url.includes("3011") ? api : web),
  });
const at = (root) => ({ path: root, branch: "feat/1-x" });

const CASES = {
  "slots 1 and 8 have the documented values": () => {
    assert.deepEqual(slotConfig(1), {
      slot: 1,
      webPort: 3010,
      apiPort: 3011,
      sitePort: 3012,
      coreStorybookPort: 7016,
      webStorybookPort: 7017,
      database: "portal_ai_w1",
      testDatabase: "portal_ai_test_w1",
      redisDb: 8,
      logPath: "/tmp/portalai-dev-w1.log",
    });
    assert.equal(slotConfig(8).apiPort, 3081);
    assert.equal(slotConfig(8).redisDb, 15);
  },

  "a slot outside 1-8 is refused": () => {
    for (const n of [0, 9, 1.5, "1", undefined]) {
      assert.throws(() => slotConfig(n), StackError);
    }
  },

  "no two checkouts share a value": () => {
    const all = [MAIN_CONFIG, ...SLOTS.map(slotConfig)].flatMap((c) =>
      Object.entries(c)
        .filter(([key]) => key !== "slot")
        // Ports share one number space; the rest are each their own kind.
        .map(([key, value]) => (key.endsWith("Port") ? `port ${value}` : `${key} ${value}`))
    );
    assert.equal(new Set(all).size, all.length);
    // The e2e stack's Redis (packages/e2e/scripts/e2e-stack.sh) and the job
    // redispatch suite's, which empties its queue.
    assert.ok(!SLOTS.some((n) => [5, 6].includes(slotConfig(n).redisDb)));
  },

  "a claim takes the lowest free slot": (dir) => {
    assert.deepEqual(claimSlot(dir, "/a"), { slot: 1, isNew: true });
    assert.deepEqual(claimSlot(dir, "/b"), { slot: 2, isNew: true });
    releaseSlot(dir, 1);
    assert.deepEqual(claimSlot(dir, "/c"), { slot: 1, isNew: true });
  },

  "the same path keeps its slot": (dir) => {
    claimSlot(dir, "/a");
    claimSlot(dir, "/b");
    assert.deepEqual(claimSlot(dir, "/b"), { slot: 2, isNew: false });
  },

  "a slot file that can't be read is held, not taken": (dir) => {
    fs.writeFileSync(path.join(dir, "1.json"), "");
    assert.equal(claimSlot(dir, "/a").slot, 2);
    assert.equal(readSlots(dir)[0].path, null);
  },

  "two claims for one path keep the lower slot": (dir) => {
    const mine = JSON.stringify({ slot: 1, path: "/a", createdAt: "x" });
    // Another run for /a claims slot 1 between this one's read and its write.
    const got = claimSlot(dir, "/a", {
      beforeWrite: (n) => n === 1 && fs.writeFileSync(path.join(dir, "1.json"), mine),
    });
    assert.deepEqual(got, { slot: 1, isNew: false });
    assert.deepEqual(readSlots(dir).map((s) => s.slot), [1]);
  },

  "with every slot taken, the error lists who holds them": (dir) => {
    for (const n of SLOTS) claimSlot(dir, `/w${n}`);
    assert.throws(() => claimSlot(dir, "/late"), /\/w1[\s\S]*\/w8/);
  },

  "env values keep the main host and password, and change only the name": () => {
    const files = Object.fromEntries(
      envFilesFor(slotConfig(2), MAIN_ENVS).map((f) => [f.file, f.keys])
    );
    const api = files["apps/api/.env"];
    assert.equal(
      api.DATABASE_URL,
      "postgresql://me:p%40ss@db-host:5432/portal_ai_w2?sslmode=disable"
    );
    assert.equal(api.REDIS_URL, "redis://:secret@cache:6379/9");
    assert.equal(api.WEB_APP_URL, "http://localhost:3020");
    assert.equal(api.DEV_TUNNEL, "off");
    assert.equal(
      files["apps/api/.env.test"].INTEGRATION_TEST_DATABASE_URL,
      "postgresql://me:pw@test-host:5432/portal_ai_test_w2"
    );
    for (const f of ["packages/devops-cli/.env", "packages/admin-cli/.env"]) {
      assert.equal(files[f].DATABASE_URL, api.DATABASE_URL);
    }
    assert.equal(files["packages/e2e/.env"].E2E_BASE_URL, "http://localhost:3020");
  },

  "a local OAuth callback moves to the slot's API; any other is left alone": () => {
    const callbacks = (google, microsoft) => {
      const main = {
        ...MAIN_ENVS,
        oauthRedirectUris: {
          GOOGLE_OAUTH_REDIRECT_URI: google,
          MICROSOFT_OAUTH_REDIRECT_URI: microsoft,
        },
      };
      const { keys } = envFilesFor(slotConfig(2), main).find((f) => f.file === "apps/api/.env");
      return Object.fromEntries(Object.entries(keys).filter(([key]) => key.includes("OAUTH")));
    };
    assert.deepEqual(
      callbacks(
        "http://localhost:3001/api/connectors/google-sheets/callback",
        "http://127.0.0.1:3001/api/connectors/microsoft-excel/callback"
      ),
      {
        GOOGLE_OAUTH_REDIRECT_URI: "http://localhost:3021/api/connectors/google-sheets/callback",
        MICROSOFT_OAUTH_REDIRECT_URI: "http://127.0.0.1:3021/api/connectors/microsoft-excel/callback",
      }
    );
    assert.deepEqual(callbacks("https://me.ngrok.app/api/callback", ""), {});
    assert.deepEqual(callbacks(undefined, "not a url"), {});
  },

  "writing an env file sets its keys, keeps other lines, and settles": (dir) => {
    const source = path.join(dir, "main.env");
    const target = path.join(dir, "sub", ".env");
    fs.writeFileSync(
      source,
      '# comment\nPORT=3001\nSECRET="a b"\n#WEB_APP_URL=no\nPORT = 9\n'
    );
    const keys = { PORT: "3011", WEB_APP_URL: "http://localhost:3010" };
    assert.equal(writeEnvFile({ source, target, keys }), true);
    const text = fs.readFileSync(target, "utf8");
    assert.equal(
      text,
      '# comment\nPORT=3011\nSECRET="a b"\n#WEB_APP_URL=no\nPORT=3011\nWEB_APP_URL=http://localhost:3010\n'
    );
    assert.equal(fs.statSync(target).mode & 0o777, 0o600);
    assert.equal(writeEnvFile({ source, target, keys }), false);

    // A line added by hand stays, and the source isn't copied again.
    fs.appendFileSync(target, "MINE=1\n");
    assert.equal(writeEnvFile({ source, target, keys }), false);
    assert.match(fs.readFileSync(target, "utf8"), /MINE=1/);
  },

  "a key the target has no value for is filled from the source, line for line": (dir) => {
    const source = path.join(dir, "main.env");
    const target = path.join(dir, "wt.env");
    fs.writeFileSync(source, "USER=me\nPASS='a#b $c'\nOTHER=1\n");
    fs.writeFileSync(target, "USER=mine\nPASS=\nURL=x\n");
    const args = { source, target, keys: { URL: "y" }, fill: ["USER", "PASS"] };
    assert.equal(writeEnvFile(args), true);
    assert.equal(fs.readFileSync(target, "utf8"), "USER=mine\nPASS='a#b $c'\nURL=y\n");
    assert.equal(writeEnvFile(args), false);
  },

  "a linked env file becomes the worktree's own copy": (dir) => {
    const source = path.join(dir, "main.env");
    const target = path.join(dir, "wt.env");
    fs.writeFileSync(source, "PORT=3001\nKEEP=1\n");
    fs.symlinkSync(source, target);
    assert.equal(writeEnvFile({ source, target, keys: { PORT: "3011" } }), true);
    assert.equal(fs.readFileSync(source, "utf8"), "PORT=3001\nKEEP=1\n");
    assert.equal(fs.lstatSync(target).isSymbolicLink(), false);
    assert.equal(fs.readFileSync(target, "utf8"), "PORT=3011\nKEEP=1\n");
  },

  "the Redis number replaces any the URL already names": () => {
    for (const url of ["redis://r:6379", "redis://r:6379/", "redis://r:6379/0", "redis://r:6379?db=2"]) {
      assert.equal(redisUrlFor(url, 8), "redis://r:6379/8", url);
    }
    assert.equal(redisUrlFor("rediss://:p%40s@r:6379/3", 9), "rediss://:p%40s@r:6379/9");
  },

  "only a server on this machine is used": () => {
    for (const host of ["localhost", "127.0.0.1", "[::1]", "postgres", "host.docker.internal"]) {
      assertLocalServer("DATABASE_URL", `postgresql://u:p@${host}:5432/x`);
    }
    for (const host of ["db.abc.us-east-1.rds.amazonaws.com", "10.0.0.4"]) {
      assert.throws(
        () => assertLocalServer("DATABASE_URL", `postgresql://u:secret@${host}:5432/x`),
        (err) => err.message.includes(host) && !err.message.includes("secret")
      );
    }
  },

  "only a slot's own database and Redis can be named": () => {
    assertSlotTarget("portal_ai_w3", 3);
    assertSlotTarget("portal_ai_test_w3", 3);
    assertSlotTarget(10, 3);
    for (const target of [
      "portal_ai",
      "portal_ai_test",
      "postgres",
      "portal_ai_w4",
      "portal_ai_w33",
      'portal_ai_w3"; DROP DATABASE portal_ai; --',
      0,
      5,
      11,
      "10",
      undefined,
    ]) {
      assert.throws(() => assertSlotTarget(target, 3), StackError, String(target));
    }
    assert.throws(() => assertSlotTarget("portal_ai", 0), StackError);
  },

  "down does nothing for a worktree without a slot": async (dir) => {
    const { deps, calls } = fakeDeps();
    assert.equal(await down(dir, "/a", undefined, deps), null);
    assert.deepEqual(calls, []);
  },

  "down refuses a running stack, another live folder and an unreadable slot": async (dir) => {
    const live = path.join(dir, "live");
    fs.mkdirSync(live);
    claimSlot(dir, live);
    const running = fakeDeps({ portsInUse: async () => [3011] });
    await assert.rejects(down(dir, live, undefined, running.deps), /3011/);
    const other = fakeDeps();
    await assert.rejects(down(dir, "/elsewhere", 1, other.deps), /live/);
    fs.writeFileSync(path.join(dir, "2.json"), "");
    await assert.rejects(down(dir, live, 2, other.deps), /who holds slot 2/);
    assert.deepEqual([...running.calls, ...other.calls], []);
    assert.equal(readSlots(dir).length, 2);
  },

  "down frees the slot last, so a failure can be run again": async (dir) => {
    claimSlot(dir, "/gone");
    const failing = fakeDeps({
      clearRedis: async () => {
        throw new Error("redis is down");
      },
    });
    await assert.rejects(down(dir, "/elsewhere", 1, failing.deps), /redis is down/);
    assert.equal(readSlots(dir).length, 1);

    const { deps, calls } = fakeDeps();
    assert.equal(await down(dir, "/elsewhere", 1, deps), 1);
    assert.deepEqual(calls, ["drop dev portal_ai_w1", "drop test portal_ai_test_w1", "clear 8"]);
    assert.equal(readSlots(dir).length, 0);
  },

  "check passes when both servers run from this checkout": async () => {
    assert.equal(await check(at("/mine"), at("/mine")), "http://localhost:3010");
  },

  "check names another checkout serving these ports": async () => {
    await assert.rejects(check(at("/theirs"), at("/theirs")), /\/theirs.*feat\/1-x/);
  },

  "check catches a web server and API from different checkouts": async () => {
    await assert.rejects(check(at("/theirs"), at("/mine")), /API.*\/theirs/);
    await assert.rejects(check(at("/mine"), at("/theirs")), /web.*\/theirs/);
  },

  "check fails when a server is down or doesn't say": async () => {
    await assert.rejects(check(null, null), /API and web .*aren't running/);
    await assert.rejects(check(at("/mine"), null), /web .*isn't running/);
    await assert.rejects(check(undefined, at("/mine")), /API.*doesn't say/);
  },

  "--e2e uses a running stack and leaves it running": async () => {
    assert.deepEqual((await stackRun({ up: true })).calls, ["work"]);
  },

  "--e2e starts a stopped stack, and stops it even when the work fails": async () => {
    assert.deepEqual((await stackRun({ up: false })).calls, ["start", "work", "stop"]);
    const failed = await stackRun({
      up: false,
      work: async () => {
        throw new Error("sign-in failed");
      },
    });
    assert.deepEqual(failed.calls, ["start", "work", "stop"]);
    assert.match(failed.error.message, /sign-in failed/);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(CASES)) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "worktree-stack-"));
  try {
    await run(dir);
  } catch (err) {
    failed += 1;
    console.error(`✕ ${name}\n  ${err.message}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const total = Object.keys(CASES).length;
if (failed) {
  console.error(`worktree-stack self-test: ${failed} of ${total} case(s) failed`);
  process.exit(1);
}
console.log(`worktree-stack self-test: ${total} case(s) passed`);
