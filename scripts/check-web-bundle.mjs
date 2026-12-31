#!/usr/bin/env node
/**
 * The web bundle budget (#1131).
 *
 * Measures the web app's initial load (the entry script, every modulepreload
 * and the entry stylesheet in apps/web/dist/index.html) at brotli quality 11,
 * and checks it against the committed baseline in apps/web/bundle-budget.json.
 * It reads dist itself rather than Vite's size report, because a turbo cache
 * hit restores dist without re-printing that report.
 *
 * It fails (exit 1), naming the chunk, its size, its baseline and the delta,
 * when:
 *   - the initial total grows past its baseline + max(2%, 5 KB);
 *   - one initial chunk grows past its baseline + 5 KB;
 *   - an initial chunk isn't in the baseline at all (a new eager chunk);
 *   - the initial load carries a lazy-only or sign-in library (SIGNATURES),
 *     unless the baseline's allowSignatures still lists it.
 * It notes (exit 0) a total more than 5 KB under the baseline, with the
 * command that ratchets it down, and an allowed signature the build no longer
 * carries.
 *
 * Usage:
 *   node scripts/check-web-bundle.mjs                  (npm run lint:web-bundle)
 *   node scripts/check-web-bundle.mjs --self-test      fixtures only
 *   node scripts/check-web-bundle.mjs --write-baseline rewrite the baseline from dist
 *   [--dist apps/web/dist] [--baseline apps/web/bundle-budget.json]
 * The real check always runs the fixtures first.
 */

import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, constants } from "node:zlib";

export const TOTAL_TOLERANCE_RATIO = 0.02;
export const TOLERANCE_BYTES = 5120;

/**
 * Libraries that must stay out of the initial load. Each marker is a string
 * inside the library itself that minification keeps (a telemetry name, a
 * logger name, a banner, a public method), checked against the build that
 * still carried all four (#1131 slice 1).
 */
export const SIGNATURES = {
  // MapLibre: its own chunk (vite.config manualChunks), and its public API.
  maplibre: { namePrefix: "maplibre", markers: ["setWorkerUrl"] },
  // The d3 UMD source the D3 sandbox inlines (?raw): its banner.
  d3: { markers: ["// https://d3js.org v"] },
  // @auth0/auth0-spa-js's telemetry name (and its IndexedDB name).
  auth0: { markers: ['"auth0-spa-js"'] },
  // oidc-client-ts's logger name for its client class.
  oidc: { markers: ['"OidcClient"'] },
  // highlight.js core's missing-grammar error (#1220): the highlighter loads
  // with the first code that needs it (utils/highlight.loader.ts).
  highlightjs: {
    markers: ["did you forget to load/include a language module"],
  },
  // The glossary and FAQ text (#1369): it loads with the Help page, not the
  // entry chunk. The marker opens the "Connector Definition" definition; if
  // that copy changes, repoint it at another definition's opening words.
  helpText: { markers: ["A blueprint describing a type of data source"] },
  // The release notes' text (#1502): it loads with Help → Version history. The
  // entry chunk's release notice reads only LATEST_RELEASE_NOTE. The marker
  // opens one of v1.4.0's notes, and shipped notes never change.
  releaseNotes: { markers: ["The dashboard is rebuilt as a workbench"] },
};

// ── Pure helpers ─────────────────────────────────────────────────────────────

/** `index-BLUeLLia.js` → `index.js`; a name without a hash is its own key. */
export function keyOf(fileName) {
  const m = /^(.*)-[A-Za-z0-9_-]{8}\.(js|css)$/.exec(fileName);
  return m ? `${m[1]}.${m[2]}` : fileName;
}

/** The `/assets/…` files the initial load fetches, in document order. */
export function initialLoadPaths(indexHtml) {
  const paths = [];
  const tag = /<(script|link)\b([^>]*)>/gi;
  let m;
  while ((m = tag.exec(indexHtml))) {
    const [, el, attrs] = m;
    const attr = (n) => new RegExp(`\\b${n}="([^"]*)"`, "i").exec(attrs)?.[1];
    let url;
    if (el.toLowerCase() === "script" && attr("type") === "module")
      url = attr("src");
    if (
      el.toLowerCase() === "link" &&
      /^(modulepreload|stylesheet)$/i.test(attr("rel") ?? "")
    )
      url = attr("href");
    if (url && url.startsWith("/assets/")) paths.push(url.slice(1));
  }
  return paths;
}

/** The signatures a file trips. */
export function signaturesIn(fileName, content) {
  return Object.entries(SIGNATURES)
    .filter(
      ([, sig]) =>
        (sig.namePrefix && fileName.startsWith(sig.namePrefix)) ||
        sig.markers.some((marker) => content.includes(marker))
    )
    .map(([name]) => name);
}

const n = (x) => x.toLocaleString("en-US");
const delta = (x) => `${x >= 0 ? "+" : "-"}${n(Math.abs(x))}`;

/**
 * Compare measured initial-load files with the baseline.
 * files: [{ name, key, brotli, signatures: string[] }]
 * → { failures: string[], notes: string[], total }
 */
export function evaluate(files, baseline) {
  const failures = [];
  const notes = [];
  const total = files.reduce((sum, file) => sum + file.brotli, 0);
  const allowed = new Set(baseline.allowSignatures ?? []);

  const totalLimit =
    baseline.totalBrotli +
    Math.max(baseline.totalBrotli * TOTAL_TOLERANCE_RATIO, TOLERANCE_BYTES);
  if (total > totalLimit) {
    failures.push(
      `initial load total is ${n(total)} B brotli, baseline ${n(baseline.totalBrotli)} (${delta(total - baseline.totalBrotli)}); the limit is ${n(Math.floor(totalLimit))}`
    );
  }

  const tripped = new Set();
  for (const file of files) {
    const base = baseline.chunks[file.key];
    if (base === undefined) {
      failures.push(
        `${file.key} (${file.name}) is a new initial chunk: ${n(file.brotli)} B brotli, not in the baseline`
      );
    } else if (file.brotli > base + TOLERANCE_BYTES) {
      failures.push(
        `${file.key} (${file.name}) is ${n(file.brotli)} B brotli, baseline ${n(base)} (${delta(file.brotli - base)}); the limit is ${n(base + TOLERANCE_BYTES)}`
      );
    }
    for (const sig of file.signatures) {
      tripped.add(sig);
      if (!allowed.has(sig)) {
        failures.push(
          `${file.key} (${file.name}) puts ${sig} in the initial load; it's a lazy-only or sign-in library, so load it with a dynamic import()`
        );
      }
    }
  }

  for (const sig of allowed) {
    if (!tripped.has(sig)) {
      notes.push(
        `${sig} is no longer in the initial load: remove it from allowSignatures in apps/web/bundle-budget.json`
      );
    }
  }
  if (total < baseline.totalBrotli - TOLERANCE_BYTES) {
    notes.push(
      `initial load is ${n(total)} B brotli, ${n(baseline.totalBrotli - total)} under the baseline: ratchet it with \`node scripts/check-web-bundle.mjs --write-baseline\``
    );
  }
  return { failures, notes, total };
}

/** A baseline from measured files. */
export function baselineFrom(files, allowSignatures, measuredAt) {
  return {
    version: 1,
    measuredAt,
    totalBrotli: files.reduce((sum, file) => sum + file.brotli, 0),
    chunks: Object.fromEntries(files.map((file) => [file.key, file.brotli])),
    allowSignatures: [...allowSignatures],
  };
}

// ── Self-test ────────────────────────────────────────────────────────────────

const f = (name, brotli, signatures = []) => ({
  name,
  key: keyOf(name),
  brotli,
  signatures,
});
const BASE = {
  version: 1,
  measuredAt: "2026-12-04",
  totalBrotli: 400_000,
  chunks: { "index.js": 390_000, "index.css": 10_000 },
  allowSignatures: [],
};
const OK_FILES = [
  f("index-AAAAAAAA.js", 390_000),
  f("index-BBBBBBBB.css", 10_000),
];

const FIXTURES = [
  {
    name: "within budget passes",
    run: () => evaluate(OK_FILES, BASE),
    expect: (r) => r.failures.length === 0 && r.total === 400_000,
  },
  {
    name: "total over its tolerance fails, naming the delta",
    run: () =>
      evaluate(
        [f("index-AAAAAAAA.js", 394_000), f("index-BBBBBBBB.css", 14_500)],
        BASE
      ),
    // total 408,500 > 400,000 + max(8,000, 5,120); each chunk within +5 KB
    expect: (r) =>
      r.failures.length === 1 &&
      /total/.test(r.failures[0]) &&
      /\+8,500/.test(r.failures[0]),
  },
  {
    name: "one chunk over its tolerance fails, naming it",
    run: () =>
      evaluate(
        [f("index-AAAAAAAA.js", 396_000), f("index-BBBBBBBB.css", 4_000)],
        BASE
      ),
    expect: (r) =>
      r.failures.length === 1 &&
      /index\.js/.test(r.failures[0]) &&
      /\+6,000/.test(r.failures[0]),
  },
  {
    name: "a new initial chunk fails",
    run: () =>
      evaluate(
        [...OK_FILES.slice(0, 1), f("vendor-CCCCCCCC.js", 1_000), OK_FILES[1]],
        BASE
      ),
    expect: (r) =>
      r.failures.some(
        (x) => /vendor\.js/.test(x) && /new initial chunk/.test(x)
      ),
  },
  {
    name: "a maplibre modulepreload fails",
    run: () =>
      evaluate(
        [
          ...OK_FILES,
          f(
            "maplibre-DDDDDDDD.js",
            1_000,
            signaturesIn("maplibre-DDDDDDDD.js", "")
          ),
        ],
        {
          ...BASE,
          chunks: { ...BASE.chunks, "maplibre.js": 1_000 },
          totalBrotli: 401_000,
        }
      ),
    expect: (r) =>
      r.failures.some(
        (x) => /maplibre/.test(x) && /lazy|sign-in|initial load/.test(x)
      ),
  },
  {
    name: "the d3 source in the entry fails",
    run: () =>
      evaluate(
        [
          f(
            "index-AAAAAAAA.js",
            390_000,
            signaturesIn("index-AAAAAAAA.js", "x='// https://d3js.org v7.9.0'")
          ),
          OK_FILES[1],
        ],
        BASE
      ),
    expect: (r) => r.failures.some((x) => /d3/.test(x)),
  },
  {
    name: "the Auth0 SDK in the entry fails",
    run: () =>
      evaluate(
        [
          f(
            "index-AAAAAAAA.js",
            390_000,
            signaturesIn("index-AAAAAAAA.js", '{name:"auth0-spa-js"}')
          ),
          OK_FILES[1],
        ],
        BASE
      ),
    expect: (r) => r.failures.some((x) => /auth0/.test(x)),
  },
  {
    name: "the OIDC client in the entry fails",
    run: () =>
      evaluate(
        [
          f(
            "index-AAAAAAAA.js",
            390_000,
            signaturesIn("index-AAAAAAAA.js", 'new L("OidcClient")')
          ),
          OK_FILES[1],
        ],
        BASE
      ),
    expect: (r) => r.failures.some((x) => /oidc/.test(x)),
  },
  {
    name: "an allowed signature passes",
    run: () =>
      evaluate([f("index-AAAAAAAA.js", 390_000, ["auth0"]), OK_FILES[1]], {
        ...BASE,
        allowSignatures: ["auth0"],
      }),
    expect: (r) => r.failures.length === 0,
  },
  {
    name: "an allowed signature the build no longer trips notes its removal",
    run: () => evaluate(OK_FILES, { ...BASE, allowSignatures: ["d3"] }),
    expect: (r) =>
      r.failures.length === 0 &&
      r.notes.some((x) => /d3/.test(x) && /allowSignatures/.test(x)),
  },
  {
    name: "a shrink of more than 5 KB notes the ratchet command",
    run: () => evaluate([f("index-AAAAAAAA.js", 384_000), OK_FILES[1]], BASE),
    expect: (r) =>
      r.failures.length === 0 &&
      r.notes.some((x) => /--write-baseline/.test(x)),
  },
  {
    name: "initialLoadPaths reads the entry, modulepreloads and stylesheets",
    run: () =>
      initialLoadPaths(
        `<script src="/config.js"></script><script type="module" crossorigin src="/assets/index-AAAAAAAA.js"></script>
         <link rel="modulepreload" crossorigin href="/assets/maplibre-DDDDDDDD.js">
         <link rel="stylesheet" crossorigin href="/assets/index-BBBBBBBB.css"><link rel="icon" href="/favicon.svg">`
      ),
    expect: (r) =>
      JSON.stringify(r) ===
      JSON.stringify([
        "assets/index-AAAAAAAA.js",
        "assets/maplibre-DDDDDDDD.js",
        "assets/index-BBBBBBBB.css",
      ]),
  },
  {
    name: "--write-baseline round-trips: a fresh baseline passes its own files",
    run: () => {
      const b = baselineFrom(OK_FILES, ["d3"], "2026-12-04");
      return { b, r: evaluate(OK_FILES, b) };
    },
    expect: ({ b, r }) =>
      b.totalBrotli === 400_000 &&
      b.chunks["index.js"] === 390_000 &&
      b.allowSignatures[0] === "d3" &&
      r.failures.length === 0,
  },
  {
    name: "a dist without index.html is an error naming the build command",
    run: () => {
      const dir = mkdtempSync(join(tmpdir(), "web-bundle-"));
      try {
        measureDist(dir);
        return "no error";
      } catch (e) {
        return String(e.message);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
    expect: (msg) =>
      /index\.html/.test(msg) &&
      /npm run build --workspace @portalai\/web/.test(msg),
  },
];

function runSelfTest() {
  let failed = 0;
  for (const fx of FIXTURES) {
    let ok = false;
    let detail = "";
    try {
      const r = fx.run();
      ok = fx.expect(r);
      if (!ok) detail = JSON.stringify(r);
    } catch (e) {
      detail = e.message;
    }
    if (!ok) {
      failed++;
      console.error(`✗ ${fx.name}${detail ? `\n    ${detail}` : ""}`);
    }
  }
  if (failed) {
    console.error(
      `web-bundle self-test: ${failed} of ${FIXTURES.length} case(s) failed`
    );
    return false;
  }
  console.log(`web-bundle self-test: ${FIXTURES.length} case(s) passed`);
  return true;
}

// ── Real tree ────────────────────────────────────────────────────────────────

/** Measure the initial load of a built dist. */
export function measureDist(distDir) {
  const indexPath = join(distDir, "index.html");
  if (!existsSync(indexPath)) {
    throw new Error(
      `${indexPath} not found: run \`npm run build --workspace @portalai/web\` first`
    );
  }
  return initialLoadPaths(readFileSync(indexPath, "utf8")).map((rel) => {
    const buf = readFileSync(join(distDir, rel));
    const name = rel.slice("assets/".length);
    return {
      name,
      key: keyOf(name),
      brotli: brotliCompressSync(buf, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
      }).length,
      signatures: signaturesIn(name, buf.toString("utf8")),
    };
  });
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i === -1 ? fallback : process.argv[i + 1];
}

function main() {
  if (!runSelfTest()) process.exit(1);
  if (process.argv.includes("--self-test")) return;

  const distDir = arg("--dist", "apps/web/dist");
  const baselinePath = arg("--baseline", "apps/web/bundle-budget.json");
  let files;
  try {
    files = measureDist(distDir);
  } catch (e) {
    console.error(`web-bundle: ${e.message}`);
    process.exit(1);
  }

  if (process.argv.includes("--write-baseline")) {
    const previous = existsSync(baselinePath)
      ? JSON.parse(readFileSync(baselinePath, "utf8"))
      : {};
    // Keep only the allowed signatures this build still trips.
    const tripped = new Set(files.flatMap((file) => file.signatures));
    const allow = (previous.allowSignatures ?? []).filter((sig) =>
      tripped.has(sig)
    );
    const baseline = baselineFrom(
      files,
      allow,
      new Date().toISOString().slice(0, 10)
    );
    writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(
      `web-bundle: wrote ${baselinePath}: ${n(baseline.totalBrotli)} B brotli initial load`
    );
    return;
  }

  const baseline = JSON.parse(readFileSync(baselinePath, "utf8"));
  const { failures, notes, total } = evaluate(files, baseline);
  for (const file of files)
    console.log(
      `  ${file.key.padEnd(24)} ${n(file.brotli).padStart(10)} B  (${file.name})`
    );
  console.log(
    `  ${"total".padEnd(24)} ${n(total).padStart(10)} B  (baseline ${n(baseline.totalBrotli)})`
  );
  for (const note of notes) console.log(`note: ${note}`);
  if (failures.length) {
    for (const failure of failures)
      console.error(`::error::web-bundle: ${failure}`);
    process.exit(1);
  }
  console.log("web-bundle: initial load within budget");
}

main();
