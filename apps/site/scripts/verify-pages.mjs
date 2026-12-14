/**
 * Post-build self-check (#311) — the site's real test suite.
 *
 * Astro components have no useful unit-test surface: their contract IS the
 * emitted HTML, and a jest test that mocked the renderer would assert
 * nothing worth knowing. So the assertions live here, run against the actual
 * `dist/` output, and are wired into `npm run build` — an SEO regression is
 * a failed build, not a thing someone notices in Search Console six weeks
 * later.
 *
 * What it pins, and why each one is a real failure mode:
 *
 * - unique, non-empty `<title>` per page — duplicates get pages collapsed
 *   in search results;
 * - a self-referencing canonical matching the page's own route — a wrong
 *   canonical hands your ranking to another URL;
 * - exactly one `<h1>`;
 * - a meta description;
 * - parseable JSON-LD — a malformed block is silently ignored by crawlers,
 *   so nothing tells you it broke;
 * - every emitted route present in the sitemap;
 * - the pricing page actually shows a figure or a contact card per tier —
 *   catches a snapshot that parsed but rendered empty;
 * - no fixture stamp when the build had a live config URL;
 * - a valid RFC 9116 `/.well-known/security.txt` (#613) — a lapsed or
 *   contactless one tells researchers nobody is listening.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkSecurityTxt } from "./check-security-txt.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "dist");

const failures = [];
const fail = (message) => failures.push(message);

if (!fs.existsSync(dist)) {
  console.error("verify-pages — dist/ does not exist; run the build first");
  process.exit(1);
}

/** Every emitted page, as `{ route, html }`. */
function collectPages(dir = dist, route = "/") {
  const pages = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "_astro") continue;
      pages.push(...collectPages(full, `${route}${entry.name}/`));
    } else if (entry.name === "index.html") {
      pages.push({ route, html: fs.readFileSync(full, "utf8"), file: full });
    } else if (entry.name.endsWith(".html")) {
      // e.g. 404.html — emitted flat, not as a directory index.
      pages.push({
        route: `${route}${entry.name}`,
        html: fs.readFileSync(full, "utf8"),
        file: full,
      });
    }
  }
  return pages;
}

const pages = collectPages();

if (pages.length === 0) fail("no pages were emitted");

const titles = new Map();

for (const page of pages) {
  const { route, html } = page;

  // ── title ──────────────────────────────────────────────────────────
  const title = html.match(/<title>([^<]*)<\/title>/)?.[1]?.trim();
  if (!title) {
    fail(`${route}: missing <title>`);
  } else if (titles.has(title)) {
    fail(`${route}: duplicate <title> "${title}" (also ${titles.get(title)})`);
  } else {
    titles.set(title, route);
  }

  // ── meta description ───────────────────────────────────────────────
  const description = html.match(
    /<meta\s+name="description"\s+content="([^"]*)"/
  )?.[1];
  if (!description || description.trim().length < 40) {
    fail(`${route}: missing or too-short meta description`);
  }

  // ── canonical, self-referencing ────────────────────────────────────
  const canonical = html.match(/<link\s+rel="canonical"\s+href="([^"]*)"/)?.[1];
  if (!canonical) {
    fail(`${route}: missing canonical link`);
  } else {
    const canonicalPath = new URL(canonical).pathname;
    // 404.html is emitted flat but declares the /404/ route.
    const expected = route.endsWith(".html")
      ? `/${path.basename(route, ".html")}/`
      : route;
    if (canonicalPath !== expected) {
      fail(
        `${route}: canonical points at ${canonicalPath}, expected ${expected}`
      );
    }
  }

  // ── exactly one h1 ─────────────────────────────────────────────────
  const h1Count = (html.match(/<h1[\s>]/g) ?? []).length;
  if (h1Count !== 1)
    fail(`${route}: expected exactly one <h1>, found ${h1Count}`);

  // ── skip link reaches a focusable main (#798) ─────────────────────
  // A skip link whose target can't take focus leaves focus on <body>, and
  // some screen reader / browser pairs then don't follow it.
  if (html.includes('class="skip-link"')) {
    const main = html.match(/<main\b[^>]*\bid="main"[^>]*>/)?.[0];
    if (!main) fail(`${route}: skip link has no <main id="main"> to land on`);
    else if (!/\btabindex="-1"/.test(main)) {
      fail(`${route}: <main id="main"> can't take focus (needs tabindex="-1")`);
    }
  }

  // ── OG/Twitter ─────────────────────────────────────────────────────
  for (const property of ["og:title", "og:description", "og:url", "og:image"]) {
    if (!html.includes(`property="${property}"`)) {
      fail(`${route}: missing ${property}`);
    }
  }
  if (!html.includes('name="twitter:card"')) {
    fail(`${route}: missing twitter:card`);
  }

  // ── JSON-LD parses ─────────────────────────────────────────────────
  const blocks = [
    ...html.matchAll(
      /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g
    ),
  ];
  // 404 is noindex; structured data there is pointless.
  if (blocks.length === 0 && !html.includes('name="robots"')) {
    fail(`${route}: no JSON-LD`);
  }
  for (const [, body] of blocks) {
    // #1301: a raw "<" inside the block means a value wasn't escaped, and
    // "</script>" or "<!--" in it would have broken the page's markup.
    if (body.includes("<")) {
      fail(
        `${route}: JSON-LD holds a raw "<" (serialize it with serializeJsonLd)`
      );
    }
    try {
      const parsed = JSON.parse(body);
      if (!parsed["@context"] || !parsed["@type"]) {
        fail(`${route}: JSON-LD block missing @context/@type`);
      }
    } catch (error) {
      fail(`${route}: unparseable JSON-LD (${error.message})`);
    }
  }

  // ── build stamp ────────────────────────────────────────────────────
  if (!html.includes('name="portal:build"')) {
    fail(`${route}: missing portal:build provenance stamp`);
  }

  // ── no dead links ──────────────────────────────────────────────────
  // The contract now forbids empty contact addresses upstream, but this is
  // the layer that SHOULD have caught them and didn't: the build reported
  // "11 pages OK" while shipping `<a href="mailto:"></a>` in every footer
  // (found smoke-walking #311). Cheap, and generalises to any empty href.
  for (const [, href] of html.matchAll(/href="([^"]*)"/g)) {
    if (href === "" || href === "mailto:" || href === "tel:") {
      fail(`${route}: empty href="${href}" — a dead link shipped`);
    }
  }

  // ── the share image actually exists ────────────────────────────────
  // A 404'd og:image renders as a broken share card everywhere the link is
  // posted, and nothing on the page itself looks wrong — so nobody notices.
  const ogImage = html.match(/property="og:image"\s+content="([^"]*)"/)?.[1];
  if (ogImage) {
    const asset = path.join(dist, new URL(ogImage).pathname);
    if (!fs.existsSync(asset)) {
      fail(`${route}: og:image ${ogImage} is not in the build output`);
    }
  }
}

// ── sitemap covers every indexable route ─────────────────────────────

const sitemapIndex = path.join(dist, "sitemap-index.xml");
if (!fs.existsSync(sitemapIndex)) {
  fail("sitemap-index.xml was not emitted");
} else {
  const sitemapUrls = fs
    .readdirSync(dist)
    .filter((f) => /^sitemap-\d+\.xml$/.test(f))
    .flatMap((f) => [
      ...fs
        .readFileSync(path.join(dist, f), "utf8")
        .matchAll(/<loc>([^<]+)<\/loc>/g),
    ])
    .map(([, url]) => new URL(url).pathname);

  for (const page of pages) {
    const noindex = /name="robots"[^>]*content="[^"]*noindex/.test(page.html);
    const listed = sitemapUrls.includes(page.route);

    if (noindex && listed) {
      // Contradictory signals: the sitemap invites indexing, the page
      // forbids it. Crawlers resolve this inconsistently; don't make them.
      fail(`${page.route}: noindex but listed in the sitemap`);
    }
    if (!noindex && !listed) {
      fail(`${page.route}: emitted but absent from the sitemap`);
    }
  }
}

// ── static SEO files ─────────────────────────────────────────────────

for (const file of ["robots.txt", "llms.txt"]) {
  if (!fs.existsSync(path.join(dist, file))) fail(`${file} was not emitted`);
}
const robots = fs.existsSync(path.join(dist, "robots.txt"))
  ? fs.readFileSync(path.join(dist, "robots.txt"), "utf8")
  : "";
if (!robots.includes("Sitemap:")) fail("robots.txt has no Sitemap: line");

// ── security.txt (#613) ──────────────────────────────────────────────
// The origin comes from the home page's canonical, so this checks the file
// against the same SITE_URL the pages were built with.

const securityTxt = path.join(dist, ".well-known", "security.txt");
const homeCanonical = pages
  .find((p) => p.route === "/")
  ?.html.match(/<link\s+rel="canonical"\s+href="([^"]*)"/)?.[1];
if (!fs.existsSync(securityTxt)) {
  fail(".well-known/security.txt was not emitted");
} else if (!homeCanonical) {
  fail("security.txt: no home-page canonical to take the origin from");
} else {
  for (const problem of checkSecurityTxt(fs.readFileSync(securityTxt, "utf8"), {
    now: new Date(),
    origin: new URL(homeCanonical).origin,
  })) {
    fail(problem);
  }
}

// ── pricing page renders a figure or a contact card per tier ─────────

const pricing = pages.find((p) => p.route === "/pricing/");
if (!pricing) {
  fail("no /pricing/ page was emitted");
} else {
  const cards = (pricing.html.match(/class="card"/g) ?? []).length;
  if (cards === 0) {
    fail("/pricing/: no tier cards rendered — the snapshot produced nothing");
  }
  const figures = (pricing.html.match(/class="price__amount"/g) ?? []).length;
  if (figures < cards) {
    fail(
      `/pricing/: ${cards} cards but only ${figures} price figures — a tier rendered without an amount or a contact card`
    );
  }
  // #1183: every card states its plan's agent-turn caps from the snapshot.
  const turns = (pricing.html.match(/<dt[^>]*>Agent turns<\/dt>/g) ?? [])
    .length;
  // #1183: each card's full lists live in its details dialog, opened as a
  // MODAL (an Invoker Command, no script) so focus can't wander behind its
  // backdrop. A popover dialog isn't modal, so it's refused.
  const dialogs = (pricing.html.match(/<dialog\b/g) ?? []).length;
  const openers = (pricing.html.match(/\bcommand="show-modal"/g) ?? []).length;
  if (dialogs < cards || openers < dialogs) {
    fail(
      `/pricing/: ${cards} cards, ${dialogs} plan-details dialogs and ${openers} modal openers — every card needs a dialog that opens as a modal`
    );
  }
  if (/<dialog\b[^>]*\bpopover\b/.test(pricing.html)) {
    fail(
      '/pricing/: a plan-details dialog is a popover, which isn\'t modal — open it with command="show-modal"'
    );
  }
  // #1183: a contact card names in-cluster models, and links to where that
  // is explained. Its target must exist on the features page.
  if (
    pricing.html.includes("models you host") &&
    !/<a\b[^>]*href="\/features\/#self-hosted"/.test(pricing.html)
  ) {
    fail(
      "/pricing/: the contact card mentions in-cluster models but doesn't link to /features/#self-hosted"
    );
  }
  if (turns < cards) {
    fail(
      `/pricing/: ${cards} cards but only ${turns} agent-turn rows — a tier rendered without its plan facts`
    );
  }
}

// ── a live-config build must not carry the fixture stamp ─────────────

if (process.env.SITE_CONFIG_URL) {
  for (const page of pages) {
    if (/name="portal:build"[^>]*content="[^"]*fixture/.test(page.html)) {
      fail(
        `${page.route}: built with SITE_CONFIG_URL set but stamped 'fixture' — ` +
          "this build must not be published"
      );
    }
  }
}

// ── report ───────────────────────────────────────────────────────────

if (failures.length > 0) {
  console.error(`\nverify-pages — ${failures.length} problem(s):`);
  for (const failure of failures) console.error(`  ✗ ${failure}`);
  process.exit(1);
}

console.log(
  `verify-pages — ${pages.length} pages OK ` +
    `(unique titles, canonicals, JSON-LD, sitemap, pricing figures, security.txt)`
);
