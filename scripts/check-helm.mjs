#!/usr/bin/env node
/**
 * Renders the Portals AI Helm chart and asserts its load-bearing invariants
 * (#566). The chart is outside the turbo build graph and jest, so this is its
 * only automated gate short of a live `helm install` (the EKS smoke).
 *
 * It runs `helm lint` plus `helm template` over a set of value scenarios and
 * checks the rendered manifests string-by-string. Since #946 the
 * bundled deps are the chart's own templates, not Bitnami subcharts (whose
 * images are gone), so there is no dependency build and no network access.
 *
 * Fail-open on tooling: if `helm` is not installed the check WARNS and exits 0
 * rather than failing (local runs without helm shouldn't block). CI installs
 * helm explicitly, so an absent binary there means the install step failed —
 * which is loud on its own.
 *
 * Usage: npm run lint:helm
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
const CHART = path.join(REPO_ROOT, "deploy", "helm", "portalai");

// Minimal images every render needs (the chart `required`s them).
const IMAGE_ARGS = [
  "--set",
  "image.api.repository=example/api",
  "--set",
  "image.api.tag=test",
  "--set",
  "image.web.repository=example/web",
  "--set",
  "image.web.tag=test",
];

// External data-dep values for the "managed endpoints" render path.
const EXTERNAL_ARGS = [
  "--set",
  "postgresql.enabled=false",
  "--set",
  "redis.enabled=false",
  "--set",
  "objectStorage.enabled=false",
  "--set",
  "postgresql.external.host=db.example.com",
  "--set",
  "postgresql.external.password=pw",
  "--set",
  "redis.external.url=redis://cache.example.com:6379",
  "--set",
  "objectStorage.external.endpoint=https://s3.example.com",
];

// #946: a residency install whose users sign in through the bundled Keycloak.
const BUNDLED_ISSUER_ARGS = [
  "--set",
  "deployMode=residency",
  "--set",
  "ingress.enabled=true",
  "--set",
  "ingress.host=app.example.com",
  "--set",
  "bundledIssuer.enabled=true",
  "--set",
  "bundledIssuer.host=auth.example.com",
];

/**
 * Values the chart must refuse at `helm template`/`install` time, each with a
 * pattern its error has to match (so an unrelated render failure can't pass
 * for the intended refusal).
 */
const rejectScenarios = [
  {
    name: "jobs.orgDeferMs past 2147483647 (#1508 review)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-json",
      'jobs={"orgDeferMs":100000000000000000000}',
    ],
    error: /orgDeferMs/,
  },
  {
    name: "jobs.orgDeferMs=3600001, over an hour (#1515)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.orgDeferMs=3600001",
    ],
    error: /orgDeferMs/,
  },
  {
    name: "jobs.perOrgCap.query=2147483648 (#1508 review)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.perOrgCap.query=2147483648",
    ],
    error: /query/,
  },
  {
    name: "jobs.bulkWorkerConcurrency=0 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.bulkWorkerConcurrency=0",
    ],
    error: /bulkWorkerConcurrency/,
  },
  {
    name: "jobs.bulkWorkerConcurrency=1.5 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.bulkWorkerConcurrency=1.5",
    ],
    error: /bulkWorkerConcurrency/,
  },
  {
    name: 'jobs.bulkWorkerConcurrency="2", a string (#1508)',
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "jobs.bulkWorkerConcurrency=2",
    ],
    error: /bulkWorkerConcurrency/,
  },
  {
    name: "jobs.perOrgCap.bulk=0 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.perOrgCap.bulk=0",
    ],
    error: /bulk/,
  },
  {
    name: "jobs.perOrgCap.bulk=1.5 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.perOrgCap.bulk=1.5",
    ],
    error: /bulk/,
  },
  {
    name: 'jobs.perOrgCap.bulk="2", a string (#1508)',
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "jobs.perOrgCap.bulk=2",
    ],
    error: /bulk/,
  },
  {
    name: "jobs.perOrgCap.query=0 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.perOrgCap.query=0",
    ],
    error: /query/,
  },
  {
    name: "jobs.perOrgCap.query=1.5 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.perOrgCap.query=1.5",
    ],
    error: /query/,
  },
  {
    name: 'jobs.perOrgCap.query="2", a string (#1508)',
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "jobs.perOrgCap.query=2",
    ],
    error: /query/,
  },
  {
    name: "jobs.perOrgCap.pipeline=0 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.perOrgCap.pipeline=0",
    ],
    error: /pipeline/,
  },
  {
    name: "jobs.perOrgCap.pipeline=1.5 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.perOrgCap.pipeline=1.5",
    ],
    error: /pipeline/,
  },
  {
    name: 'jobs.perOrgCap.pipeline="2", a string (#1508)',
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "jobs.perOrgCap.pipeline=2",
    ],
    error: /pipeline/,
  },
  {
    name: "jobs.orgDeferMs=0 (#1508)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, "--set", "jobs.orgDeferMs=0"],
    error: /orgDeferMs/,
  },
  {
    name: "jobs.orgDeferMs=1.5 (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.orgDeferMs=1.5",
    ],
    error: /orgDeferMs/,
  },
  {
    name: 'jobs.orgDeferMs="2", a string (#1508)',
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "jobs.orgDeferMs=2",
    ],
    error: /orgDeferMs/,
  },
  {
    // #1362: an offered OAuth type without its settings would show Connect
    // and fail partway; the API refuses to start, so the chart refuses first.
    name: "google-sheets offered without its settings (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "connectors.active={google-sheets}",
    ],
    error:
      /offers google-sheets, but config\.GOOGLE_OAUTH_CLIENT_ID, config\.GOOGLE_OAUTH_REDIRECT_URI, config\.GOOGLE_PICKER_API_KEY, config\.GOOGLE_CLOUD_PROJECT_NUMBER, secrets\.GOOGLE_OAUTH_CLIENT_SECRET, secrets\.OAUTH_STATE_SECRET are not set/,
  },
  {
    // #1362: one blank setting is enough; config.CONNECTOR_TYPES is what's
    // offered when it's set.
    name: "microsoft-excel offered through config with its secret missing (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "config.CONNECTOR_TYPES=sandbox\\,microsoft-excel",
      "--set",
      "config.MICROSOFT_OAUTH_CLIENT_ID=id",
      "--set",
      "config.MICROSOFT_OAUTH_REDIRECT_URI=https://app.example.com/cb",
      "--set",
      "secrets.OAUTH_STATE_SECRET=s",
    ],
    error:
      /offers microsoft-excel, but secrets\.MICROSOFT_OAUTH_CLIENT_SECRET is not set/,
  },
  {
    // #1275: one source for the list, so the egress NetworkPolicy can't open
    // different ports from the ones the API allows.
    name: "the private-host list in config (#1275)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "config.OUTBOUND_ALLOWED_PRIVATE_HOSTS=10.0.0.0/8",
    ],
    error:
      /set outbound\.allowedPrivateHosts, not config\.OUTBOUND_ALLOWED_PRIVATE_HOSTS/,
  },
  {
    name: "a non-string private-host entry (#1275)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-json",
      "outbound.allowedPrivateHosts=[8443]",
    ],
    error: /allowedPrivateHosts|string/,
  },
  {
    // #1362 review: config renders into a ConfigMap, so an OAuth secret there
    // would be readable by anyone who can read ConfigMaps.
    name: "an OAuth secret in config (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "config.OAUTH_STATE_SECRET=s",
    ],
    error: /config\.OAUTH_STATE_SECRET is a secret: set it in secrets/,
  },
  {
    // #1362 review: an unquoted project number is read as a number and
    // renders in scientific notation, which the Picker can't use.
    name: "an unquoted GOOGLE_CLOUD_PROJECT_NUMBER (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "config.GOOGLE_CLOUD_PROJECT_NUMBER=123456789012",
    ],
    error: /GOOGLE_CLOUD_PROJECT_NUMBER must be quoted/,
  },
  {
    // #1276: a single string where a list belongs would render nothing and
    // quietly leave every type active.
    name: "a string connectors.active (#1276)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "connectors.active=rest-api",
    ],
    error: /connectors|active|array/,
  },
  {
    // #1163: a typo'd flag ("yes", "on") must fail, not render a policy
    // the operator didn't mean to turn on.
    name: "a non-boolean networkPolicy.egress.enabled (#1163)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "networkPolicy.egress.enabled=yes",
    ],
    error: /networkPolicy|enabled|boolean/,
  },
  {
    // #946 review: the api pods wait for the bundled DB's first migration,
    // which only the migrate job runs, so this would hang forever.
    name: "bundled DB with migrate disabled on install (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "migrate.enabled=false",
    ],
    error: /migrate\.enabled=false needs an external DB/,
  },
  {
    // #946 review: Ingress rules[].host can't carry a port.
    name: "a bundled issuer host with a port (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...BUNDLED_ISSUER_ARGS,
      "--set",
      "bundledIssuer.host=auth.example.com:8443",
    ],
    error: /bundledIssuer[\s\S]*host/,
  },
  {
    name: "an object storage public host with a port (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "objectStorage.publicHost=s3.example.com:9000",
    ],
    error: /publicHost/,
  },
  {
    // #953: a blank principal would boot no API (#948's guard) and write no
    // platform rows; refuse it at render, like any other required value.
    name: "a blank SYSTEM_ID (#953)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "config.SYSTEM_ID=  ",
    ],
    error: /SYSTEM_ID/,
  },
  {
    // #953 review: the id is stored as given, so " A " would differ from "A".
    name: "a SYSTEM_ID with surrounding whitespace (#953)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-string",
      "config.SYSTEM_ID= a1 ",
    ],
    error: /SYSTEM_ID[\s\S]*whitespace/,
  },
  {
    name: "custom basemap without a style URL (#910)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.basemap.mode=custom",
    ],
    error: /basemap[\s\S]*styleUrl/,
  },
  {
    name: "unknown CSP mode (#1285)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, "--set", "web.csp.mode=off"],
    error: /csp[\s\S]*mode/,
  },
  {
    name: "a basemap host that isn't an http(s) origin (#1285)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.basemap.mode=custom",
      "--set",
      "web.basemap.styleUrl=https://tiles.corp.example/light.json",
      "--set",
      "web.basemap.hosts[0]=tiles.corp.example",
    ],
    error: /basemap[\s\S]*hosts/,
  },
  {
    name: "a wildcard basemap host (#1285)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.basemap.mode=custom",
      "--set",
      "web.basemap.styleUrl=https://tiles.corp.example/light.json",
      "--set",
      "web.basemap.hosts[0]=https://*.corp.example",
    ],
    error: /basemap[\s\S]*hosts/,
  },
  {
    name: "unknown basemap mode (#910)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.basemap.mode=off",
    ],
    error: /basemap[\s\S]*mode/,
  },
  {
    name: "a basemap URL that isn't http(s) (#910)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.basemap.mode=custom",
      "--set",
      "web.basemap.styleUrl=javascript:alert(1)",
    ],
    error: /basemap[\s\S]*styleUrl/,
  },
  {
    // The SPA's reader would reject this at runtime and fall closed to `none`;
    // refusing it here keeps the install-time and runtime gates in agreement.
    name: "a basemap URL with whitespace (#910)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.basemap.mode=custom",
      "--set-string",
      "web.basemap.styleUrl=https:// not a url",
    ],
    error: /basemap[\s\S]*styleUrl/,
  },
  {
    // The issuer URL is the browser's and the API's, so it needs a public host.
    name: "bundled issuer without its host (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.host=app.example.com",
      "--set",
      "bundledIssuer.enabled=true",
    ],
    error: /bundledIssuer\.host/,
  },
  {
    // The realm's redirect URI and web origin are the app's origin.
    name: "bundled issuer without the app's ingress host (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "bundledIssuer.enabled=true",
      "--set",
      "bundledIssuer.host=auth.example.com",
    ],
    error: /ingress\.host/,
  },
];

function helmAvailable() {
  try {
    execFileSync("helm", ["version", "--short"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function run(args) {
  return execFileSync("helm", args, { encoding: "utf8" });
}

// #660: the rendered manifest for one object, so an assertion can check what a
// single workload carries (the migration credentials must stay off the API).
const manifest = (out, kind, name) =>
  out
    .split(/^---$/m)
    .find(
      (doc) =>
        doc.includes(`kind: ${kind}\n`) && doc.includes(`name: ${name}\n`)
    ) ?? "";

const apiHasNoMigrationCreds = (out) => {
  const api = manifest(out, "Deployment", "p-portalai-api");
  return (
    api !== "" &&
    !api.includes("MIGRATE_DATABASE_URL") &&
    !api.includes("MIGRATE_DATABASE_PASSWORD")
  );
};

// #889, #891: every value the ConfigMap carries for `key`. The public URLs
// default from the ingress, so each must render once, or not at all.
const configValues = (out, key) =>
  [
    ...manifest(out, "ConfigMap", "p-portalai-config").matchAll(
      new RegExp(`^\\s+${key}: "([^"]*)"$`, "gm")
    ),
  ].map((m) => m[1]);
// #953: a key's values in the hook copy, which the migrate/upgrade hooks read.
const hookConfigValues = (out, key) =>
  [
    ...manifest(out, "ConfigMap", "p-portalai-hook-config").matchAll(
      new RegExp(`^\\s+${key}: "([^"]*)"$`, "gm")
    ),
  ].map((m) => m[1]);
const webAppUrls = (out) => configValues(out, "WEB_APP_URL");
const publicApiUrls = (out) => configValues(out, "PUBLIC_API_BASE_URL");

// #946: every image a render pulls, so a default install can be checked for
// unavailable registries (Bitnami's images are gone; MinIO publishes none).
const images = (out) =>
  [...out.matchAll(/^\s+image: "?([^"\s]+)"?$/gm)].map((m) => m[1]);

// The init container named `name` in one workload's manifest, if any.
const hasInitContainer = (doc, name) =>
  /initContainers:/.test(doc) && doc.includes(`- name: ${name}\n`);

// #946: the ConfigMap/Secret names a workload loads env from (envFrom).
const envFromNames = (doc) =>
  [...doc.matchAll(/(?:configMapRef|secretRef):\n\s+name: (\S+)/g)].map(
    (m) => m[1]
  );

// #946: a manifest's body from `data:`/`stringData:` on, so two objects can be
// compared on what they carry rather than their names and annotations.
const dataOf = (doc) => doc.slice(doc.search(/^(?:data|stringData):$/m));

// #946: a pre-install/pre-upgrade hook runs before Helm creates or updates the
// release's own ConfigMap and Secret, so a hook job must load its env from
// hook-scoped copies that exist, with this render's values, before it runs.
const hookEnvIsCurrent = (out, secretName) => {
  const cm = manifest(out, "ConfigMap", "p-portalai-hook-config");
  // Deleted once the phase succeeds (#946 review): a hook object outlives
  // `helm uninstall`, and the Secret carries credentials.
  const isEarlyHook = (doc) =>
    doc.includes('"helm.sh/hook": pre-install,pre-upgrade') &&
    doc.includes('"helm.sh/hook-weight": "-10"') &&
    doc.includes(
      '"helm.sh/hook-delete-policy": before-hook-creation,hook-succeeded\n'
    );
  const secretOk =
    secretName === "p-portalai-hook-secret"
      ? isEarlyHook(manifest(out, "Secret", secretName)) &&
        dataOf(manifest(out, "Secret", secretName)) ===
          dataOf(manifest(out, "Secret", "p-portalai-secret"))
      : manifest(out, "Secret", "p-portalai-hook-secret") === "";
  return (
    isEarlyHook(cm) &&
    dataOf(cm) === dataOf(manifest(out, "ConfigMap", "p-portalai-config")) &&
    secretOk
  );
};

const MIGRATION_USER_ARGS = [
  "--set",
  "postgresql.external.migrationUser=owner",
];

// #891: the install notes name a missing public URL in the API's own words.
// `helm template` doesn't render NOTES.txt, so render it as a ConfigMap
// through `tpl` in a scratch copy of the chart.
function renderNotes(args) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portalai-notes-"));
  try {
    const chart = path.join(dir, "chart");
    fs.cpSync(CHART, chart, { recursive: true });
    fs.renameSync(
      path.join(chart, "templates", "NOTES.txt"),
      path.join(chart, "notes.tpl")
    );
    fs.writeFileSync(
      path.join(chart, "templates", "zz-notes.yaml"),
      'apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: rendered-notes\ndata:\n  notes: |\n{{ tpl (.Files.Get "notes.tpl") . | indent 4 }}\n'
    );
    const out = run([
      "template",
      "p",
      chart,
      ...IMAGE_ARGS,
      ...args,
      "--show-only",
      "templates/zz-notes.yaml",
    ]);
    return out.split("notes: |")[1] ?? "";
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The consequence sentences the API logs, from `public-url.util.ts`. */
function apiConsequences() {
  const src = fs.readFileSync(
    path.join(REPO_ROOT, "apps/api/src/utils/public-url.util.ts"),
    "utf8"
  );
  const pick = (key) => {
    const m = new RegExp(`${key}:\\s*"([^"]+)"`).exec(src);
    if (!m) throw new Error(`PUBLIC_URL_CONSEQUENCES.${key} not found`);
    return m[1];
  };
  return {
    WEB_APP_URL: pick("WEB_APP_URL"),
    PUBLIC_API_BASE_URL: pick("PUBLIC_API_BASE_URL"),
  };
}

const flat = (text) => text.replace(/\s+/g, " ");
const notesSay = (notes, key, consequence) =>
  flat(notes).includes(`${key} isn't set`) && flat(notes).includes(consequence);

const notesScenarios = () => {
  const said = apiConsequences();
  return [
    {
      name: "notes: no ingress, no config",
      args: [],
      assertions: [
        [
          "names WEB_APP_URL in the API's words",
          (n) => notesSay(n, "WEB_APP_URL", said.WEB_APP_URL),
        ],
        [
          "names PUBLIC_API_BASE_URL in the API's words",
          (n) => notesSay(n, "PUBLIC_API_BASE_URL", said.PUBLIC_API_BASE_URL),
        ],
      ],
    },
    {
      name: "notes: TLS ingress",
      args: [
        "--set",
        "ingress.enabled=true",
        "--set",
        "ingress.host=app.example.com",
        "--set",
        "ingress.tls.enabled=true",
      ],
      assertions: [
        ["names no missing URL", (n) => !flat(n).includes("isn't set")],
      ],
    },
    {
      name: "notes: only config.PUBLIC_API_BASE_URL",
      args: ["--set", "config.PUBLIC_API_BASE_URL=https://api.example.org"],
      assertions: [
        [
          "names only WEB_APP_URL",
          (n) =>
            flat(n).includes("WEB_APP_URL isn't set") &&
            !flat(n).includes("PUBLIC_API_BASE_URL isn't set"),
        ],
      ],
    },
    {
      name: "notes: bundled issuer + public object storage (#946)",
      args: [
        ...BUNDLED_ISSUER_ARGS,
        "--set",
        "objectStorage.publicHost=s3.example.com",
      ],
      assertions: [
        [
          "says where to sign in and how to read the admin password",
          (n) =>
            flat(n).includes("http://auth.example.com/realms/portalai") &&
            flat(n).includes("get secret p-portalai-keycloak"),
        ],
        [
          "no uploads warning once the object store has a public host",
          (n) =>
            !flat(n).includes("File uploads need objectStorage.publicHost"),
        ],
      ],
    },
    {
      name: "notes: bundled object storage without a public host (#946)",
      args: [],
      assertions: [
        [
          "warns that uploads need objectStorage.publicHost",
          (n) => flat(n).includes("File uploads need objectStorage.publicHost"),
        ],
      ],
    },
    {
      name: "notes: ingress + empty config.PUBLIC_API_BASE_URL",
      args: [
        "--set",
        "ingress.enabled=true",
        "--set",
        "ingress.host=app.example.com",
        "--set",
        "config.PUBLIC_API_BASE_URL=",
      ],
      assertions: [
        [
          "an empty value isn't 'set': the ingress default applies, so no note",
          (n) => !flat(n).includes("PUBLIC_API_BASE_URL isn't set"),
        ],
      ],
    },
  ];
};

// The `web.basemap` values a custom-tile-server install sets (#910).
const CUSTOM_BASEMAP_ARGS = [
  "--set",
  "web.basemap.mode=custom",
  "--set",
  "web.basemap.styleUrl=https://tiles.corp.example/light.json",
  "--set",
  "web.basemap.styleUrlDark=https://tiles.corp.example/dark.json",
  "--set-string",
  "web.basemap.attribution=© Corp tiles",
];

// #1163: the egress NetworkPolicy document, normalised to single spaces so
// assertions read as rules rather than indentation.
function egressPolicy(out) {
  const doc = out
    .split(/^---$/m)
    .find((d) => /kind: NetworkPolicy/.test(d) && /-egress\b/.test(d));
  return doc ? doc.replace(/\s+/g, " ") : "";
}
const EGRESS_ON = ["--set", "networkPolicy.egress.enabled=true"];

// #1508: the job scheduling settings (#1459), as first-class `jobs.*` values.
const JOB_KEYS = [
  "JOBS_BULK_WORKER_CONCURRENCY",
  "JOBS_PER_ORG_CAP_BULK",
  "JOBS_PER_ORG_CAP_QUERY",
  "JOBS_PER_ORG_CAP_PIPELINE",
  "JOB_ORG_DEFER_MS",
];
const JOB_VALUES = {
  "jobs.bulkWorkerConcurrency": "JOBS_BULK_WORKER_CONCURRENCY",
  "jobs.perOrgCap.bulk": "JOBS_PER_ORG_CAP_BULK",
  "jobs.perOrgCap.query": "JOBS_PER_ORG_CAP_QUERY",
  "jobs.perOrgCap.pipeline": "JOBS_PER_ORG_CAP_PIPELINE",
  "jobs.orgDeferMs": "JOB_ORG_DEFER_MS",
};

const scenarios = [
  {
    name: "no job settings set (#1508)",
    args: ["template", "p", CHART, ...IMAGE_ARGS],
    assertions: [
      [
        "renders none, so the app's defaults apply",
        (out) =>
          JOB_KEYS.every(
            (k) =>
              configValues(out, k).length === 0 &&
              hookConfigValues(out, k).length === 0
          ),
      ],
    ],
  },
  {
    name: "every job setting set (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...Object.keys(JOB_VALUES).flatMap((v, i) => ["--set", `${v}=${i + 2}`]),
    ],
    assertions: [
      [
        "renders each into both ConfigMaps, once",
        (out) =>
          Object.values(JOB_VALUES).every(
            (k, i) =>
              configValues(out, k).join() === String(i + 2) &&
              hookConfigValues(out, k).join() === String(i + 2)
          ),
      ],
    ],
  },
  {
    name: "a large job setting from a values file (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set-json",
      'jobs={"orgDeferMs":1000000}',
    ],
    assertions: [
      [
        "renders as a whole number, not 1e+06",
        (out) => configValues(out, "JOB_ORG_DEFER_MS").join() === "1000000",
      ],
    ],
  },
  {
    name: "a job setting in config as well (#1508)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "jobs.orgDeferMs=1000",
      "--set-string",
      "config.JOB_ORG_DEFER_MS=2000",
    ],
    assertions: [
      [
        "the config value wins, rendered once",
        (out) =>
          configValues(out, "JOB_ORG_DEFER_MS").join() === "2000" &&
          hookConfigValues(out, "JOB_ORG_DEFER_MS").join() === "2000",
      ],
    ],
  },
  {
    name: "no private-host list by default (#1275)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, ...EGRESS_ON],
    assertions: [
      [
        "renders no OUTBOUND_ALLOWED_PRIVATE_HOSTS",
        (out) =>
          configValues(out, "OUTBOUND_ALLOWED_PRIVATE_HOSTS").length === 0 &&
          hookConfigValues(out, "OUTBOUND_ALLOWED_PRIVATE_HOSTS").length === 0,
      ],
    ],
  },
  {
    name: "a private-host list and its egress rules (#1275)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EGRESS_ON,
      "--set-json",
      'outbound.allowedPrivateHosts=["erp.corp.internal:8443","10.20.0.0/16:8443","10.20.0.5:*","[fd12:3456::/48]:9000","10.30.0.0/16","192.168.1.0/24:443"]',
    ],
    assertions: [
      [
        "renders the list into both ConfigMaps",
        (out) =>
          [
            configValues(out, "OUTBOUND_ALLOWED_PRIVATE_HOSTS").join(),
            hookConfigValues(out, "OUTBOUND_ALLOWED_PRIVATE_HOSTS").join(),
          ].every(
            (v) =>
              v ===
              "erp.corp.internal:8443,10.20.0.0/16:8443,10.20.0.5:*,[fd12:3456::/48]:9000,10.30.0.0/16,192.168.1.0/24:443"
          ),
      ],
      [
        "an IPv4 range on its port",
        (out) =>
          egressPolicy(out).includes(
            "- to: - ipBlock: cidr: 10.20.0.0/16 ports: - protocol: TCP port: 8443"
          ),
      ],
      [
        "a bare address on any port, as /32 with no ports",
        (out) =>
          / - to: - ipBlock: cidr: 10\.20\.0\.5\/32 (?!ports)/.test(
            egressPolicy(out)
          ),
      ],
      [
        "an IPv6 range on its port",
        (out) =>
          egressPolicy(out).includes(
            "- to: - ipBlock: cidr: fd12:3456::/48 ports: - protocol: TCP port: 9000"
          ),
      ],
      [
        "nothing for a hostname, a default-port range or 443",
        (out) =>
          !/erp\.corp\.internal|10\.30\.0\.0|192\.168\.1\.0/.test(
            egressPolicy(out)
          ),
      ],
    ],
  },
  {
    name: "egress NetworkPolicy off by default (#1163)",
    args: ["template", "p", CHART, ...IMAGE_ARGS],
    assertions: [
      ["renders no NetworkPolicy", (out) => !/kind: NetworkPolicy/.test(out)],
    ],
  },
  {
    name: "egress NetworkPolicy with the bundled services (#1163)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, ...EGRESS_ON],
    assertions: [
      [
        "selects the api, migrate, seed and upgrade pods, egress only",
        (out) =>
          /operator: In values: - api - migrate - seed - upgrade/.test(
            egressPolicy(out)
          ) && /policyTypes: - Egress /.test(egressPolicy(out)),
      ],
      [
        "HTTPS and HTTP to anywhere, IPv4 and IPv6, and to in-cluster pods",
        (out) =>
          egressPolicy(out).includes(
            "- to: - ipBlock: cidr: 0.0.0.0/0 - ipBlock: cidr: ::/0 - namespaceSelector: {} ports: - protocol: TCP port: 443 - protocol: TCP port: 80"
          ),
      ],
      [
        "DNS to kube-system, UDP and TCP",
        (out) =>
          egressPolicy(out).includes(
            "namespaceSelector: matchLabels: kubernetes.io/metadata.name: kube-system - ipBlock: cidr: 169.254.20.10/32 ports: - protocol: UDP port: 53 - protocol: TCP port: 53"
          ),
      ],
      [
        "Postgres, Redis and object storage to their bundled pods",
        (out) =>
          [
            "postgresql port: 5432",
            "redis port: 6379",
            "object-storage port: 8333",
          ].every((rule) =>
            egressPolicy(out).includes(
              "app.kubernetes.io/component: " +
                rule.replace(" port:", " ports: - protocol: TCP port:")
            )
          ),
      ],
      [
        "no Keycloak rule while the bundled issuer is off",
        (out) => !egressPolicy(out).includes("component: keycloak"),
      ],
    ],
  },
  {
    name: "egress NetworkPolicy with external services (#1163)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      "--set",
      "postgresql.external.port=6543",
      "--set",
      "redis.external.url=rediss://cache.example.com:6380",
      "--set",
      "objectStorage.external.endpoint=http://minio.example.com:9000",
      ...EGRESS_ON,
    ],
    assertions: [
      [
        "the external ports, to anywhere",
        (out) =>
          [6543, 6380, 9000].every((port) =>
            egressPolicy(out).includes(
              `- to: - ipBlock: cidr: 0.0.0.0/0 - ipBlock: cidr: ::/0 ports: - protocol: TCP port: ${port}`
            )
          ),
      ],
      [
        "no bundled-pod rules",
        (out) =>
          !/component: (postgresql|redis|object-storage)/.test(
            egressPolicy(out)
          ),
      ],
    ],
  },
  {
    name: "egress NetworkPolicy defaults an external Redis to 6379 and skips a 443 object store (#1163)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      ...EGRESS_ON,
    ],
    assertions: [
      [
        "Postgres 5432 and Redis 6379; the HTTPS object store needs no extra rule",
        (out) => {
          const p = egressPolicy(out);
          const extra = [
            ...p.matchAll(
              /cidr: ::\/0 (?:- namespaceSelector: \{\} )?ports: - protocol: TCP port: (\d+)/g
            ),
          ].map((m) => m[1]);
          return (
            JSON.stringify(extra) === JSON.stringify(["443", "5432", "6379"])
          );
        },
      ],
    ],
  },
  {
    name: "egress NetworkPolicy with IPv6 literal hosts and no port (#1163)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      "--set",
      "redis.external.url=rediss://[fd00::5]",
      "--set",
      "objectStorage.external.endpoint=https://[fd00::9]",
      ...EGRESS_ON,
    ],
    assertions: [
      [
        "Redis defaults to 6379, the object store adds no rule, and no port is 0",
        (out) => {
          const p = egressPolicy(out);
          return (
            p.includes(
              "ipBlock: cidr: ::/0 ports: - protocol: TCP port: 6379"
            ) &&
            !/port: 0\b/.test(p) &&
            !p.includes("port: 5]") &&
            !p.includes("port: 9]")
          );
        },
      ],
    ],
  },
  {
    name: "egress NetworkPolicy with no node-local DNS address (#1163)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EGRESS_ON,
      "--set-json",
      "networkPolicy.egress.dnsIpBlocks=[]",
    ],
    assertions: [
      [
        "DNS only to the DNS namespace",
        (out) =>
          egressPolicy(out).includes(
            "kubernetes.io/metadata.name: kube-system ports: - protocol: UDP port: 53"
          ),
      ],
    ],
  },
  {
    name: "egress NetworkPolicy with the bundled issuer and extraEgress (#1163)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...BUNDLED_ISSUER_ARGS,
      ...EGRESS_ON,
      "--set",
      "networkPolicy.egress.dnsNamespace=dns-system",
      "--set-json",
      'networkPolicy.egress.extraEgress=[{"to":[{"ipBlock":{"cidr":"10.1.2.3/32"}}],"ports":[{"protocol":"TCP","port":11434}]}]',
    ],
    assertions: [
      [
        "Keycloak 8080 to its bundled pods",
        (out) =>
          egressPolicy(out).includes(
            "app.kubernetes.io/component: keycloak ports: - protocol: TCP port: 8080"
          ),
      ],
      [
        "the configured DNS namespace",
        (out) =>
          egressPolicy(out).includes("kubernetes.io/metadata.name: dns-system"),
      ],
      [
        "extraEgress verbatim",
        (out) =>
          egressPolicy(out).includes(
            "- ports: - port: 11434 protocol: TCP to: - ipBlock: cidr: 10.1.2.3/32"
          ),
      ],
    ],
  },
  {
    name: "custom basemap with an upper-case scheme (#910)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.basemap.mode=custom",
      "--set",
      "web.basemap.styleUrl=HTTPS://tiles.corp.example/style.json",
    ],
    assertions: [
      [
        "accepted, as the SPA's reader accepts it",
        (out) =>
          out.includes(
            'BASEMAP_STYLE_URL: "HTTPS://tiles.corp.example/style.json"'
          ),
      ],
    ],
  },
  {
    name: "platform AI account name (#1180)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "web.aiPlatformAccountName=Acme IT",
    ],
    assertions: [
      [
        "AI_PLATFORM_ACCOUNT_NAME reaches the web config.js env",
        (out) => out.includes('AI_PLATFORM_ACCOUNT_NAME: "Acme IT"'),
      ],
    ],
  },
  {
    name: "platform AI account name unset (#1180)",
    args: ["template", "p", CHART, ...IMAGE_ARGS],
    assertions: [
      [
        "renders empty, so the SPA shows its default name",
        (out) => out.includes('AI_PLATFORM_ACCOUNT_NAME: ""'),
      ],
    ],
  },
  {
    name: "custom basemap (#910)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, ...CUSTOM_BASEMAP_ARGS],
    assertions: [
      [
        "BASEMAP_* reach the web config.js env",
        (out) =>
          out.includes('BASEMAP_MODE: "custom"') &&
          out.includes(
            'BASEMAP_STYLE_URL: "https://tiles.corp.example/light.json"'
          ) &&
          out.includes(
            'BASEMAP_STYLE_URL_DARK: "https://tiles.corp.example/dark.json"'
          ) &&
          out.includes('BASEMAP_ATTRIBUTION: "© Corp tiles"'),
      ],
    ],
  },
  {
    name: "CSP knobs (#1285)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...CUSTOM_BASEMAP_ARGS,
      "--set",
      "web.basemap.hosts[0]=https://tiles.corp.example",
      "--set",
      "web.basemap.hosts[1]=https://glyphs.corp.example",
      "--set",
      "web.csp.mode=report-only",
    ],
    assertions: [
      [
        "BASEMAP_HOSTS and CSP_MODE reach the web image's env",
        (out) =>
          out.includes(
            'BASEMAP_HOSTS: "https://tiles.corp.example,https://glyphs.corp.example"'
          ) && out.includes('CSP_MODE: "report-only"'),
      ],
    ],
  },
  {
    // #953: an install may carry its own principal, as prod does. Both
    // renders (the API's config and the hooks' copy) must agree, or the
    // migrate hook writes one principal and the API reads another.
    name: "an explicit SYSTEM_ID (#953)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "config.SYSTEM_ID=5f0c2a7e-0000-4000-8000-000000000000",
    ],
    assertions: [
      [
        "the id renders once in the config and hook copies",
        (out) => {
          const id = "5f0c2a7e-0000-4000-8000-000000000000";
          const ids = configValues(out, "SYSTEM_ID");
          const hook = hookConfigValues(out, "SYSTEM_ID");
          return (
            ids.length === 1 &&
            ids[0] === id &&
            hook.length === 1 &&
            hook[0] === id
          );
        },
      ],
    ],
  },
  {
    // #1276: the install's active connector types reach the API, the worker
    // and the upgrade hook (which seeds is_active from them) from one value.
    name: "connectors.active (#1276)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "connectors.active={file-upload,rest-api}",
    ],
    assertions: [
      [
        "renders once, in the config and hook copies",
        (out) =>
          configValues(out, "CONNECTOR_TYPES").join() ===
            "file-upload,rest-api" &&
          hookConfigValues(out, "CONNECTOR_TYPES").join() ===
            "file-upload,rest-api",
      ],
    ],
  },
  {
    // #1362: with every setting in config and secrets, an OAuth type renders.
    name: "google-sheets offered with its settings (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "connectors.active={sandbox,google-sheets}",
      "--set",
      "config.GOOGLE_OAUTH_CLIENT_ID=id",
      "--set",
      "config.GOOGLE_OAUTH_REDIRECT_URI=https://app.example.com/cb",
      "--set",
      "config.GOOGLE_PICKER_API_KEY=k",
      "--set-string",
      "config.GOOGLE_CLOUD_PROJECT_NUMBER=123",
      "--set",
      "secrets.GOOGLE_OAUTH_CLIENT_SECRET=s",
      "--set",
      "secrets.OAUTH_STATE_SECRET=s",
    ],
    assertions: [
      [
        "renders the offered types",
        (out) =>
          configValues(out, "CONNECTOR_TYPES").join() ===
          "sandbox,google-sheets",
      ],
    ],
  },
  {
    // #1362 review: an install on the default that already has its Google
    // settings keeps Google Sheets on upgrade, rather than losing it.
    name: "the default keeps an OAuth type whose settings are set (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "config.GOOGLE_OAUTH_CLIENT_ID=id",
      "--set",
      "config.GOOGLE_OAUTH_REDIRECT_URI=https://app.example.com/cb",
      "--set",
      "config.GOOGLE_PICKER_API_KEY=k",
      "--set-string",
      "config.GOOGLE_CLOUD_PROJECT_NUMBER=123",
      "--set",
      "secrets.GOOGLE_OAUTH_CLIENT_SECRET=s",
      "--set",
      "secrets.OAUTH_STATE_SECRET=s",
    ],
    assertions: [
      [
        "offers the keyless types and google-sheets",
        (out) =>
          configValues(out, "CONNECTOR_TYPES").join() ===
            "sandbox,file-upload,google-sheets,rest-api" &&
          hookConfigValues(out, "CONNECTOR_TYPES").join() ===
            "sandbox,file-upload,google-sheets,rest-api",
      ],
    ],
  },
  {
    // #1362 review: with an existingSecret the chart can't see the keys, so
    // the default renders nothing: the API offers all five and its boot check
    // names a missing key, rather than the upgrade quietly dropping a type.
    name: "the default with an existingSecret renders no CONNECTOR_TYPES (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "existingSecret=portalai-env",
    ],
    assertions: [
      [
        "no CONNECTOR_TYPES",
        (out) =>
          configValues(out, "CONNECTOR_TYPES").length === 0 &&
          hookConfigValues(out, "CONNECTOR_TYPES").length === 0,
      ],
    ],
  },
  {
    // #1362: the chart can't read an existingSecret, so it leaves the check to
    // the API's boot guard rather than refusing keys it can't see.
    name: "an existingSecret skips the chart's settings check (#1362)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "existingSecret=portalai-env",
      "--set",
      "connectors.active={microsoft-excel}",
    ],
    assertions: [
      [
        "renders the offered type",
        (out) =>
          configValues(out, "CONNECTOR_TYPES").join() === "microsoft-excel",
      ],
    ],
  },
  {
    // #1276: an explicit config value wins over connectors.active, and the
    // key renders once (a duplicate YAML key would be a parse error).
    name: "CONNECTOR_TYPES in config wins (#1276)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "connectors.active={rest-api}",
      "--set",
      "config.CONNECTOR_TYPES=file-upload",
    ],
    assertions: [
      [
        "renders the config value once",
        (out) =>
          configValues(out, "CONNECTOR_TYPES").join() === "file-upload" &&
          hookConfigValues(out, "CONNECTOR_TYPES").join() === "file-upload",
      ],
    ],
  },
  {
    // #953 review: a falsy-looking value (`--set config.SYSTEM_ID=0`) once fell
    // through to "SYSTEM"; it's a string id like any other.
    name: "a numeric-looking SYSTEM_ID (#953)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "config.SYSTEM_ID=0",
    ],
    assertions: [
      [
        "renders as given, in both copies",
        (out) =>
          configValues(out, "SYSTEM_ID").join() === "0" &&
          hookConfigValues(out, "SYSTEM_ID").join() === "0",
      ],
    ],
  },
  {
    name: "defaults (api + web + bundled data deps)",
    args: ["template", "p", CHART, ...IMAGE_ARGS],
    assertions: [
      [
        "with no OAuth settings, offers the keyless types (#1362)",
        (out) =>
          configValues(out, "CONNECTOR_TYPES").join() ===
            "sandbox,file-upload,rest-api" &&
          hookConfigValues(out, "CONNECTOR_TYPES").join() ===
            "sandbox,file-upload,rest-api",
      ],
      ["api liveness probe", (out) => out.includes("path: /api/health\n")],
      ["api readiness probe", (out) => out.includes("path: /api/health/ready")],
      ["non-root workloads", (out) => out.includes("runAsNonRoot: true")],
      [
        "no basemap by default: no third-party tile egress (#910)",
        (out) =>
          out.includes('BASEMAP_MODE: "none"') &&
          // #1285: the policy enforces by default, with no extra basemap hosts.
          out.includes('CSP_MODE: "enforce"') &&
          out.includes('BASEMAP_HOSTS: ""'),
      ],
      [
        "api image reference",
        (out) => out.includes('image: "example/api:test"'),
      ],
      [
        "web image reference",
        (out) => out.includes('image: "example/web:test"'),
      ],
      [
        "no WEB_APP_URL without an ingress or config (#889)",
        (out) => webAppUrls(out).length === 0,
      ],
      [
        "no PUBLIC_API_BASE_URL without an ingress or config (#891)",
        (out) => publicApiUrls(out).length === 0,
      ],
      [
        // #946 review: with the object-storage component the s3 Service
        // selected the Job's pod (Ready, listening on nothing) as an endpoint.
        "bucket Job's pod isn't selected by the s3 Service (#946)",
        (out) => {
          const job = manifest(out, "Job", "p-portalai-s3-bucket");
          return (
            job !== "" &&
            !/app\.kubernetes\.io\/component: object-storage\n/.test(job) &&
            job.includes("app.kubernetes.io/component: object-storage-bucket\n")
          );
        },
      ],
      [
        // #946 review: the checksum hashed only the secret key, so renaming
        // the bucket (which the identity is scoped to) never restarted the
        // server, which reads s3.json only at start.
        "object storage rolls when its identity's bucket changes (#946)",
        (out) => {
          const sum = (o) =>
            /checksum\/identities: (\S+)/.exec(
              manifest(o, "StatefulSet", "p-portalai-s3")
            )?.[1];
          const renamed = run([
            "template",
            "p",
            CHART,
            ...IMAGE_ARGS,
            "--set",
            "objectStorage.bucket=renamed-uploads",
            "--set",
            "objectStorage.auth.secretKey=fixed",
          ]);
          const same = run([
            "template",
            "p",
            CHART,
            ...IMAGE_ARGS,
            "--set",
            "objectStorage.auth.secretKey=fixed",
          ]);
          return !!sum(same) && sum(same) !== sum(renamed);
        },
      ],
      [
        // #946 adversarial: `weed server` defaults to 8 volume slots and 30 GB
        // volumes; its internal collection took 7 and the bucket the last, so a
        // renamed bucket had nowhere to grow (500 "No writable volumes").
        "object storage sizes volume slots from its disk (#946)",
        (out) => {
          const sts = manifest(out, "StatefulSet", "p-portalai-s3");
          return (
            sts.includes("- -volume.max=0\n") &&
            sts.includes("- -master.volumeSizeLimitMB=512\n")
          );
        },
      ],
      [
        // #946 review: a word match took portalai-uploads-old for the bucket.
        "bucket Job matches the bucket name exactly (#946)",
        (out) =>
          manifest(out, "Job", "p-portalai-s3-bucket").includes(
            `awk '{print $1}' | grep -qxF "portalai-uploads"`
          ),
      ],
      [
        // Found on the live install: without it the API creates no users
        // (createdBy undefined), so every first sign-in answered 500.
        "SYSTEM_ID defaults to SYSTEM, once, in the config and hook copies (#946, #953)",
        (out) => {
          const ids = configValues(out, "SYSTEM_ID");
          const hook = hookConfigValues(out, "SYSTEM_ID");
          return (
            ids.length === 1 &&
            ids[0] === "SYSTEM" &&
            hook.length === 1 &&
            hook[0] === "SYSTEM"
          );
        },
      ],
      [
        "api reads env from ConfigMap + Secret",
        (out) => out.includes("configMapRef:") && out.includes("secretRef:"),
      ],
      [
        "bundled DATABASE_URL points at the postgresql service",
        (out) =>
          /DATABASE_URL: "postgresql:\/\/[^"]*@p-portalai-postgresql:5432\//.test(
            out
          ),
      ],
      [
        "bundled REDIS_URL points at the redis service",
        (out) => out.includes('REDIS_URL: "redis://p-portalai-redis:6379"'),
      ],
      [
        "bundled deps are the chart's own StatefulSets (#946)",
        (out) =>
          ["p-portalai-postgresql", "p-portalai-redis", "p-portalai-s3"].every(
            (name) => manifest(out, "StatefulSet", name) !== ""
          ),
      ],
      [
        "bundled DB runs PostGIS",
        (out) =>
          manifest(out, "StatefulSet", "p-portalai-postgresql").includes(
            'image: "imresamu/postgis:17-3.5"'
          ),
      ],
      [
        "bundled object storage runs SeaweedFS (#946)",
        (out) =>
          manifest(out, "StatefulSet", "p-portalai-s3").includes(
            'image: "chrislusf/seaweedfs:'
          ),
      ],
      [
        "no image from Bitnami or MinIO, and none floating on latest (#946)",
        (out) => {
          const all = images(out);
          return (
            all.length > 0 &&
            all.every(
              (img) =>
                !/(^|\/)(bitnami|bitnamilegacy|minio)\//.test(img) &&
                /:[^/]+$/.test(img) &&
                !img.endsWith(":latest")
            )
          );
        },
      ],
      [
        "bundled Redis stays plaintext: no REDIS_TLS_CA (#852)",
        (out) => !out.includes("REDIS_TLS_CA"),
      ],
      [
        "every bundled dep keeps its data on a volume claim",
        (out) =>
          ["p-portalai-postgresql", "p-portalai-redis", "p-portalai-s3"].every(
            (name) =>
              manifest(out, "StatefulSet", name).includes(
                "volumeClaimTemplates:"
              )
          ),
      ],
      [
        "bundled DB: first-install migrate is a plain Job that waits for the DB, not a pre-install hook (#946)",
        (out) => {
          const job = manifest(out, "Job", "p-portalai-migrate");
          return (
            job.includes('command: ["node", "dist/scripts/db-migrate.js"]') &&
            !job.includes('"helm.sh/hook"') &&
            hasInitContainer(job, "wait-for-db")
          );
        },
      ],
      [
        // Found on the live install: the wait runs as uid 1000, which has no
        // passwd entry in the postgres image, so pg_isready without -U can't
        // pick a user and never attempts a connection ("no attempt").
        "bundled DB: the migrate wait names its user (#946)",
        (out) =>
          /pg_isready -U portalai /.test(
            manifest(out, "Job", "p-portalai-migrate")
          ),
      ],
      [
        // Found on the live install: runAsNonRoot refuses a non-numeric user
        // it can't verify, so the chart gives the uid numerically whatever
        // the image's USER says (the image ends on `USER 101` since #1096).
        "web pod runs as a numeric non-root user (the web image's 101)",
        (out) =>
          /runAsUser: 101\n/.test(
            manifest(out, "Deployment", "p-portalai-web")
          ),
      ],
      [
        "bundled DB: the API and the seed wait for the migrations (#946)",
        (out) =>
          hasInitContainer(
            manifest(out, "Deployment", "p-portalai-api"),
            "wait-for-migrations"
          ) &&
          hasInitContainer(
            manifest(out, "Job", "p-portalai-seed"),
            "wait-for-migrations"
          ),
      ],
      [
        "seed hook: post-install + command",
        (out) =>
          out.includes('"helm.sh/hook": post-install') &&
          out.includes('command: ["node", "dist/db/seed.js"]'),
      ],
      [
        "bundled object storage: a hook creates the bucket (#946)",
        (out) => {
          const job = manifest(out, "Job", "p-portalai-s3-bucket");
          return (
            job.includes('"helm.sh/hook": post-install,post-upgrade') &&
            job.includes("s3.bucket.create -name portalai-uploads")
          );
        },
      ],
      [
        "bundled object storage: the API signs with its credentials (#946)",
        (out) => {
          const api = manifest(out, "Deployment", "p-portalai-api");
          return ["AWS_ACCESS_KEY_ID", "AWS_SECRET_ACCESS_KEY"].every((key) =>
            new RegExp(
              `- name: ${key}\\n\\s+valueFrom:\\n\\s+secretKeyRef:\\n\\s+name: p-portalai-s3\\n`
            ).test(api)
          );
        },
      ],
      [
        "bundled object storage: no public host, so the in-cluster endpoint",
        (out) =>
          out.includes('UPLOAD_S3_ENDPOINT: "http://p-portalai-s3:8333"'),
      ],
      [
        // Found on the live install: a value added on upgrade (SYSTEM_ID)
        // never reached the upgrade's seed, which read the previous release's
        // ConfigMap.
        "upgrade job reads hook env that carries this render's values (#946)",
        (out) =>
          hookEnvIsCurrent(out, "p-portalai-hook-secret") &&
          envFromNames(manifest(out, "Job", "p-portalai-upgrade")).join() ===
            "p-portalai-hook-config,p-portalai-hook-secret",
      ],
      [
        // The README's upgrade signal is the job's log; deleting the job on
        // success left nothing to read.
        "hook jobs are kept after success, replaced on the next run (#946)",
        (out) =>
          ["p-portalai-upgrade", "p-portalai-seed"].every((job) =>
            manifest(out, "Job", job).includes(
              '"helm.sh/hook-delete-policy": before-hook-creation\n'
            )
          ),
      ],
      [
        "upgrade hook: pre-upgrade + db-upgrade command",
        (out) =>
          out.includes('"helm.sh/hook": pre-upgrade') &&
          out.includes('command: ["node", "dist/scripts/db-upgrade.js"]'),
      ],
      [
        "bundled: migrate + upgrade jobs provision the reader role as the subchart's postgres superuser (#660)",
        (out) =>
          ["p-portalai-migrate", "p-portalai-upgrade"].every((job) => {
            const doc = manifest(out, "Job", job);
            return (
              doc.includes("name: p-portalai-postgresql\n") &&
              doc.includes("key: postgres-password") &&
              doc.includes("name: MIGRATE_DATABASE_PASSWORD") &&
              doc.includes(
                'value: "postgresql://postgres@p-portalai-postgresql:5432/portalai"'
              )
            );
          }),
      ],
      [
        "the API pods never get the migration credentials (#660)",
        apiHasNoMigrationCreds,
      ],
      [
        "no ingress or bundled issuer by default",
        (out) => !out.includes("kind: Ingress") && !out.includes("keycloak"),
      ],
    ],
  },
  {
    name: "ingress enabled",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.host=app.example.com",
      "--set",
      "ingress.className=nginx",
      "--set",
      "ingress.tls.enabled=true",
      "--set",
      "ingress.tls.secretName=app-tls",
    ],
    assertions: [
      ["Ingress renders", (out) => out.includes("kind: Ingress")],
      [
        "routes /api to the api service",
        (out) => /path: \/api\b[\s\S]*?name: p-portalai-api/.test(out),
      ],
      [
        "routes / to the web service",
        (out) => /name: p-portalai-web\b/.test(out),
      ],
      ["TLS secret wired", (out) => out.includes('secretName: "app-tls"')],
      [
        "invite links default to the ingress origin (#889)",
        (out) => webAppUrls(out).join() === "https://app.example.com",
      ],
      [
        "webhook callbacks default to the ingress origin (#891)",
        (out) => publicApiUrls(out).join() === "https://app.example.com",
      ],
    ],
  },
  {
    name: "ingress without TLS (#889)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.host=portal.corp",
    ],
    assertions: [
      [
        "invite links default to http on the ingress host",
        (out) => webAppUrls(out).join() === "http://portal.corp",
      ],
      [
        "webhook callbacks default to http on the ingress host",
        (out) => publicApiUrls(out).join() === "http://portal.corp",
      ],
    ],
  },
  {
    name: "an empty config URL falls back to the ingress default (#891)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.host=app.example.com",
      "--set",
      "config.PUBLIC_API_BASE_URL=",
    ],
    assertions: [
      [
        "PUBLIC_API_BASE_URL renders once, from the ingress",
        (out) => publicApiUrls(out).join() === "http://app.example.com",
      ],
    ],
  },
  {
    name: "explicit config URLs beat the ingress defaults (#889, #891)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.host=app.example.com",
      "--set",
      "config.WEB_APP_URL=https://portal.example.org",
      "--set",
      "config.PUBLIC_API_BASE_URL=https://api.example.org",
    ],
    assertions: [
      [
        "WEB_APP_URL renders once, from config",
        (out) => webAppUrls(out).join() === "https://portal.example.org",
      ],
      [
        "PUBLIC_API_BASE_URL renders once, from config",
        (out) => publicApiUrls(out).join() === "https://api.example.org",
      ],
    ],
  },
  {
    name: "bundled issuer (#946)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, ...BUNDLED_ISSUER_ARGS],
    assertions: [
      [
        "Keycloak runs from the official image",
        (out) =>
          manifest(out, "StatefulSet", "p-portalai-keycloak").includes(
            'image: "quay.io/keycloak/keycloak:'
          ),
      ],
      [
        "Keycloak serves its public host and imports the realm",
        (out) => {
          const kc = manifest(out, "StatefulSet", "p-portalai-keycloak");
          return (
            kc.includes("--hostname=http://auth.example.com") &&
            kc.includes("--import-realm")
          );
        },
      ],
      [
        "the realm grants the SPA's origin, PKCE and the API audience",
        (out) => {
          const realm = JSON.parse(
            /realm\.json: \|-?\n([\s\S]*?)(?=\n\S|\n---|$)/.exec(
              manifest(out, "ConfigMap", "p-portalai-keycloak-realm")
            )?.[1] ?? "null"
          );
          const client = realm?.clients?.find(
            (c) => c.clientId === "portalai-web"
          );
          return (
            realm?.realm === "portalai" &&
            realm.registrationAllowed === false &&
            client?.publicClient === true &&
            client.redirectUris.includes("http://app.example.com") &&
            client.webOrigins.includes("http://app.example.com") &&
            client.attributes["pkce.code.challenge.method"] === "S256" &&
            client.optionalClientScopes.includes("offline_access") &&
            client.defaultClientScopes.includes("email") &&
            client.protocolMappers.some(
              (m) =>
                m.protocolMapper === "oidc-audience-mapper" &&
                m.config["included.custom.audience"] === "portalai-api"
            )
          );
        },
      ],
      [
        "OIDC_* default from the bundled issuer",
        (out) =>
          configValues(out, "OIDC_ISSUER").join() ===
            "http://auth.example.com/realms/portalai" &&
          configValues(out, "OIDC_AUDIENCE").join() === "portalai-api" &&
          configValues(out, "OIDC_CLIENT_ID").join() === "portalai-web",
      ],
      [
        "the ingress routes the issuer host to Keycloak",
        (out) =>
          /host: "auth\.example\.com"[\s\S]*?name: p-portalai-keycloak\n/.test(
            manifest(out, "Ingress", "p-portalai")
          ),
      ],
    ],
  },
  {
    name: "explicit oidc.* beats the bundled issuer (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...BUNDLED_ISSUER_ARGS,
      "--set",
      "oidc.issuer=https://idp.corp.example/realms/x",
      "--set",
      "oidc.audience=corp-api",
      "--set",
      "oidc.clientId=corp-web",
    ],
    assertions: [
      [
        "the explicit values render, once each",
        (out) =>
          configValues(out, "OIDC_ISSUER").join() ===
            "https://idp.corp.example/realms/x" &&
          configValues(out, "OIDC_AUDIENCE").join() === "corp-api" &&
          configValues(out, "OIDC_CLIENT_ID").join() === "corp-web",
      ],
    ],
  },
  {
    name: "bundled object storage on a public host (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      "--set",
      "ingress.enabled=true",
      "--set",
      "ingress.host=app.example.com",
      "--set",
      "objectStorage.publicHost=s3.example.com",
    ],
    assertions: [
      [
        "presigned URLs carry the public host",
        (out) => out.includes('UPLOAD_S3_ENDPOINT: "http://s3.example.com"'),
      ],
      [
        "the ingress routes it to the object store",
        (out) =>
          /host: "s3\.example\.com"[\s\S]*?name: p-portalai-s3\n[\s\S]*?number: 8333/.test(
            manifest(out, "Ingress", "p-portalai")
          ),
      ],
    ],
  },
  {
    // #946 review: "external" refuses plain http from a public client IP,
    // so sign-in was impossible on any http install but a private network.
    name: "bundled issuer realm's TLS requirement follows ingress TLS (#946)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, ...BUNDLED_ISSUER_ARGS],
    assertions: [
      [
        "http ingress: sslRequired none",
        (out) =>
          /"sslRequired": "none"/.test(
            manifest(out, "ConfigMap", "p-portalai-keycloak-realm")
          ),
      ],
      [
        "TLS ingress: sslRequired external",
        () =>
          /"sslRequired": "external"/.test(
            manifest(
              run([
                "template",
                "p",
                CHART,
                ...IMAGE_ARGS,
                ...BUNDLED_ISSUER_ARGS,
                "--set",
                "ingress.tls.enabled=true",
                "--set",
                "ingress.tls.secretName=tls",
              ]),
              "ConfigMap",
              "p-portalai-keycloak-realm"
            )
          ),
      ],
    ],
  },
  {
    name: "hooks disabled (external DB)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      "--set",
      "migrate.enabled=false",
      "--set",
      "seed.enabled=false",
      "--set",
      "upgrade.enabled=false",
    ],
    assertions: [
      [
        "no migrate/seed/upgrade jobs render when disabled",
        (out) =>
          !out.includes("db-migrate.js") &&
          !out.includes("dist/db/seed.js") &&
          !out.includes("db-upgrade.js"),
      ],
    ],
  },
  {
    name: "existingSecret (#946)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      "--set",
      "existingSecret=operator-env",
    ],
    assertions: [
      [
        "hook jobs read the operator's Secret; no chart copy renders",
        (out) =>
          hookEnvIsCurrent(out, "operator-env") &&
          ["p-portalai-migrate", "p-portalai-upgrade"].every(
            (job) =>
              envFromNames(manifest(out, "Job", job)).join() ===
              "p-portalai-hook-config,operator-env"
          ),
      ],
    ],
  },
  {
    name: "external (managed endpoints)",
    args: ["template", "p", CHART, ...IMAGE_ARGS, ...EXTERNAL_ARGS],
    assertions: [
      [
        "external DATABASE_URL",
        (out) =>
          out.includes(
            'DATABASE_URL: "postgresql://portalai:pw@db.example.com:5432/portalai"'
          ),
      ],
      [
        "external REDIS_URL",
        (out) => out.includes('REDIS_URL: "redis://cache.example.com:6379"'),
      ],
      [
        "external S3 endpoint",
        (out) => out.includes('UPLOAD_S3_ENDPOINT: "https://s3.example.com"'),
      ],
      [
        "no bundled dep objects render",
        (out) =>
          !out.includes("kind: StatefulSet") &&
          !out.includes("p-portalai-postgresql") &&
          !out.includes("p-portalai-redis") &&
          !out.includes("p-portalai-s3"),
      ],
      [
        "external DB: migrate stays a pre-install hook, with no waits",
        (out) => {
          const job = manifest(out, "Job", "p-portalai-migrate");
          return (
            job.includes('"helm.sh/hook": pre-install\n') &&
            !job.includes("initContainers:") &&
            !manifest(out, "Deployment", "p-portalai-api").includes(
              "initContainers:"
            )
          );
        },
      ],
      [
        // The release's ConfigMap and Secret don't exist yet during
        // pre-install, so the migrate hook can't load env from them.
        "external DB: the pre-install migrate reads the hook env (#946)",
        (out) =>
          hookEnvIsCurrent(out, "p-portalai-hook-secret") &&
          envFromNames(manifest(out, "Job", "p-portalai-migrate")).join() ===
            "p-portalai-hook-config,p-portalai-hook-secret" &&
          manifest(out, "Job", "p-portalai-migrate").includes(
            '"helm.sh/hook-delete-policy": before-hook-creation\n'
          ),
      ],
      [
        "external object storage: credentials are the operator's, not the chart's",
        (out) =>
          !manifest(out, "Deployment", "p-portalai-api").includes(
            "AWS_ACCESS_KEY_ID"
          ),
      ],
      [
        "no migration user configured: migrations run as DATABASE_URL (#660)",
        (out) =>
          !out.includes("MIGRATE_DATABASE_URL") &&
          manifest(out, "Secret", "p-portalai-migrate") === "",
      ],
      [
        "no CA secret configured: no REDIS_TLS_CA (#852)",
        (out) => !out.includes("REDIS_TLS_CA"),
      ],
    ],
  },
  {
    // #852: a managed TLS Redis whose cert chains to a private CA.
    name: "external rediss:// + private CA (#852)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      "--set",
      "redis.external.url=rediss://cache.example.com:6380",
      "--set",
      "redis.external.tls.caSecret.name=redis-ca",
    ],
    assertions: [
      [
        "REDIS_URL keeps the rediss:// scheme",
        (out) => out.includes('REDIS_URL: "rediss://cache.example.com:6380"'),
      ],
      [
        "the API reads REDIS_TLS_CA from the CA secret (default key ca.crt)",
        (out) => {
          const api = manifest(out, "Deployment", "p-portalai-api");
          return /- name: REDIS_TLS_CA\n\s+valueFrom:\n\s+secretKeyRef:\n\s+name: redis-ca\n\s+key: ca\.crt/.test(
            api
          );
        },
      ],
    ],
  },
  {
    name: "external + migration user, inline password (#660)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      ...MIGRATION_USER_ARGS,
      "--set",
      "postgresql.external.migrationPassword=owner-pw",
    ],
    assertions: [
      [
        "migration jobs get MIGRATE_DATABASE_URL for the migration user",
        (out) =>
          ["p-portalai-migrate", "p-portalai-upgrade"].every((job) =>
            manifest(out, "Job", job).includes(
              'value: "postgresql://owner@db.example.com:5432/portalai"'
            )
          ),
      ],
      [
        "the inline password lives in its own hook Secret, not the app Secret",
        (out) => {
          const own = manifest(out, "Secret", "p-portalai-migrate");
          const app = manifest(out, "Secret", "p-portalai-secret");
          return (
            own.includes('password: "owner-pw"') &&
            own.includes('"helm.sh/hook": pre-install,pre-upgrade') &&
            !app.includes("owner-pw")
          );
        },
      ],
      [
        "the API pods never get the migration credentials",
        apiHasNoMigrationCreds,
      ],
    ],
  },
  {
    name: "external + migration password with URL-special characters (#660)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      ...MIGRATION_USER_ARGS,
      "--set-string",
      "postgresql.external.migrationPassword=p@ss/w:rd",
    ],
    assertions: [
      [
        "the password never enters the URL, so the host can't shift",
        (out) =>
          ["p-portalai-migrate", "p-portalai-upgrade"].every((job) => {
            const doc = manifest(out, "Job", job);
            const url = /name: MIGRATE_DATABASE_URL\n\s+value: "([^"]+)"/.exec(
              doc
            )?.[1];
            return (
              url === "postgresql://owner@db.example.com:5432/portalai" &&
              new URL(url).hostname === "db.example.com" &&
              !doc.includes("p@ss")
            );
          }),
      ],
    ],
  },
  {
    name: "external + migration user, existing Secret (#660)",
    args: [
      "template",
      "p",
      CHART,
      ...IMAGE_ARGS,
      ...EXTERNAL_ARGS,
      ...MIGRATION_USER_ARGS,
      "--set",
      "postgresql.external.migrationExistingSecret.name=db-owner",
      "--set",
      "postgresql.external.migrationExistingSecret.key=pw",
    ],
    assertions: [
      [
        "migration jobs read the password from the existing Secret",
        (out) =>
          ["p-portalai-migrate", "p-portalai-upgrade"].every((job) => {
            const doc = manifest(out, "Job", job);
            return (
              doc.includes("name: db-owner\n") && doc.includes("key: pw\n")
            );
          }),
      ],
      [
        "no chart-rendered migrate Secret",
        (out) => manifest(out, "Secret", "p-portalai-migrate") === "",
      ],
    ],
  },
];

function main() {
  if (!helmAvailable()) {
    console.warn(
      "⚠️  helm not found on PATH — skipping chart checks. " +
        "(CI installs helm; install it locally to run this check.)"
    );
    process.exit(0);
  }

  const failures = [];

  try {
    run(["lint", CHART]);
    console.log("✓ helm lint clean");
  } catch (err) {
    console.error("✗ helm lint failed:\n" + (err.stdout || err.message));
    failures.push("helm lint");
  }

  for (const scenario of scenarios) {
    let out;
    try {
      out = run(scenario.args);
    } catch (err) {
      console.error(
        `✗ helm template [${scenario.name}] failed to render:\n` +
          (err.stderr || err.stdout || err.message)
      );
      failures.push(`render: ${scenario.name}`);
      continue;
    }
    for (const [label, predicate] of scenario.assertions) {
      if (predicate(out)) {
        console.log(`✓ [${scenario.name}] ${label}`);
      } else {
        console.error(`✗ [${scenario.name}] ${label}`);
        failures.push(`${scenario.name}: ${label}`);
      }
    }
  }

  for (const scenario of rejectScenarios) {
    try {
      run(scenario.args);
      console.error(`✗ [${scenario.name}] rendered, but must be refused`);
      failures.push(`reject: ${scenario.name}`);
    } catch (err) {
      const message = String(err.stderr || err.stdout || err.message);
      if (scenario.error.test(message)) {
        console.log(`✓ [${scenario.name}] refused`);
      } else {
        console.error(
          `✗ [${scenario.name}] failed for another reason:\n${message}`
        );
        failures.push(`reject: ${scenario.name}`);
      }
    }
  }

  for (const scenario of notesScenarios()) {
    let notes;
    try {
      notes = renderNotes(scenario.args);
    } catch (err) {
      console.error(
        `✗ [${scenario.name}] failed to render:\n` +
          (err.stderr || err.stdout || err.message)
      );
      failures.push(`render: ${scenario.name}`);
      continue;
    }
    for (const [label, predicate] of scenario.assertions) {
      if (predicate(notes)) {
        console.log(`✓ [${scenario.name}] ${label}`);
      } else {
        console.error(`✗ [${scenario.name}] ${label}`);
        failures.push(`${scenario.name}: ${label}`);
      }
    }
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} helm chart check(s) failed.`);
    process.exit(1);
  }
  console.log("\nAll helm chart checks passed.");
}

main();
