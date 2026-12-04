#!/usr/bin/env node
/**
 * Publish the web build to the hosted frontend bucket (#1131).
 *
 * Replaces `aws s3 sync apps/web/dist s3://<bucket> --delete` in both deploy
 * workflows, which deleted the previous build's chunks on every deploy (a tab
 * still on that build then failed its next lazy route) and set no
 * Cache-Control. In order:
 *   1. assets/ → `public, max-age=31536000, immutable`, never deleted here
 *      (hashed names: a changed file is a new key);
 *   2. everything else (index.html, version.json, config.js, …) → `no-cache`,
 *      always re-uploaded so the header is set from the first deploy on;
 *   3. a sync with --delete outside assets/ and deploy-manifests/ removes
 *      stale entry files;
 *   4. a manifest of this build's asset keys → deploy-manifests/<time>.json;
 *   5. prune (see planPrune): delete assets/ keys no build live in the last
 *      --retention-days referenced, and manifests older than the window needs.
 *      Versioning keeps each deleted object as a noncurrent version, as
 *      `--delete` always did.
 * Assets go up before the entry points, so a new index.html never names a
 * chunk that isn't there yet. It refuses to run without a built index.html
 * and assets/, so an empty dist can't prune a live build.
 *
 * Retention is measured from when a build stopped being live, which only the
 * manifests know. An object's LastModified is when it was first uploaded, and
 * `s3 sync` skips unchanged files, so a chunk unchanged since an old release
 * would look "old" the moment a new release stopped using it.
 *
 * Usage:
 *   node scripts/publish-web-assets.mjs --bucket <name> [--dist apps/web/dist]
 *        [--retention-days 30] [--dry-run]
 *   node scripts/publish-web-assets.mjs --invalidation-paths [--dist apps/web/dist]
 *        prints the CloudFront paths a deploy must invalidate: "/" and every
 *        file outside assets/ (a directory as "/<dir>/*"), space-separated
 *   node scripts/publish-web-assets.mjs --self-test        (npm run lint:publish-web-assets)
 * The fixtures run first on every invocation (quietly for --invalidation-paths).
 * --dry-run prints the upload commands and the prune plan, running only the
 * read-only listings and manifest reads the plan needs.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

export const ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const ENTRY_CACHE_CONTROL = "no-cache";
export const MANIFEST_PREFIX = "deploy-manifests/";
export const DELETE_BATCH = 1000;
const DAY_MS = 86_400_000;

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** `deploy-manifests/2026-12-04T01-02-03-456Z.json` ↔ its deploy time. */
export function manifestKey(deployedAt) {
  return `${MANIFEST_PREFIX}${new Date(deployedAt).toISOString().replace(/[:.]/g, "-")}.json`;
}
export function manifestTime(key) {
  const m = /^deploy-manifests\/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/.exec(key);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN;
}

/**
 * What to delete. A build is live from its deploy until the next one. The
 * kept set is the current build, every build deployed inside the window
 * (`now − retentionDays` … `now`), and the build that was live when the window
 * opened (the last one deployed before it). An assets/ key outside that set
 * is pruned, along with manifests older than that window-opening build.
 *
 * Until the manifests reach back past the window's start, nothing is pruned:
 * a key no manifest names may belong to a build still inside the window.
 *
 * objects: [{ Key }] under assets/; manifests: [{ key, deployedAt, keys }].
 * → { assets: string[], manifests: string[] }
 */
export function planPrune({ buildKeys, objects, manifests, now, retentionDays }) {
  const windowStart = now - retentionDays * DAY_MS;
  const sorted = [...manifests].sort((a, b) => a.deployedAt - b.deployedAt);
  const before = sorted.filter((m) => m.deployedAt <= windowStart);
  if (before.length === 0) return { assets: [], manifests: [] };

  const opening = before[before.length - 1];
  const kept = [opening, ...sorted.filter((m) => m.deployedAt > windowStart)];
  const live = new Set([...buildKeys, ...kept.flatMap((m) => m.keys)]);
  return {
    assets: objects.map((o) => o.Key).filter((key) => key.startsWith("assets/") && !live.has(key)),
    manifests: before.slice(0, -1).map((m) => m.key),
  };
}

/** Split keys into delete-objects batches. */
export function batches(keys, size = DELETE_BATCH) {
  const out = [];
  for (let i = 0; i < keys.length; i += size) out.push(keys.slice(i, i + size));
  return out;
}

/** The build's asset keys, `assets/<path>` with forward slashes. */
export function listBuildKeys(dist) {
  const root = join(dist, "assets");
  if (!existsSync(root)) return [];
  const walk = (dir, prefix) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory() ? walk(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]
    );
  return walk(root, "assets/");
}

/**
 * The paths a deploy invalidates: "/" and every file outside assets/, a
 * subdirectory as "/<dir>/*". Hashed assets need none (a new hash is a new
 * URL); the rest are few, and an unhashed file the edge cached (a favicon, a
 * sample download) must not outlive the deploy that changed it.
 */
export function invalidationPaths(dist) {
  const paths = ["/"];
  for (const entry of readdirSync(dist, { withFileTypes: true })) {
    if (entry.name === "assets") continue;
    // Percent-encoded: the workflows split the printed list on spaces, so a
    // file name with one must stay a single path (CloudFront takes encoded paths).
    const name = encodeURI(entry.name);
    paths.push(entry.isDirectory() ? `/${name}/*` : `/${name}`);
  }
  return paths.sort();
}

/**
 * Publish `dist` to `bucket`. `exec(args)` runs one `aws` command and returns
 * its stdout; injected so the self-test can record the commands.
 */
export function publish({ bucket, dist, retentionDays, dryRun, exec, now, log }) {
  // Below a day, the build replaced by this deploy would be prunable at once.
  if (!(Number.isFinite(retentionDays) && retentionDays >= 1)) {
    throw new Error(`--retention-days must be a number of days, at least 1 (got ${retentionDays})`);
  }
  if (!existsSync(join(dist, "index.html"))) {
    throw new Error(`${join(dist, "index.html")} not found: build the web app first`);
  }
  const buildKeys = listBuildKeys(dist);
  if (buildKeys.length === 0) {
    throw new Error(`${join(dist, "assets")} is empty: refusing to publish (and prune) an empty build`);
  }

  const s3 = `s3://${bucket}`;
  const tmp = mkdtempSync(join(tmpdir(), "publish-web-"));
  try {
    const manifestFile = join(tmp, "manifest.json");
    writeFileSync(manifestFile, JSON.stringify({ deployedAt: new Date(now).toISOString(), keys: buildKeys }));
    const writes = [
      ["s3", "sync", join(dist, "assets"), `${s3}/assets`, "--cache-control", ASSET_CACHE_CONTROL, "--no-progress"],
      ["s3", "cp", dist, s3, "--recursive", "--exclude", "assets/*", "--cache-control", ENTRY_CACHE_CONTROL, "--no-progress"],
      ["s3", "sync", dist, s3, "--exclude", "assets/*", "--exclude", `${MANIFEST_PREFIX}*`, "--delete", "--no-progress"],
      ["s3", "cp", manifestFile, `${s3}/${manifestKey(now)}`, "--cache-control", ENTRY_CACHE_CONTROL, "--no-progress"],
    ];
    for (const cmd of writes) {
      if (dryRun) log(`would run: aws ${cmd.map((x) => (/[\s*]/.test(x) ? JSON.stringify(x) : x)).join(" ")}`);
      else exec(cmd);
    }

    const list = (prefix) => {
      const out = exec(["s3api", "list-objects-v2", "--bucket", bucket, "--prefix", prefix, "--output", "json"]);
      return (out ? JSON.parse(out) : {}).Contents ?? [];
    };
    const objects = list("assets/");
    const readKeys = (key) => {
      try {
        const keys = JSON.parse(exec(["s3", "cp", `${s3}/${key}`, "-"])).keys;
        return Array.isArray(keys) ? keys : null;
      } catch {
        return null;
      }
    };
    const manifests = list(MANIFEST_PREFIX)
      .map((o) => ({ key: o.Key, deployedAt: manifestTime(o.Key) }))
      .filter((m) => Number.isFinite(m.deployedAt))
      .map((m) => ({ ...m, keys: readKeys(m.key) }));
    // A manifest we can't read says nothing about which chunks its build
    // used, so nothing is safe to prune: keep everything (fail closed).
    const unreadable = manifests.filter((m) => m.keys === null);
    if (unreadable.length > 0) {
      log(`prune: skipped; unreadable manifest(s), so no build's chunks can be ruled out:\n  ${unreadable.map((m) => m.key).join("\n  ")}`);
      return { assets: [], manifests: [] };
    }
    if (dryRun) manifests.push({ key: manifestKey(now), deployedAt: now, keys: buildKeys });

    const plan = planPrune({ buildKeys, objects, manifests, now, retentionDays });
    log(
      `prune: ${plan.assets.length} of ${objects.length} assets/ object(s) no build live in the last ${retentionDays} days referenced` +
        ` (${manifests.length} manifest(s); ${plan.manifests.length} superseded)` +
        (plan.assets.length ? `\n  ${plan.assets.join("\n  ")}` : "")
    );
    if (dryRun) return plan;

    batches([...plan.assets, ...plan.manifests]).forEach((batch, i) => {
      const file = join(tmp, `delete-${i}.json`);
      writeFileSync(file, JSON.stringify({ Objects: batch.map((Key) => ({ Key })), Quiet: true }));
      exec(["s3api", "delete-objects", "--bucket", bucket, "--delete", `file://${file}`]);
    });
    return plan;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ── Self-test ────────────────────────────────────────────────────────────────

const NOW = Date.parse("2026-12-04T00:00:00Z");
const daysAgo = (d) => NOW - d * DAY_MS;
const m = (d, keys) => ({ key: manifestKey(daysAgo(d)), deployedAt: daysAgo(d), keys });
const obj = (...keys) => keys.map((Key) => ({ Key }));
const plan = (o) => planPrune({ now: NOW, retentionDays: 30, ...o });

const FIXTURES = [
  {
    name: "a key the current build references is kept",
    run: () => plan({ buildKeys: ["assets/a.js"], objects: obj("assets/a.js"), manifests: [m(400, ["assets/a.js"])] }),
    expect: (r) => r.assets.length === 0,
  },
  {
    name: "before the manifests cover the window, nothing is pruned (the first deploys)",
    run: () => plan({ buildKeys: ["assets/new.js"], objects: obj("assets/old.js", "assets/new.js"), manifests: [m(2, ["assets/new.js"])] }),
    expect: (r) => r.assets.length === 0 && r.manifests.length === 0,
  },
  {
    name: "a release after a quiet month keeps the previous release's chunks (the review's case)",
    // v1.4.0 deployed 33 days ago and was live until now; v1.5.0 deploys now.
    run: () => plan({ buildKeys: ["assets/v15.js"], objects: obj("assets/v14.js", "assets/v15.js"), manifests: [m(33, ["assets/v14.js"])] }),
    expect: (r) => r.assets.length === 0,
  },
  {
    name: "a build superseded more than the window ago is pruned",
    // v1.4.0 (70 days ago) was replaced by v1.5.0 (40 days ago), live until now.
    run: () =>
      plan({
        buildKeys: ["assets/v16.js"],
        objects: obj("assets/v14.js", "assets/v15.js", "assets/v16.js", "assets/shared.js"),
        manifests: [m(70, ["assets/v14.js", "assets/shared.js"]), m(40, ["assets/v15.js", "assets/shared.js"])],
      }),
    expect: (r) => JSON.stringify(r.assets) === JSON.stringify(["assets/v14.js"]) && r.manifests.length === 1,
  },
  {
    name: "every build deployed inside the window keeps its keys",
    run: () =>
      plan({
        buildKeys: ["assets/c.js"],
        objects: obj("assets/a.js", "assets/b.js", "assets/c.js"),
        manifests: [m(45, ["assets/a.js"]), m(10, ["assets/b.js"])],
      }),
    expect: (r) => r.assets.length === 0,
  },
  {
    name: "keys outside assets/ are never pruned as assets",
    run: () => plan({ buildKeys: [], objects: obj("index.html", "assetsX/old.js"), manifests: [m(60, []), m(40, [])] }),
    expect: (r) => r.assets.length === 0,
  },
  {
    name: "manifest keys round-trip to their deploy time",
    run: () => manifestTime(manifestKey(Date.parse("2026-12-04T01:02:03.456Z"))),
    expect: (t) => t === Date.parse("2026-12-04T01:02:03.456Z"),
  },
  {
    name: "an empty build refuses before any command",
    run: () => {
      const calls = [];
      const dist = mkdtempSync(join(tmpdir(), "publish-web-"));
      try {
        publish({ bucket: "b", dist, retentionDays: 30, dryRun: false, exec: (a) => (calls.push(a), "{}"), now: NOW, log: () => {} });
        return { error: null, calls };
      } catch (e) {
        return { error: e.message, calls };
      } finally {
        rmSync(dist, { recursive: true, force: true });
      }
    },
    expect: ({ error, calls }) => /index\.html|assets/.test(error ?? "") && calls.length === 0,
  },
  {
    name: "more than 1,000 deletions go in batches of 1,000",
    run: () => batches(Array.from({ length: 2_345 }, (_, i) => `assets/x${i}.js`)),
    expect: (r) => r.length === 3 && r[0].length === 1000 && r[2].length === 345,
  },
  {
    name: "invalidation paths: / and every file outside assets/, a directory as a wildcard",
    run: () => withBuild((dist) => invalidationPaths(dist)),
    expect: (r) => JSON.stringify(r) === JSON.stringify(["/", "/index.html", "/samples/*", "/version.json"]),
  },
  {
    name: "--dry-run runs only listings and manifest reads",
    run: () =>
      withBuild((dist) => {
        const calls = [];
        publish({ bucket: "b", dist, retentionDays: 30, dryRun: true, exec: fakeS3(calls), now: NOW, log: () => {} });
        return calls;
      }),
    expect: (calls) =>
      calls.every((c) => (c[0] === "s3api" && c[1] === "list-objects-v2") || (c[0] === "s3" && c[1] === "cp" && c[3] === "-")),
  },
  {
    name: "a real run uploads assets, entry files, the manifest, then prunes what no recent build used",
    run: () =>
      withBuild((dist) => {
        const calls = [];
        const plan = publish({ bucket: "b", dist, retentionDays: 30, dryRun: false, exec: fakeS3(calls), now: NOW, log: () => {} });
        return { calls, plan };
      }),
    expect: ({ calls, plan }) => {
      const [assets, entry, stale, manifest] = calls;
      const del = calls.find((c) => c[1] === "delete-objects");
      return (
        assets[1] === "sync" && assets.includes(ASSET_CACHE_CONTROL) && !assets.includes("--delete") && assets[2].endsWith(`${sep}assets`) &&
        entry[1] === "cp" && entry.includes(ENTRY_CACHE_CONTROL) && entry.includes("assets/*") &&
        stale[1] === "sync" && stale.includes("--delete") && stale.includes("assets/*") && stale.includes(`${MANIFEST_PREFIX}*`) &&
        manifest[1] === "cp" && manifest[3].startsWith(`s3://b/${MANIFEST_PREFIX}`) &&
        JSON.stringify(plan.assets) === JSON.stringify(["assets/ancient-DDDDDDDD.js"]) &&
        del && del.some((x) => String(x).startsWith("file://"))
      );
    },
  },
  {
    name: "a manifest without a keys list stops the prune (fail closed)",
    run: () =>
      withBuild((dist) => {
        const calls = [];
        const plan = publish({ bucket: "b", dist, retentionDays: 30, dryRun: false, exec: fakeS3(calls, { [manifestKey(daysAgo(40))]: null }), now: NOW, log: () => {} });
        return { plan, deletes: calls.filter((c) => c[1] === "delete-objects").length };
      }),
    expect: ({ plan, deletes }) => plan.assets.length === 0 && plan.manifests.length === 0 && deletes === 0,
  },
  {
    name: "a manifest that isn't JSON stops the prune without failing the publish",
    run: () =>
      withBuild((dist) => {
        const calls = [];
        const plan = publish({ bucket: "b", dist, retentionDays: 30, dryRun: false, exec: fakeS3(calls, { [manifestKey(daysAgo(40))]: "<html>" }), now: NOW, log: () => {} });
        return { plan, deletes: calls.filter((c) => c[1] === "delete-objects").length, uploads: calls.filter((c) => c[0] === "s3" && c[3] !== "-").length };
      }),
    expect: ({ plan, deletes, uploads }) => plan.assets.length === 0 && deletes === 0 && uploads === 4,
  },
  {
    name: "a retention below 1 day is refused before any command",
    run: () =>
      [0, -5, Number.NaN].map((retentionDays) =>
        withBuild((dist) => {
          const calls = [];
          try {
            publish({ bucket: "b", dist, retentionDays, dryRun: false, exec: fakeS3(calls), now: NOW, log: () => {} });
            return "ran";
          } catch (e) {
            return calls.length === 0 && /retention/i.test(e.message) ? "refused" : `bad: ${e.message}`;
          }
        })
      ),
    expect: (r) => r.every((x) => x === "refused"),
  },
  {
    name: "invalidation paths are percent-encoded, so one with a space stays one word",
    run: () =>
      withBuild((dist) => {
        writeFileSync(join(dist, "User Guide.pdf"), "x");
        return invalidationPaths(dist);
      }),
    expect: (r) => r.includes("/User%20Guide.pdf") && r.every((p) => !/\s/.test(p)) && r.includes("/samples/*"),
  },
];

/** A fake `aws`: two old manifests, the oldest one's chunk superseded long ago. */
function fakeS3(calls, bodies = {}) {
  const manifests = {
    [manifestKey(daysAgo(70))]: ["assets/ancient-DDDDDDDD.js"],
    [manifestKey(daysAgo(40))]: ["assets/previous-EEEEEEEE.js"],
  };
  // A body override: null → a manifest with no `keys`; a string → that raw body.
  const body = (key) =>
    key in bodies ? (bodies[key] === null ? JSON.stringify({ deployedAt: "x" }) : bodies[key]) : JSON.stringify({ keys: manifests[key] ?? [] });
  return (args) => {
    calls.push(args);
    if (args[1] === "list-objects-v2") {
      const prefix = args[args.indexOf("--prefix") + 1];
      const keys =
        prefix === MANIFEST_PREFIX
          ? Object.keys(manifests)
          : ["assets/ancient-DDDDDDDD.js", "assets/previous-EEEEEEEE.js", "assets/index-AAAAAAAA.js"];
      return JSON.stringify({ Contents: keys.map((Key) => ({ Key })) });
    }
    if (args[0] === "s3" && args[1] === "cp" && args[3] === "-") {
      return body(args[2].replace("s3://b/", ""));
    }
    return "";
  };
}

/** A throwaway dist with an index.html, version.json, a samples/ dir and one asset. */
function withBuild(fn) {
  const dist = mkdtempSync(join(tmpdir(), "publish-web-"));
  try {
    writeFileSync(join(dist, "index.html"), "<!doctype html>");
    writeFileSync(join(dist, "version.json"), "{}");
    mkdirSync(join(dist, "samples"), { recursive: true });
    writeFileSync(join(dist, "samples", "layouts.csv"), "a");
    mkdirSync(join(dist, "assets"), { recursive: true });
    writeFileSync(join(dist, "assets", "index-AAAAAAAA.js"), "x");
    return fn(dist);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
}

function runSelfTest({ quiet = false } = {}) {
  let failed = 0;
  for (const fx of FIXTURES) {
    let ok = false;
    let detail = "";
    try {
      const r = fx.run();
      ok = fx.expect(r);
      if (!ok) detail = JSON.stringify(r).slice(0, 400);
    } catch (e) {
      detail = e.message;
    }
    if (!ok) {
      failed++;
      console.error(`✗ ${fx.name}${detail ? `\n    ${detail}` : ""}`);
    }
  }
  if (failed) {
    console.error(`publish-web-assets self-test: ${failed} of ${FIXTURES.length} case(s) failed`);
    return false;
  }
  if (!quiet) console.log(`publish-web-assets self-test: ${FIXTURES.length} case(s) passed`);
  return true;
}

// ── Entrypoint ───────────────────────────────────────────────────────────────

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

function main() {
  const pathsOnly = process.argv.includes("--invalidation-paths");
  // The fixtures run before every publish too: a planner that suddenly
  // prunes referenced keys must fail the deploy, not delete a live chunk.
  if (!runSelfTest({ quiet: pathsOnly })) process.exit(1);
  if (process.argv.includes("--self-test")) return;

  const dist = arg("--dist", "apps/web/dist");
  if (pathsOnly) {
    console.log(invalidationPaths(dist).join(" "));
    return;
  }

  const bucket = arg("--bucket");
  if (!bucket) {
    console.error("publish-web-assets: --bucket is required");
    process.exit(2);
  }
  // Uploads stream their output; listings and manifest reads are captured.
  const exec = (args) =>
    (args[0] === "s3api" && args[1] === "list-objects-v2") || (args[0] === "s3" && args[1] === "cp" && args[3] === "-")
      ? execFileSync("aws", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
      : (execFileSync("aws", args, { stdio: "inherit" }), "");
  try {
    publish({
      bucket,
      dist,
      retentionDays: Number(arg("--retention-days", "30")),
      dryRun: process.argv.includes("--dry-run"),
      exec,
      now: Date.now(),
      log: (line) => console.log(line),
    });
  } catch (e) {
    console.error(`publish-web-assets: ${e.message}`);
    process.exit(1);
  }
}

main();
