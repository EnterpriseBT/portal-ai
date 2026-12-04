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
 *   3. a sync with --delete outside assets/ removes stale non-asset keys;
 *   4. prune: delete assets/ keys the current build doesn't reference that
 *      were last modified more than --retention-days ago. Versioning keeps
 *      each deleted object as a noncurrent version, as `--delete` always did.
 * Assets go up before the entry points, so a new index.html never names a
 * chunk that isn't there yet. It refuses to run without a built index.html
 * and assets/, so an empty dist can't prune a live build.
 *
 * Usage:
 *   node scripts/publish-web-assets.mjs --bucket <name> [--dist apps/web/dist]
 *        [--retention-days 30] [--dry-run]
 *   node scripts/publish-web-assets.mjs --self-test        (npm run lint:publish-web-assets)
 * The fixtures run first on every invocation.
 * --dry-run prints the upload commands and the prune plan, running only the
 * read-only listing the plan needs.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

export const ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const ENTRY_CACHE_CONTROL = "no-cache";
export const DELETE_BATCH = 1000;
const DAY_MS = 86_400_000;

// ── Pure helpers ─────────────────────────────────────────────────────────────

/**
 * The assets/ keys to delete: not in the current build, and last modified
 * more than `retentionDays` before `now`.
 * objects: [{ Key, LastModified }] from list-objects-v2.
 */
export function planPrune({ buildKeys, objects, now, retentionDays }) {
  const live = new Set(buildKeys);
  const cutoff = now - retentionDays * DAY_MS;
  return objects
    .filter((o) => o.Key.startsWith("assets/") && !live.has(o.Key))
    .filter((o) => Date.parse(o.LastModified) < cutoff)
    .map((o) => o.Key);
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
      entry.isDirectory()
        ? walk(join(dir, entry.name), `${prefix}${entry.name}/`)
        : [`${prefix}${entry.name}`]
    );
  return walk(root, "assets/");
}

/**
 * Publish `dist` to `bucket`. `exec(args)` runs one `aws` command and returns
 * its stdout; injected so the self-test can record the commands.
 */
export function publish({ bucket, dist, retentionDays, dryRun, exec, now, log }) {
  if (!existsSync(join(dist, "index.html"))) {
    throw new Error(`${join(dist, "index.html")} not found: build the web app first`);
  }
  const buildKeys = listBuildKeys(dist);
  if (buildKeys.length === 0) {
    throw new Error(`${join(dist, "assets")} is empty: refusing to publish (and prune) an empty build`);
  }

  const s3 = `s3://${bucket}`;
  const uploads = [
    ["s3", "sync", join(dist, "assets"), `${s3}/assets`, "--cache-control", ASSET_CACHE_CONTROL, "--no-progress"],
    ["s3", "cp", dist, s3, "--recursive", "--exclude", "assets/*", "--cache-control", ENTRY_CACHE_CONTROL, "--no-progress"],
    ["s3", "sync", dist, s3, "--exclude", "assets/*", "--delete", "--no-progress"],
  ];
  for (const cmd of uploads) {
    if (dryRun) log(`would run: aws ${cmd.map((x) => (/[\s*]/.test(x) ? JSON.stringify(x) : x)).join(" ")}`);
    else exec(cmd);
  }

  const listing = exec(["s3api", "list-objects-v2", "--bucket", bucket, "--prefix", "assets/", "--output", "json"]);
  const objects = (listing ? JSON.parse(listing) : {}).Contents ?? [];
  const prune = planPrune({ buildKeys, objects, now, retentionDays });
  log(
    `prune: ${prune.length} of ${objects.length} assets/ object(s) unreferenced by this build and older than ${retentionDays} days` +
      (prune.length ? `\n  ${prune.join("\n  ")}` : "")
  );
  if (dryRun || prune.length === 0) return { prune };

  const tmp = mkdtempSync(join(tmpdir(), "publish-web-"));
  try {
    batches(prune).forEach((batch, i) => {
      const file = join(tmp, `delete-${i}.json`);
      writeFileSync(file, JSON.stringify({ Objects: batch.map((Key) => ({ Key })), Quiet: true }));
      exec(["s3api", "delete-objects", "--bucket", bucket, "--delete", `file://${file}`]);
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { prune };
}

// ── Self-test ────────────────────────────────────────────────────────────────

const NOW = Date.parse("2026-12-04T00:00:00Z");
const daysAgo = (d) => new Date(NOW - d * DAY_MS).toISOString();

const FIXTURES = [
  {
    name: "a key the build references is kept, however old",
    run: () =>
      planPrune({
        buildKeys: ["assets/maplibre-AAAAAAAA.js"],
        objects: [{ Key: "assets/maplibre-AAAAAAAA.js", LastModified: daysAgo(400) }],
        now: NOW,
        retentionDays: 30,
      }),
    expect: (r) => r.length === 0,
  },
  {
    name: "an unreferenced key younger than the window is kept",
    run: () =>
      planPrune({
        buildKeys: [],
        objects: [{ Key: "assets/index-BBBBBBBB.js", LastModified: daysAgo(29) }],
        now: NOW,
        retentionDays: 30,
      }),
    expect: (r) => r.length === 0,
  },
  {
    name: "an unreferenced key older than the window is deleted",
    run: () =>
      planPrune({
        buildKeys: ["assets/index-CCCCCCCC.js"],
        objects: [
          { Key: "assets/index-BBBBBBBB.js", LastModified: daysAgo(31) },
          { Key: "assets/index-CCCCCCCC.js", LastModified: daysAgo(0) },
        ],
        now: NOW,
        retentionDays: 30,
      }),
    expect: (r) => JSON.stringify(r) === JSON.stringify(["assets/index-BBBBBBBB.js"]),
  },
  {
    name: "keys outside assets/ are never pruned",
    run: () =>
      planPrune({
        buildKeys: [],
        objects: [
          { Key: "index.html", LastModified: daysAgo(400) },
          { Key: "assetsX/old.js", LastModified: daysAgo(400) },
        ],
        now: NOW,
        retentionDays: 30,
      }),
    expect: (r) => r.length === 0,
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
    name: "--dry-run runs only the read-only listing",
    run: () => withBuild((dist) => {
      const calls = [];
      publish({
        bucket: "b",
        dist,
        retentionDays: 30,
        dryRun: true,
        exec: (a) => (calls.push(a), JSON.stringify({ Contents: [{ Key: "assets/old-DDDDDDDD.js", LastModified: daysAgo(90) }] })),
        now: NOW,
        log: () => {},
      });
      return calls;
    }),
    expect: (calls) => calls.length === 1 && calls[0][0] === "s3api" && calls[0][1] === "list-objects-v2",
  },
  {
    name: "a real run uploads assets first, then entry points, then prunes",
    run: () => withBuild((dist) => {
      const calls = [];
      publish({
        bucket: "b",
        dist,
        retentionDays: 30,
        dryRun: false,
        exec: (a) => (calls.push(a), a[1] === "list-objects-v2"
          ? JSON.stringify({ Contents: [
              { Key: "assets/index-AAAAAAAA.js", LastModified: daysAgo(400) },
              { Key: "assets/old-DDDDDDDD.js", LastModified: daysAgo(90) },
            ] })
          : ""),
        now: NOW,
        log: () => {},
      });
      return calls;
    }),
    expect: (calls) => {
      const [assets, entry, stale, list, del] = calls;
      return (
        calls.length === 5 &&
        assets[1] === "sync" && assets.includes(ASSET_CACHE_CONTROL) && !assets.includes("--delete") && assets[2].endsWith(`${sep}assets`) &&
        entry[1] === "cp" && entry.includes(ENTRY_CACHE_CONTROL) && entry.includes("assets/*") &&
        stale[1] === "sync" && stale.includes("--delete") && stale.includes("assets/*") &&
        list[1] === "list-objects-v2" &&
        del[1] === "delete-objects" && del.some((x) => String(x).startsWith("file://"))
      );
    },
  },
];

/** A throwaway dist with an index.html and one asset. */
function withBuild(fn) {
  const dist = mkdtempSync(join(tmpdir(), "publish-web-"));
  try {
    writeFileSync(join(dist, "index.html"), "<!doctype html>");
    writeFileSync(join(dist, "version.json"), "{}");
    const assets = join(dist, "assets");
    mkdirIfMissing(assets);
    writeFileSync(join(assets, "index-AAAAAAAA.js"), "x");
    return fn(dist);
  } finally {
    rmSync(dist, { recursive: true, force: true });
  }
}

function mkdirIfMissing(dir) {
  mkdirSync(dir, { recursive: true });
}

function runSelfTest() {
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
  console.log(`publish-web-assets self-test: ${FIXTURES.length} case(s) passed`);
  return true;
}

// ── Entrypoint ───────────────────────────────────────────────────────────────

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

function main() {
  // The fixtures run before every publish too: a planner that suddenly
  // prunes referenced keys must fail the deploy, not delete a live chunk.
  if (!runSelfTest()) process.exit(1);
  if (process.argv.includes("--self-test")) return;
  const bucket = arg("--bucket");
  if (!bucket) {
    console.error("publish-web-assets: --bucket is required");
    process.exit(2);
  }
  // Uploads stream their output; the listing is captured to plan the prune.
  const exec = (args) =>
    args[0] === "s3api" && args[1] === "list-objects-v2"
      ? execFileSync("aws", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
      : (execFileSync("aws", args, { stdio: "inherit" }), "");
  try {
    publish({
      bucket,
      dist: arg("--dist", "apps/web/dist"),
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
