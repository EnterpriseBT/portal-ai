import fs from "fs";
import path from "path";
import { defineConfig, loadEnv, PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import svgr from "vite-plugin-svgr";
import { tanstackRouter } from "@tanstack/router-plugin/vite";

import {
  resolveBuildRelease,
  resolveBuildVersion,
} from "./src/utils/build-version.util";
import { buildSandboxSrcdoc } from "./src/modules/D3Widget/utils/sandbox-srcdoc.util";
import { ROUTER_OPTIONS } from "./scripts/router-options.mjs";
import {
  buildCsp,
  cspInputFromEnv,
  CHART_SANDBOX_HEADER_CSP,
} from "./scripts/csp-policy.mjs";
import { inlineScriptHashes, isDocumentRequest } from "./scripts/csp-dev.mjs";
import { devPorts } from "./scripts/dev-ports.mjs";
import { checkoutInfo } from "./scripts/checkout-info.mjs";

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
 * The chart sandbox as its own document (#268, #1285). It inlines d3's UMD
 * bundle and the sandbox bootstrap, so a `srcdoc` frame would inherit the
 * app's Content-Security-Policy and have those inline scripts blocked. Served
 * from a URL instead, it carries its own policy (`CHART_SANDBOX_CSP`, as its
 * meta tag and, on every surface, its response header) while the frame stays
 * `sandbox="allow-scripts"`, an opaque origin.
 *
 * `virtual:chart-sandbox-url` is the document's URL: an emitted, hashed
 * `assets/chart-sandbox-<hash>.html` in a build, and a path this plugin
 * serves (re-read per request, so bootstrap edits show) under `vite`.
 */
const CHART_SANDBOX_DEV_PATH = "/assets/chart-sandbox-dev.html";

function chartSandbox(): PluginOption {
  const SPECIFIER = "virtual:chart-sandbox-url";
  const VIRTUAL_ID = "\0chart-sandbox-url";
  const d3Path = path.resolve(
    __dirname,
    "../../node_modules/d3/dist/d3.min.js"
  );
  const bootstrapPath = path.resolve(
    __dirname,
    "src/modules/D3Widget/utils/sandbox-bootstrap.js"
  );
  const document = () =>
    buildSandboxSrcdoc({
      d3Source: fs.readFileSync(d3Path, "utf8"),
      bootstrapSource: fs.readFileSync(bootstrapPath, "utf8"),
    });
  let serving = false;

  return {
    name: "chart-sandbox",
    configResolved(config) {
      serving = config.command === "serve";
    },
    resolveId(source) {
      if (source === SPECIFIER) return VIRTUAL_ID;
    },
    load(id) {
      if (id !== VIRTUAL_ID) return;
      if (serving) {
        return `export default ${JSON.stringify(CHART_SANDBOX_DEV_PATH)};`;
      }
      this.addWatchFile(bootstrapPath);
      const ref = this.emitFile({
        type: "asset",
        name: "chart-sandbox.html",
        source: document(),
      });
      return `export default import.meta.ROLLUP_FILE_URL_${ref};`;
    },
    configureServer(server) {
      server.middlewares.use(CHART_SANDBOX_DEV_PATH, (_req, res) => {
        res.setHeader("Content-Type", "text/html; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache");
        res.setHeader("Content-Security-Policy", CHART_SANDBOX_HEADER_CSP);
        res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
        res.end(document());
      });
    },
  };
}

/**
 * The web app's Content-Security-Policy on the dev server (#1285), so a
 * violation shows while developing rather than after deploy. The policy is
 * csp-policy.mjs's, built from this machine's config: apps/web/.env (the
 * Auth0 tenant, `CSP_MODE`) and apps/api/.env (the upload store, and
 * whether Google is configured). The API is same-origin through the proxy
 * below unless `VITE_API_BASE_URL` names it.
 *
 * It goes on HTML documents only, with a sha256 for each inline script Vite
 * injects (the React-refresh preamble), recomputed per request from the
 * transformed index.html. `CSP_MODE=report-only` in apps/web/.env relaxes it
 * to reporting while you chase a violation.
 */
function cspDevHeaders(): PluginOption {
  let env: Record<string, string | undefined> = {};

  return {
    name: "csp-dev-headers",
    apply: "serve",
    configResolved(config) {
      const web = loadEnv(config.mode, config.envDir || __dirname, "");
      const api = loadEnv(config.mode, path.resolve(__dirname, "../api"), [
        "UPLOAD_S3_",
        "GOOGLE_OAUTH_CLIENT_ID",
      ]);
      env = {
        ...api,
        CSP_MODE: web.CSP_MODE,
        AUTH0_DOMAIN: web.VITE_AUTH0_DOMAIN,
        API_ORIGIN: web.VITE_API_BASE_URL,
      };
      // Fail at startup, not on the first page load.
      cspInputFromEnv(env);
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        if (
          !isDocumentRequest({
            method: req.method,
            url: req.url,
            accept: req.headers.accept,
          })
        ) {
          return next();
        }
        try {
          const html = await server.transformIndexHtml(
            req.url ?? "/",
            fs.readFileSync(path.resolve(__dirname, "index.html"), "utf8")
          );
          const host = req.headers.host;
          const csp = buildCsp({
            ...cspInputFromEnv(env),
            dev: {
              inlineScriptHashes: inlineScriptHashes(html),
              hmrOrigins: host ? [`ws://${host}`] : [],
            },
          });
          res.setHeader(csp.name, csp.value);
          if (csp.reportingEndpoints) {
            res.setHeader("Reporting-Endpoints", csp.reportingEndpoints);
          }
        } catch (error) {
          return next(error);
        }
        next();
      });
    },
  };
}

// https://vitejs.dev/config/
export default defineConfig(({ mode }) => {
  const { webPort, apiTarget } = devPorts(
    loadEnv(mode, __dirname, ["WEB_PORT", "API_PORT"])
  );
  return {
    plugins: [
      versionJson(),
      checkoutInfo(__dirname),
      serveCatalogs(),
      chartSandbox(),
      cspDevHeaders(),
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
      port: webPort,
      // Moving to the next free port would leave another checkout answering on
      // this one (#1237).
      strictPort: true,
      host: true,
      // OAuth popup connectors (google-sheets et al.) need to receive the
      // postMessage from a cross-origin popup, and COOP=same-origin severs the
      // popup's opener reference. `same-origin-allow-popups` keeps COOP's
      // protections for everything except popups *we* opened.
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
      },
      fs: {
        allow: ["../.."],
      },
      proxy: {
        "/api": {
          target: apiTarget,
          changeOrigin: true,
        },
      },
    },
  };
});
