import fs from "fs";
import path from "path";
import { defineConfig, PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

import {
  resolveBuildRelease,
  resolveBuildVersion,
} from "./src/utils/build-version.util";
import { ROUTER_OPTIONS } from "./scripts/router-options.mjs";

/**
 * Dev-only plugin that serves catalog packages from source.
 * Maps `/catalogs/<name>` → `../../catalogs/<name>/src/index.tsx`
 * so that Vite transforms and resolves them through its own module graph.
 * The catalog shares the host's React instance — no duplicate bundles.
 */
function serveCatalogs(): PluginOption {
  const catalogsRoot = path.resolve(__dirname, "../../catalogs");

  return {
    name: "serve-catalogs",
    apply: "serve",
    resolveId(source) {
      if (source.startsWith("/catalogs/")) {
        const name = source.replace("/catalogs/", "");
        return path.join(catalogsRoot, name, "/dist/index.js");
      }
    },
  };
}

/**
 * Generates a `version.json` file in the build output carrying the build
 * identity. The frontend polls it to detect new deployments and prompt a
 * reload.
 *
 * The value is DETERMINISTIC — the commit SHA, or "dev" locally (#454). It was
 * `crypto.randomUUID()`, which changed on every build of the same commit and
 * so prompted a reload for a bundle the user already had. See
 * `src/utils/build-version.util.ts`.
 */
function versionJson(): PluginOption {
  const buildHash = resolveBuildVersion(process.env);
  // #1128: the release a prod build is ("1.4.0"), or null, so the banner can
  // name the version that's available.
  const body = JSON.stringify({
    version: buildHash,
    release: resolveBuildRelease(process.env),
  });

  return {
    name: "version-json",
    configureServer(server) {
      server.middlewares.use("/version.json", (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-cache");
        res.end(body);
      });
    },
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: "version.json",
        source: body,
      });
    },
  };
}

/**
 * Serves d3's UMD bundle as raw text for the D3 sandbox srcdoc (#268).
 * The deep import `d3/dist/d3.min.js?raw` can't resolve normally: d3's
 * package `exports` map exposes no subpaths, and aliasing to the file
 * under node_modules feeds Vite's dep optimizer a `?raw` asset, which
 * crashes it and poisons the deps cache. A `\0`-virtual module is
 * resolved before both — and is never optimized — in dev, build, and
 * Storybook alike.
 */
function rawD3Umd(): PluginOption {
  const SPECIFIER = "d3/dist/d3.min.js?raw";
  const VIRTUAL_ID = "\0raw-d3-umd";
  const bundlePath = path.resolve(
    __dirname,
    "../../node_modules/d3/dist/d3.min.js"
  );

  return {
    name: "raw-d3-umd",
    enforce: "pre",
    resolveId(source) {
      if (source === SPECIFIER) return VIRTUAL_ID;
    },
    load(id) {
      if (id === VIRTUAL_ID) {
        return `export default ${JSON.stringify(
          fs.readFileSync(bundlePath, "utf8")
        )};`;
      }
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [
    versionJson(),
    serveCatalogs(),
    rawD3Umd(),
    svgr({
      svgrOptions: {
        exportType: "default",
        ref: true,
        svgo: false,
        titleProp: true,
      },
      include: "**/*.svg",
    }) as PluginOption,
    tanstackRouter(ROUTER_OPTIONS) as PluginOption,
    react() as PluginOption,
  ],
  // maplibre-gl v6's tile worker is an ES module (`new Worker(url, {type:
  // "module"})`); bundle app workers as ES so the emitted worker (see
  // MapWidget's `?worker&url` import) matches. No other app workers exist.
  worker: {
    format: "es",
  },
  // #1220: the code formatters are reached only through import() on the
  // first Format, so the dev server would discover them mid-session,
  // re-optimise, and answer that first import with a 504 ("Outdated
  // Optimize Dep"). Pre-bundle them at startup. Dev only: a build splits
  // them into their own chunks either way.
  optimizeDeps: {
    include: [
      "prettier/standalone",
      "prettier/plugins/graphql",
      "sql-formatter",
    ],
  },
  build: {
    rollupOptions: {
      output: {
        // Keep MapLibre GL (~200 KB gzip) out of the main chunk — it is loaded
        // lazily by MapWidget only when a `geo` block renders (#314). The repo's
        // first manualChunks entry.
        manualChunks: {
          maplibre: ["maplibre-gl"],
        },
      },
    },
  },
  server: {
    port: 3000,
    host: true,
    // OAuth popup connectors (google-sheets et al.) need to be able to read
    // `popup.closed` and receive the postMessage from a cross-origin popup.
    // Default browsers + COOP=same-origin sever the popup reference → the
    // poll loop sees popup.closed=true even while the popup is still open,
    // and rejects the promise prematurely. `same-origin-allow-popups` keeps
    // COOP's protections for everything except popups *we* opened.
    headers: {
      "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    },
    fs: {
      allow: ["../.."],
    },
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
});
