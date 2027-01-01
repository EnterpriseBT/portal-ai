/**
 * Deploy-surface parity guard (#382).
 *
 * `GEOCODING_API_KEY` (#315) was added to `backend.yml`, to `deploy-dev.yml`,
 * to `.env.example` and to the repo secrets — and missed in `catalog.ts`, the
 * one file whose omission has no deploy-time failure mode. `portalops vars`
 * therefore reported a complete environment while a required secret was
 * absent from its own inventory. Nothing would have caught the next one.
 *
 * Two subset assertions, deliberately NOT equality in either direction:
 *
 *   1. Every secret the task definition consumes is in the catalog. The
 *      catalog legitimately holds more — SUPPORT/SALES/ADMIN_EMAIL are baked
 *      into the web and site bundles at build time, and AUTH0_CLI_CLIENT_ID
 *      is read only by `portalai login`. None reaches the API container.
 *
 *   2. Every required `SecretArn*` parameter is passed by every workflow that
 *      deploys the stack. A parameter with a Default is optional by
 *      construction, so only defaultless ones are required.
 *
 * The catalog's membership rule, so the next omission is legible: a variable
 * belongs in CATALOG **iff** it is an operator-settable per-environment value
 * stored in Secrets Manager or SSM. Template-computed values (REDIS_URL, the
 * UPLOAD_S3_* trio, the redirect URIs) are correctly absent.
 */

import fs from "node:fs";
import path from "node:path";

import { parseDocument } from "yaml";

import { BUILTIN_ENVIRONMENTS } from "@portalai/cli-env";

import { CATALOG, pathFor } from "../catalog.js";

/** Walk up from cwd to the repo root — jest may run from either the package
 *  directory or the monorepo root depending on the invoking script. */
function repoRoot(): string {
  let dir = process.cwd();
  for (let i = 0; i < 10; i++) {
    if (fs.existsSync(path.join(dir, "infra/cloudformation/backend.yml")))
      return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("repo root not found from " + process.cwd());
}

const ROOT = repoRoot();
const BACKEND_YML = path.join(ROOT, "infra/cloudformation/backend.yml");

/** Only the shape this guard reads — the template is far larger. */
interface ContainerDefinition {
  Environment: unknown;
  Secrets: unknown;
}
interface BackendTemplate {
  Parameters: Record<string, { Default?: unknown }>;
  Resources: {
    TaskDefinition: {
      Properties: { ContainerDefinitions: ContainerDefinition[] };
    };
  };
}

/** CloudFormation's short tags (!Sub, !Ref, !If, …) parse cleanly here —
 *  `yaml` keeps unknown tags rather than throwing. */
function loadTemplate(): BackendTemplate {
  const doc = parseDocument(fs.readFileSync(BACKEND_YML, "utf8"), {
    logLevel: "silent",
  });
  expect(doc.errors).toHaveLength(0);
  return doc.toJS({ maxAliasCount: -1 }) as BackendTemplate;
}

/** The account-global IAM stack, parsed the same way. */
interface IamStatement {
  Sid?: string;
  Effect: string;
  Action?: string[];
  NotAction?: string[];
  Resource: unknown;
  Condition?: Record<string, Record<string, string>>;
}
interface IamTemplate {
  Resources: Record<
    string,
    {
      Type: string;
      Properties: {
        Groups?: string[];
        Roles?: string[];
        ManagedPolicyName?: string;
        PolicyDocument: { Statement: IamStatement[] };
      };
      DeletionPolicy?: string;
      UpdateReplacePolicy?: string;
    }
  >;
  Metadata?: { StackName?: string };
}
function loadIam(file = "iam.yml"): IamTemplate {
  const doc = parseDocument(
    fs.readFileSync(path.join(ROOT, "infra/cloudformation", file), "utf8"),
    { logLevel: "silent" }
  );
  expect(doc.errors).toHaveLength(0);
  return doc.toJS({ maxAliasCount: -1 }) as IamTemplate;
}

/** Account IAM templates whose policies attach to the deploy roles by name
 *  (#1206: iam.yml reached the inline-template limit, so these grow by
 *  companion templates). */
const DEPLOY_GRANT_TEMPLATES: readonly string[] = [
  "iam.yml",
  "iam-tagging.yml",
  "iam-deploy-infra.yml",
];
/** Every account IAM template: the grants plus the roles/guard stack. */
const ACCOUNT_IAM_TEMPLATES: readonly string[] = [
  ...DEPLOY_GRANT_TEMPLATES,
  "iam-deploy-roles.yml",
];
/** The stack an account IAM template is applied as, from its Metadata. */
function stackNameOf(file: string): string {
  const name = loadIam(file).Metadata?.StackName;
  if (!name) throw new Error(`${file} declares no Metadata.StackName`);
  return name;
}

/** Collect every `Name` at any depth. A conditional entry (`!If [Cond, {…},
 *  AWS::NoValue]`) parses to an array, so a flat `.map(e => e.Name)` would
 *  silently skip it — which is exactly how GITHUB_DISPATCH_TOKEN is declared. */
function collectNames(node: unknown, found: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const child of node) collectNames(child, found);
  } else if (node && typeof node === "object") {
    for (const [key, value] of Object.entries(node)) {
      if (key === "Name" && typeof value === "string") found.push(value);
      else collectNames(value, found);
    }
  }
  return found;
}

function container(): ContainerDefinition {
  const tpl = loadTemplate();
  return tpl.Resources.TaskDefinition.Properties.ContainerDefinitions[0];
}

/** Every workflow that deploys backend.yml, by file name → contents. */
function backendDeployWorkflows(): Array<[string, string]> {
  const dir = path.join(ROOT, ".github/workflows");
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .map(
      (f) => [f, fs.readFileSync(path.join(dir, f), "utf8")] as [string, string]
    )
    .filter(([, body]) => body.includes("infra/cloudformation/backend.yml"));
}

describe("every secret backend.yml consumes is in the portalops catalog (#382)", () => {
  const cataloged = new Set(CATALOG.map((e) => e.key));

  it("covers the task definition's Secrets block", () => {
    const names = collectNames(container().Secrets);
    expect(names.length).toBeGreaterThan(0);

    const missing = names.filter((n) => !cataloged.has(n));
    expect(missing).toEqual([]);
  });

  it("finds the conditionally-declared secrets too", () => {
    // Regression pin: GITHUB_DISPATCH_TOKEN is behind !If, and a naive
    // collector drops it — which would leave a hole in the guard itself.
    expect(collectNames(container().Secrets)).toContain(
      "GITHUB_DISPATCH_TOKEN"
    );
  });

  it("does not require the catalog to be a mirror", () => {
    // Build-time and CLI-only keys are catalog members with no container
    // presence. Asserting equality here would force them into the task
    // definition, which is the opposite of correct.
    const containerNames = new Set(collectNames(container().Secrets));
    for (const key of [
      "SUPPORT_EMAIL",
      "SALES_EMAIL",
      "ADMIN_EMAIL",
      "SECURITY_EMAIL",
      "AUTH0_CLI_CLIENT_ID",
    ]) {
      expect(cataloged.has(key)).toBe(true);
      expect(containerNames.has(key)).toBe(false);
    }
  });
});

describe("every required SecretArn parameter is passed by each backend deploy (#382)", () => {
  const tpl = loadTemplate();
  const required = Object.entries(tpl.Parameters)
    .filter(
      ([name, def]) => name.startsWith("SecretArn") && def.Default === undefined
    )
    .map(([name]) => name);

  it("declares at least one required secret parameter", () => {
    expect(required.length).toBeGreaterThan(0);
  });

  it.each(backendDeployWorkflows())("%s passes them all", (_file, body) => {
    const unpassed = required.filter((p) => !body.includes(`${p}=`));
    expect(unpassed).toEqual([]);
  });
});

// #873: the reverse direction. `aws cloudformation deploy` silently drops an
// override the template doesn't declare, so a workflow still passing a
// retired secret's ARN deploys cleanly and keeps a repo secret alive that
// nothing reads (AUTH0_WEBHOOK_SECRET outlived its route by a release).
describe("every SecretArn a backend deploy passes is declared (#873)", () => {
  const declared = new Set(Object.keys(loadTemplate().Parameters));

  it.each(backendDeployWorkflows())(
    "%s passes no undeclared one",
    (_file, body) => {
      const passed = [...body.matchAll(/\b(SecretArn\w+)=/g)].map((m) => m[1]!);
      expect(passed.length).toBeGreaterThan(0);
      expect(passed.filter((p) => !declared.has(p))).toEqual([]);
    }
  );
});

// #383: the ALB listener's certificate moved from an Fn::ImportValue to a
// required, defaultless parameter, so frontend.yml, site.yml and backend.yml
// all take it the same way. Defaultless is deliberate — a default would let a
// genuinely missing value deploy the WRONG certificate silently — which makes
// this assertion load-bearing: a workflow that never passes it cannot CREATE
// that environment's backend stack.
//
// Scoped to the invocation, not the file: deploy-dev.yml passes CertificateArn
// to the frontend and site stacks too, so a whole-file grep passes without
// guarding anything.
describe("every backend deploy passes the ALB certificate (#383)", () => {
  it("declares CertificateArn as a required parameter", () => {
    const tpl = loadTemplate();
    expect(tpl.Parameters.CertificateArn).toBeDefined();
    expect(tpl.Parameters.CertificateArn.Default).toBeUndefined();
  });

  it.each(backendDeployWorkflows())(
    "%s supplies it where the backend stack is created",
    (_file, body) => {
      // `aws cloudformation deploy` reuses a stack's existing values for
      // parameters it does not override, so only the CREATE invocation must
      // carry it — hence "at least one", not "every".
      const backendDeploys = body
        .split("aws cloudformation deploy")
        .slice(1)
        .filter((chunk) => chunk.includes("infra/cloudformation/backend.yml"));

      expect(backendDeploys.length).toBeGreaterThan(0);
      expect(backendDeploys.some((c) => c.includes("CertificateArn="))).toBe(
        true
      );
    }
  );
});

// #383: the production pipeline's invariants.
//
// CloudFormation has no unit-test surface, so the testable contract is the
// workflow — and specifically the three dev-only steps prod must NOT copy.
// Absence is invisible in review: a future contributor "restoring parity"
// between the two files is the predictable failure, and a comment does not
// stop them. These do.
describe("deploy-prod.yml invariants (#383)", () => {
  const PROD_WORKFLOW = path.join(ROOT, ".github/workflows/deploy-prod.yml");
  const body = (): string => {
    expect(fs.existsSync(PROD_WORKFLOW)).toBe(true);
    return fs.readFileSync(PROD_WORKFLOW, "utf8");
  };

  /** The workflow with full-line comments stripped.
   *
   *  Absence assertions MUST run against this, not the raw text: the file
   *  documents each deliberate omission by name, so `not.toContain(...)`
   *  against the raw body fails on the very comment that explains why the
   *  thing is absent. */
  const code = (): string =>
    body()
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

  /** The text of each `aws cloudformation deploy` that targets a template. */
  const deploysOf = (template: string): string[] =>
    body()
      .split("aws cloudformation deploy")
      .slice(1)
      .filter((chunk) => chunk.includes(`infra/cloudformation/${template}`));

  it("targets prod on every stack deploy, and dev on none", () => {
    const chunks = body().split("aws cloudformation deploy").slice(1);
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      const head = chunk.slice(
        0,
        chunk.indexOf("--no-fail-on-empty-changeset")
      );
      expect(head).toContain("Environment=prod");
      expect(head).not.toContain("Environment=dev");
    }
    // It may READ a dev-named stack — the wildcard certificate lives in one
    // by design — but it must never DEPLOY one.
    expect(code()).not.toMatch(/--stack-name\s+portalai-dev-/);
  });

  it("passes the subdomains explicitly — dev rides the defaults", () => {
    // frontend.yml defaults to app-dev and backend.yml to api-dev, so an
    // omission here silently deploys production onto the dev hostnames.
    expect(deploysOf("frontend.yml").join()).toContain("Subdomain=app");
    expect(deploysOf("backend.yml").join()).toContain("Subdomain=api");
  });

  it("hardens the database: retention >= 14, deletion protection", () => {
    const db = deploysOf("database.yml").join();
    expect(db).toContain("DeletionProtection=true");
    const retention = /BackupRetentionPeriod=(\d+)/.exec(db);
    expect(retention).not.toBeNull();
    expect(Number(retention![1])).toBeGreaterThanOrEqual(14);
  });

  it("sets MultiAZ explicitly rather than inheriting the template default", () => {
    // Deliberately not pinned to `true`. #383's spec specified Multi-AZ; the
    // launch deploy runs single-AZ as a recorded cost deviation, and it is
    // expected to flip back before real traffic. What must NOT happen is the
    // parameter being dropped — `database.yml` defaults MultiAZ to "false",
    // so an omission silently reads as a deliberate choice. Forcing it to be
    // stated keeps the decision visible in the diff either way.
    expect(deploysOf("database.yml").join()).toMatch(/MultiAZ=(true|false)/);
  });

  it("gives prod a replicated Redis, not a single node", () => {
    expect(deploysOf("cache.yml").join()).toContain("ReplicationEnabled=true");
  });

  it("does NOT deploy the domain-wide mail DNS stack", () => {
    // portalai-dns-email carries one zone's MX/SPF/DMARC records and is
    // owned by the dev pipeline. A prod copy would fight it over the same
    // records.
    expect(deploysOf("dns-email.yml")).toHaveLength(0);
    expect(code()).not.toContain("portalai-dns-email");
  });

  it("does NOT seed placeholder contact addresses", () => {
    // #319 leaves prod fail-closed on purpose. Seeding would publish a
    // qa@ placeholder on the public marketing site.
    expect(code()).not.toMatch(/ssm put-parameter[\s\S]{0,200}-email/);
    expect(code()).not.toContain("qa@portalsai.io");
  });

  it("has no tag-deploy job — the release tag is already the marker", () => {
    expect(code()).not.toContain("tag-deploy");
  });

  it("serializes deploys without aborting a running migration", () => {
    expect(body()).toMatch(/group:\s*deploy-prod/);
    expect(body()).toMatch(/cancel-in-progress:\s*false/);
  });

  it("bootstraps the first deploy with a zero desired count", () => {
    // The deadlock this avoids: backend.yml creates the ECR repository AND
    // the ECS service, so on a fresh environment the service starts against
    // an empty registry, the circuit breaker rolls the stack back, and the
    // job that would have pushed the image never runs.
    //
    // The signal is whether the STACK exists. It used to probe ECR for any
    // image, which is a different question: the service starts the tag the
    // task definition names, and deploy-infra never sets ImageTag.
    expect(code()).toContain("DesiredCount=0");
    expect(code()).toMatch(/describe-stacks[\s\S]{0,120}portalai-prod-backend/);
  });
});

// #383: every CloudFormation export a workflow reads must actually be
// exported by a template.
//
// Written because it caught a real one: deploy-prod.yml asked for
// `prod-FrontendBucket` when the export is `prod-FrontendBucketName`. The
// failure mode is quiet and late — `describe-stacks` returns an empty string
// rather than erroring, so the deploy proceeds and `s3 sync` runs against
// `s3://`, mid-release, in production.
describe("workflows only read exports that templates declare (#383)", () => {
  const templateExports = (): Set<string> => {
    const dir = path.join(ROOT, "infra/cloudformation");
    const suffixes = new Set<string>();
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".yml"))) {
      const body = fs.readFileSync(path.join(dir, file), "utf8");
      for (const m of body.matchAll(
        /Name:\s*!Sub\s*"\$\{Environment\}-([A-Za-z0-9]+)"/g
      )) {
        suffixes.add(m[1]);
      }
    }
    return suffixes;
  };

  const workflows = (): Array<[string, string]> => {
    const dir = path.join(ROOT, ".github/workflows");
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".yml"))
      .map(
        (f) =>
          [f, fs.readFileSync(path.join(dir, f), "utf8")] as [string, string]
      );
  };

  it("finds the export suffixes the templates declare", () => {
    expect(templateExports().size).toBeGreaterThan(5);
  });

  it.each(workflows())("%s reads only real exports", (_file, body) => {
    const declared = templateExports();
    const referenced = [
      ...body.matchAll(/ExportName=='(?:dev|prod)-([A-Za-z0-9]+)'/g),
    ].map((m) => m[1]);

    const unknown = referenced.filter((s) => !declared.has(s));
    expect(unknown).toEqual([]);
  });
});

// #384: prod coverage.
//
// The two suites above are environment-independent — they compare the catalog
// against the template, and re-running them per environment would assert
// nothing new. The risk prod actually introduces is different, and silent: an
// environment's AWS paths come from `aws.envName`, so a registry entry with
// the wrong envName would have prod reads and writes land on ANOTHER
// environment's secrets, with no error at any layer. That is what this pins.
describe("each environment's config paths are isolated (#384)", () => {
  const awsEnvs = Object.values(BUILTIN_ENVIRONMENTS).filter((e) => e.aws);

  it("includes prod among the environments under guard", () => {
    expect(awsEnvs.map((e) => e.name)).toContain("prod");
  });

  it("resolves every catalog key for every environment", () => {
    for (const env of awsEnvs) {
      for (const entry of CATALOG) {
        const resolved = pathFor(env, entry);
        expect(resolved).toContain(`/${env.aws!.envName}/`);
        expect(resolved.endsWith(entry.name)).toBe(true);
      }
    }
  });

  it("never resolves two environments to the same path", () => {
    const seen = new Map<string, string>();
    for (const env of awsEnvs) {
      for (const entry of CATALOG) {
        const resolved = pathFor(env, entry);
        const owner = seen.get(resolved);
        // A duplicate here means one env would read or WRITE another's
        // secrets — the failure mode a typo'd envName produces.
        expect(owner ?? env.name).toBe(env.name);
        seen.set(resolved, env.name);
      }
    }
    expect(seen.size).toBe(awsEnvs.length * CATALOG.length);
  });
});

// #386: prod owns no ACM certificate stack.
//
// #383 decided this: the apex and the wildcard share one DNS validation
// CNAME, so a second stack requesting the same names in the same hosted zone
// collides in Route 53 — dns-certs.yml's own comment records that collision
// biting one level down, at DomainValidationOptions. Prod therefore threads
// the EXISTING wildcard ARN into every stack that needs it.
//
// This is pinned rather than merely decided because deploy-static-site.yml
// carried a prod-only step creating exactly that second stack. It predated
// the decision and was justified by "prod has no stacks of its own yet",
// which #383 made false. Nothing but this test stops it coming back.
describe("prod has no certificate stack of its own (#386)", () => {
  const allWorkflows = (): Array<[string, string]> => {
    const dir = path.join(ROOT, ".github/workflows");
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
      .map(
        (f) =>
          [f, fs.readFileSync(path.join(dir, f), "utf8")] as [string, string]
      );
  };

  /** Comments name the omission to explain it; only executable text counts. */
  const code = (body: string): string =>
    body
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

  it.each(allWorkflows())("%s never deploys a prod cert stack", (_f, body) => {
    expect(code(body)).not.toMatch(/--stack-name\s+portalai-prod-dns-certs/);
  });

  it("the prod site caller points at the stack that owns the certificate", () => {
    const caller = fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy-site-prod.yml"),
      "utf8"
    );
    expect(code(caller)).toMatch(/cert-stack:\s*portalai-dev-dns-certs/);
  });
});

// #387: prod is no longer "pending a ticket" in the reference docs.
//
// The exclusions ARE the decision, not a convenience. `pending #83` also
// appears in smoke docs — one signed off by name and date — and in the
// discovery/spec/plan set. Those are not stale: they record what was walked,
// or what was known, at a point in time. Rewriting them would falsify a
// signed artifact and destroy the only evidence of what was actually
// verified. Encoding that here means the next person to run the same grep
// finds the distinction already made for them.
describe("reference docs describe prod as real (#387)", () => {
  /** Records of a past walkthrough or a past decision: the six phase-doc
   *  suffixes (#419), condensed tickets included since they carry
   *  `.condensed.md`. Never rewritten. */
  const isHistorical = (name: string): boolean =>
    /\.(smoke|discovery|spec|plan|adversarial|condensed)\.md$/.test(name);

  const referenceDocs = (): Array<[string, string]> => {
    const dir = path.join(ROOT, "docs");
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .filter((f) => !isHistorical(f))
      .map(
        (f) =>
          [f, fs.readFileSync(path.join(dir, f), "utf8")] as [string, string]
      );
  };

  it("finds a plausible number of reference docs", () => {
    expect(referenceDocs().length).toBeGreaterThan(3);
  });

  it.each(referenceDocs())("%s does not defer prod to a ticket", (_f, body) => {
    expect(body).not.toContain("pending #83");
    expect(body).not.toMatch(/[Uu]nexercised until #83/);
  });

  it("CLAUDE.md does not describe prod as future", () => {
    const claude = fs.readFileSync(path.join(ROOT, "CLAUDE.md"), "utf8");
    expect(claude).not.toMatch(/future\s+`?prod`?/);
  });
});

// #386: the static-site sync's two cache-control passes must stay symmetric.
//
// `aws s3 sync` skips objects whose size and mtime already match the local
// file. So if an extension is short-cached in the second pass but NOT excluded
// from the first, the first pass uploads it with `immutable` and the second
// pass silently declines to re-upload it — the `--include` is a no-op and the
// file is cached for a year. That is not a hypothetical: it is how
// /.well-known/microsoft-identity-association.json would have shipped.
describe("static-site sync passes are symmetric (#386)", () => {
  const body = (): string =>
    fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy-static-site.yml"),
      "utf8"
    );

  /** Extensions named by `--include "*.ext"` / `--exclude "*.ext"`.
   *  Scanned as plain strings — a constructed RegExp here needs three layers
   *  of escaping and gets it wrong silently. */
  const globbed = (flag: "include" | "exclude", text: string): string[] => {
    const needle = `--${flag} "*`;
    const found = new Set<string>();
    for (
      let i = text.indexOf(needle);
      i !== -1;
      i = text.indexOf(needle, i + 1)
    ) {
      const start = i + needle.length;
      const end = text.indexOf('"', start);
      if (end !== -1) found.add(text.slice(start, end));
    }
    return [...found];
  };

  const passes = (): { immutable: string; revalidate: string } => {
    const chunks = body().split("aws s3 sync");
    // Matched on the cache-control VALUE, not the words "immutable" /
    // "must-revalidate": those appear in the surrounding comments too, and
    // matching prose made this select the file preamble instead of a command.
    const immutable = chunks.find((c) => c.includes("max-age=31536000"));
    const revalidate = chunks.find((c) => c.includes("max-age=0"));
    expect(immutable).toBeDefined();
    expect(revalidate).toBeDefined();
    return { immutable: immutable!, revalidate: revalidate! };
  };

  it("finds both passes", () => {
    const { immutable, revalidate } = passes();
    expect(globbed("exclude", immutable).length).toBeGreaterThan(0);
    expect(globbed("include", revalidate).length).toBeGreaterThan(0);
  });

  it("every short-cached extension is excluded from the immutable pass", () => {
    const { immutable, revalidate } = passes();
    const shortCached = globbed("include", revalidate);
    const excludedFromImmutable = globbed("exclude", immutable);

    const wouldBeStuckImmutable = shortCached.filter(
      (ext) => !excludedFromImmutable.includes(ext)
    );
    expect(wouldBeStuckImmutable).toEqual([]);
  });

  it("short-caches .json — the identity-association file lives there", () => {
    expect(globbed("include", passes().revalidate)).toContain(".json");
  });
});

// #613: security.txt is published, not just built. Three deploy-side
// invariants the build itself can't hold.
describe("static-site deploy publishes a valid security.txt (#613)", () => {
  const read = (file: string): string =>
    fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8");

  it("re-uploads security.txt with the RFC 9116 charset", () => {
    // Astro's static build keeps only the body, and `s3 sync` guesses a bare
    // `text/plain`. RFC 9116 §3 requires `charset=utf-8`.
    const body = read("deploy-static-site.yml");
    const cp = body.indexOf(
      "aws s3 cp apps/site/dist/.well-known/security.txt"
    );
    expect(cp).toBeGreaterThan(-1);
    const command = body.slice(cp, body.indexOf("\n\n", cp));
    expect(command).toContain('--content-type "text/plain; charset=utf-8"');
    expect(command).toContain("max-age=0");
    // After the revalidate pass, whose --delete would otherwise race it.
    expect(cp).toBeGreaterThan(body.lastIndexOf("aws s3 sync"));
  });

  it("strips line breaks from every SSM contact value before $GITHUB_OUTPUT", () => {
    // Adversarial §2.3: a newline inside a value would add, or override, an
    // output line. Flattened, it can only make the address invalid, which
    // the build's security.txt check then fails.
    const body = read("deploy-static-site.yml");
    const step = body.slice(
      body.indexOf("name: Resolve contact addresses"),
      body.indexOf("name: Build site")
    );
    expect(step).toMatch(/get\(\) \{[^}]*\|\| true; \} \| tr -d '\\r\\n'/);
    for (const role of ["support", "sales", "admin", "security"]) {
      expect(step).toContain(`echo "${role}=$(get "$prefix/${role}-email")"`);
    }
  });

  it("refuses to publish the QA fallback as prod's security contact", () => {
    // Prod is never seeded: an unset SECURITY_EMAIL falls back to qa@ and
    // still builds a valid file, so only the deploy can tell it's wrong.
    const body = read("deploy-static-site.yml");
    const step = body.slice(
      body.indexOf("Refuse to publish a QA security contact")
    );
    expect(step).toContain("inputs.environment == 'prod'");
    expect(step).toContain("qa@portalsai.io");
    expect(step).toContain(".well-known/security.txt");
    expect(step).toContain("exit 1");
  });

  it("rebuilds prod on a schedule well inside security.txt's 180-day expiry", () => {
    // Dev rebuilds daily; prod otherwise only on a release or a config write,
    // and a quiet half-year would publish an expired security.txt.
    const body = read("deploy-site-prod.yml");
    expect(body).toMatch(/schedule:\s*\n\s*#[^\n]*\n\s*- cron: "0 9 1 \* \*"/);
  });
});

// #83: two invariants the first production deploy taught us.
describe("prod deploy: release-only, and one-off tasks run the new image (#83)", () => {
  const prod = (): string =>
    fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy-prod.yml"),
      "utf8"
    );
  const code = (): string =>
    prod()
      .split("\n")
      .filter((l) => !/^\s*#/.test(l))
      .join("\n");

  it("triggers on published releases only", () => {
    // A workflow_dispatch runs against a branch ref, so "what is in
    // production" degrades to "whatever main was at that moment" — which is
    // exactly what the release tag exists to pin down. Rollback re-runs a
    // previous release's run and does not need dispatch either.
    expect(code()).toMatch(/release:\s*\n\s*types:\s*\[published\]/);
    expect(code()).not.toMatch(/^\s*workflow_dispatch:/m);
  });

  it("registers a task definition carrying the freshly-built image", () => {
    const step = code().slice(code().indexOf("Register a migration task"));
    const body = step.slice(0, step.indexOf("- name: Snapshot"));
    expect(body).toContain("register-task-definition");
    // The image it registers must be the tag this run just pushed.
    expect(body).toContain('["image"]');
    expect(body).toContain(":prod-${{ github.sha }}");
  });

  it("runs every one-off task on that revision, never the service's", () => {
    // The bug this pins: migrate/seed used steps.ecs.outputs.task_def — the
    // SERVICE's current definition. On a first deploy that is a tag with no
    // image; on later deploys it is the PREVIOUS image, which carries the
    // previous release's migration files. Both fail quietly.
    const runTasks = code()
      .split("aws ecs run-task")
      .slice(1)
      .map((c) => c.slice(0, c.indexOf("--query")));
    expect(runTasks.length).toBeGreaterThanOrEqual(2);
    for (const t of runTasks) {
      expect(t).toContain("steps.migtd.outputs.arn");
      expect(t).not.toContain("steps.ecs.outputs.task_def");
    }
  });

  it("never scales the service from deploy-infra", () => {
    // deploy-infra does not set ImageTag, so the task definition keeps
    // whatever tag it had — `latest` on a fresh stack, which prod never
    // publishes. Scaling up from here means starting tasks against a tag that
    // may not exist: one run spent an hour failing to pull before rolling back.
    // Only deploy-backend, which has just pushed an image and sets ImageTag,
    // may set DesiredCount.
    const infra = code().slice(
      code().indexOf("deploy-infra:"),
      code().indexOf("deploy-frontend:")
    );
    expect(infra).not.toMatch(/DesiredCount=[1-9]/);
    // And it must not use "is there any image in ECR" as the signal — the
    // question is whether the stack exists, not whether a tag happens to be
    // present under some other name.
    expect(infra).not.toMatch(/ecr describe-images/);
  });

  it("sets image tag and scale together, after the seed", () => {
    const backend = code().slice(code().indexOf("deploy-backend:"));
    const finalDeploy = backend.slice(
      backend.lastIndexOf("aws cloudformation deploy")
    );
    expect(finalDeploy).toContain("ImageTag=prod-${{ github.sha }}");
    expect(finalDeploy).toContain("DesiredCount=2");
    // The seed must precede it: code never rolls onto an un-migrated schema.
    expect(backend.indexOf("db:seed:ci")).toBeLessThan(
      backend.lastIndexOf("aws cloudformation deploy")
    );
  });

  it("prints stoppedReason when a one-off task fails", () => {
    // "Migration failed with exit code None" said nothing, and the task record
    // ages out within the hour — so the reason must be captured in the log at
    // failure time or it is lost.
    expect(code()).toContain("stoppedReason");
  });
});

// #403: §2 of the provisioning runbook creates the Auth0 SPA and the API as two
// independent checklist items and — until this ticket — never linked them, nor
// said that a social connection must carry its own OAuth credentials. Both gaps
// are invisible until a real user tries to log in, and both cost a production
// incident during #83's walk. Prose is the deliverable here, so prose is what
// gets pinned: an operator following the file must be told to authorize the
// pair, and told not to ship on Auth0's shared developer keys.
describe("provisioning runbook covers the Auth0 wiring (#403)", () => {
  const auth0Section = (): string => {
    const body = fs.readFileSync(
      path.join(ROOT, "docs/PROD_PROVISIONING.runbook.md"),
      "utf8"
    );
    const start = body.indexOf("## 2 — Auth0 tenant");
    expect(start).toBeGreaterThan(-1);
    const end = body.indexOf("\n## ", start + 1);
    return body.slice(start, end === -1 ? undefined : end);
  };

  it("tells the operator to authorize the SPA against the API", () => {
    // Creating both halves is not enough; the grant is a separate act.
    expect(auth0Section()).toMatch(/Authorize the SPA against the API/i);
  });

  it("names the error that a missing grant produces", () => {
    // The symptom is a dead Sign-in button, which points at the frontend. The
    // runbook has to connect that symptom to this cause or the next operator
    // debugs the wrong layer.
    const s = auth0Section();
    expect(s).toContain("not authorized to access resource server");
    expect(s).toMatch(/does nothing|address bar/i);
  });

  it("tells the operator to create no post-login Action that calls the API (#873)", () => {
    // #577 removed the sync webhook; an Action still calling it fails every
    // login back to the sign-in page, which is how v1.1.0 broke prod login.
    const s = auth0Section();
    expect(s).toMatch(/no post-login Action/i);
    expect(s).not.toContain("onExecutePostLogin");
    expect(s).not.toMatch(/AUTH0_WEBHOOK_SECRET/);
  });

  it("warns against Auth0's shared developer keys", () => {
    expect(auth0Section()).toMatch(/developer keys/i);
  });

  it("gives the redirect-host tell for developer keys", () => {
    // The client id looks equally plausible either way; the callback host is
    // the only reliable discriminator, so it must be spelled out.
    expect(auth0Section()).toContain("login.us.auth0.com/login/callback");
  });

  it("ships a terminal probe that runs before any deploy", () => {
    const body = fs.readFileSync(
      path.join(ROOT, "docs/PROD_PROVISIONING.runbook.md"),
      "utf8"
    );
    expect(body).toMatch(/Verify §2 from a terminal/i);
    // The probe's value is that each fault has a DISTINCT signature; a probe
    // that cannot separate them is the mistake this replaces.
    expect(body).toContain("Service not found");
    expect(body).toContain("code_challenge_method=S256");
  });
});

// #404: the apex (`portalsai.io`) is a PROD-ONLY concept, gated by a condition.
//
// Two failure modes are pinned here, and neither announces itself at deploy
// time. First, an unconditional apex alias would make the DEV distribution
// claim `portalsai.io` — CloudFront allows one distribution per alias, so dev
// would hold the production apex hostage and prod's deploy would be the thing
// that fails. Second, the apex redirect lives inside the SAME viewer-request
// function as the index rewrite (CloudFront permits one function per event
// type per behavior), so the two responsibilities are one edit away from
// being ordered wrongly — and a URI rewritten before the redirect puts
// `/index.html` in the Location header.
describe("the apex serves prod only, behind a condition (#404)", () => {
  const SITE_YML = path.join(ROOT, "infra/cloudformation/site.yml");

  const siteTemplate = (): {
    Parameters: Record<string, { Default?: string }>;
    Conditions?: Record<string, unknown>;
    // `Record<string, never>` made every nested read `never`, so any access
    // past a resource's first level was a type error waiting to be noticed —
    // which nothing did, because no CI job ran type-check until #427.
    Resources: Record<
      string,
      { Condition?: string; Properties?: Record<string, unknown> }
    >;
  } => {
    const doc = parseDocument(fs.readFileSync(SITE_YML, "utf8"), {
      logLevel: "silent",
    });
    expect(doc.errors).toHaveLength(0);
    return doc.toJS({ maxAliasCount: -1 });
  };

  const workflow = (f: string): string =>
    fs.readFileSync(path.join(ROOT, ".github/workflows", f), "utf8");

  /** Comments name the omission to explain it; only executable text counts. */
  const code = (body: string): string =>
    body
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");

  it("the prod caller claims the apex", () => {
    expect(code(workflow("deploy-site-prod.yml"))).toMatch(
      /apex-domain:\s*portalsai\.io/
    );
  });

  it("the dev caller does not — dev has no apex", () => {
    expect(code(workflow("deploy-site-dev.yml"))).not.toMatch(/apex-domain:/);
  });

  it("ApexDomain defaults to empty, so a caller that says nothing gets none", () => {
    // The dev caller passes no apex-domain at all (asserted above), so the
    // default IS the dev behavior. A non-empty default would silently give
    // dev an apex.
    const param = siteTemplate().Parameters.ApexDomain;
    expect(param).toBeDefined();
    expect(param.Default).toBe("");
  });

  it("the apex record set exists only under the condition", () => {
    const tpl = siteTemplate();
    expect(tpl.Conditions?.HasApex).toBeDefined();
    const record = tpl.Resources.ApexDnsRecord;
    expect(record).toBeDefined();
    expect(record.Condition).toBe("HasApex");
  });

  it("the apex alias is conditional, never a second unconditional entry", () => {
    const { DistributionConfig } = siteTemplate().Resources.SiteDistribution
      .Properties as { DistributionConfig: { Aliases: unknown } };
    const aliases = DistributionConfig.Aliases;
    // `!If [HasApex, …]` parses to an array carrying the condition name.
    expect(JSON.stringify(aliases)).toContain("HasApex");
  });

  // The function BEHAVIOR — the redirect target, the query string, the
  // ordering against the index rewrite — is covered by executing the real
  // extracted code in apps/site/scripts/__tests__/cloudfront-rewrite.test.ts,
  // which is that function's test home. What belongs HERE is the deploy
  // wiring above: which environment gets an apex at all.
});

// #424: the deployed task sizing must be STATED, and the V8 heap must be
// derived from it.
//
// app-dev ran at Cpu=256/Memory=512 for four months while backend.yml said
// 1024/8192. Neither backend deploy passed either parameter, and
// `aws cloudformation deploy` reuses whatever the stack was created with, so
// both template bumps were no-ops for that environment. Prod escaped only by
// timing — its stack was created after the defaults rose — which means prod
// carries the same latent bug, not an immunity.
//
// The compounding half is that `--max-old-space-size` was a LITERAL in the
// template body, so it deployed immediately and could not adapt: V8 was
// authorised to grow ~14x past a 512 MB cgroup, which turns a catchable heap
// error into a SIGKILL (exit 137, a bare 502 with no stack trace).
//
// Scoped deliberately to Cpu/Memory rather than "every parameter": omitting
// DesiredCount is INTENTIONAL on the prod create path (deploy-prod.yml's
// `scale` step, so a redeploy cannot scale the service down mid-flight).
describe("task sizing is stated, and the heap follows it (#424)", () => {
  const BACKEND_TEMPLATE = "infra/cloudformation/backend.yml";

  /** Each `aws cloudformation deploy` chunk that targets backend.yml. */
  const backendDeploys = (body: string): string[] =>
    body
      .split("aws cloudformation deploy")
      .slice(1)
      .filter((chunk) => chunk.includes(BACKEND_TEMPLATE));

  const template = (): {
    Parameters: Record<string, { Default?: unknown; AllowedValues?: number[] }>;
    Mappings?: Record<string, Record<string, { HeapMb?: number }>>;
    Resources: Record<string, never>;
  } => {
    const doc = parseDocument(fs.readFileSync(BACKEND_YML, "utf8"), {
      logLevel: "silent",
    });
    expect(doc.errors).toHaveLength(0);
    return doc.toJS({ maxAliasCount: -1 });
  };

  it.each(backendDeployWorkflows())(
    "%s states Cpu and Memory where the service is created",
    (_file, body) => {
      // "at least one", not "every" — `deploy` reuses recorded values, so only
      // the CREATE invocation must carry them. Same rule as CertificateArn.
      const chunks = backendDeploys(body);
      expect(chunks.length).toBeGreaterThan(0);
      expect(chunks.some((c) => /\bCpu=/.test(c))).toBe(true);
      expect(chunks.some((c) => /\bMemory=/.test(c))).toBe(true);
    }
  );

  it("guards more than one environment", () => {
    // The precedent this extends (MultiAZ, above) is prod-only, which is how
    // app-dev drifted unnoticed. If this ever sees one workflow, the guard has
    // silently narrowed back to where it started.
    expect(backendDeployWorkflows().length).toBeGreaterThanOrEqual(2);
  });

  it("derives the heap ceiling from Memory instead of hardcoding it", () => {
    // A literal cannot be wrong at deploy time the way a parameter can drift,
    // which is exactly how the two silently disagreed for four months.
    // Comment-stripped, per this file's convention: the Mappings comment
    // NAMES the old `7000` to explain what went wrong, and that history is
    // worth keeping. Only executable text counts.
    const yaml = fs
      .readFileSync(BACKEND_YML, "utf8")
      .split("\n")
      .filter((line) => !/^\s*#/.test(line))
      .join("\n");
    expect(yaml).not.toMatch(/--max-old-space-size=\d+/);
    expect(yaml).toMatch(/max-old-space-size=\$\{[A-Za-z]/);
  });

  it("maps every allowed Memory value to a heap", () => {
    // CloudFormation has no arithmetic intrinsic, so the relationship is a
    // Mapping. !FindInMap FAILS the deploy on an unmapped size, so a sizing
    // whose heap nobody considered cannot ship — but only if AllowedValues
    // and the Mapping agree, which is what this asserts.
    const tpl = template();
    const allowed = tpl.Parameters.Memory.AllowedValues;
    expect(allowed).toBeDefined();
    expect(allowed!.length).toBeGreaterThan(0);

    const map = tpl.Mappings?.NodeHeapByMemory;
    expect(map).toBeDefined();
    for (const value of allowed!) {
      expect(map![String(value)]).toBeDefined();
      expect(typeof map![String(value)].HeapMb).toBe("number");
    }
  });

  it("keeps every mapped heap below its container", () => {
    // The invariant the bug violated: 7000 MB of heap inside 512 MB of
    // container. A heap at or above the ceiling is a SIGKILL waiting to
    // happen, so this is the assertion that must never go green while wrong.
    const map = template().Mappings!.NodeHeapByMemory;
    for (const [memory, entry] of Object.entries(map)) {
      expect(entry.HeapMb!).toBeLessThan(Number(memory));
    }
  });
});

/**
 * Skip-propagation guard (regression from #427).
 *
 * #427 made deploy-dev's test jobs conditional (a push to main was already
 * gated by the PR's checks against an identical tree) and gave `deploy-infra`
 * an `always()` so it could run past them. That worked. What it did not
 * anticipate: GitHub propagates the skip state *past* an `always()` job to
 * everything downstream, even though that job succeeds. `deploy-frontend`,
 * `deploy-backend` and `tag-deploy` were all skipped on the first real merge —
 * and the run still reported **success**. app-dev simply stopped receiving
 * code, with nothing red anywhere to say so.
 *
 * That is the worst shape a CI bug can take, so it gets a test rather than a
 * comment: in any workflow where some job is conditional, every job downstream
 * of it must state its own `if`. Inheriting the default is the bug.
 */
describe("conditional jobs do not silently skip their dependents (regression from #427)", () => {
  const DEPLOY_WORKFLOWS = ["deploy-dev.yml", "deploy-prod.yml"] as const;

  interface JobShape {
    needs?: string | string[];
    if?: unknown;
  }

  const jobsOf = (file: string): Record<string, JobShape> => {
    const doc = parseDocument(
      fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8"),
      { logLevel: "silent" }
    );
    expect(doc.errors).toHaveLength(0);
    const parsed = doc.toJS({ maxAliasCount: -1 }) as {
      jobs: Record<string, JobShape>;
    };
    return parsed.jobs;
  };

  const needsOf = (job: JobShape): string[] =>
    job.needs === undefined
      ? []
      : Array.isArray(job.needs)
        ? job.needs
        : [job.needs];

  it.each(DEPLOY_WORKFLOWS)(
    "%s — every job downstream of a conditional job states its own `if`",
    (file) => {
      const jobs = jobsOf(file);
      const conditional = new Set(
        Object.entries(jobs)
          .filter(([, j]) => j.if !== undefined)
          .map(([name]) => name)
      );
      if (conditional.size === 0) return; // nothing conditional, nothing to leak

      // Walk the graph to a fixed point: a job is "tainted" when any job in its
      // transitive `needs` closure is conditional.
      const tainted = new Set<string>(conditional);
      for (let pass = 0; pass < Object.keys(jobs).length; pass++) {
        for (const [name, job] of Object.entries(jobs)) {
          if (needsOf(job).some((n) => tainted.has(n))) tainted.add(name);
        }
      }

      const unguarded = [...tainted].filter((n) => jobs[n]?.if === undefined);
      expect(unguarded).toEqual([]);
    }
  );

  it("deploy-dev's deploy jobs require deploy-infra to have SUCCEEDED", () => {
    const jobs = jobsOf("deploy-dev.yml");
    for (const name of ["deploy-frontend", "deploy-backend"]) {
      const cond = String(jobs[name]?.if ?? "");
      // The permissive `!contains(needs.*.result, 'failure')` form is wrong
      // here: on a dispatch with a failing suite, deploy-infra is *skipped*
      // rather than failed, and that form would deploy anyway.
      expect(cond).toContain("needs.deploy-infra.result == 'success'");
      expect(cond).not.toContain("contains(needs.*.result");
    }
  });
});

/**
 * Concurrency-group collision guard (regression from #427).
 *
 * The three test workflows are reachable two ways: directly on a branch push,
 * and by `workflow_call` from deploy-dev / deploy-prod. Inside a reusable
 * workflow every `github.*` context resolves to the CALLER — so a group built
 * from `github.workflow` + `github.run_id` is *identical* for all three suites
 * invoked by one deploy run. With `cancel-in-progress: true` they cancel each
 * other: the first manual dispatch cancelled Integration Tests and Static
 * Checks and left only Unit Tests standing.
 *
 * The fix is to lead the group with a per-workflow literal. These assertions
 * pin both halves of it, because the failure is invisible on the path people
 * actually exercise (branch pushes work fine either way) and only shows up on
 * a manual deploy or a prod release.
 */
describe("test workflows cannot cancel each other (regression from #427)", () => {
  const SUITES = ["unit-test", "integration-test", "static-checks"] as const;

  const concurrencyOf = (file: string): { group: string; cancel: unknown } => {
    const doc = parseDocument(
      fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8"),
      { logLevel: "silent" }
    );
    expect(doc.errors).toHaveLength(0);
    const parsed = doc.toJS({ maxAliasCount: -1 }) as {
      concurrency: { group: string; "cancel-in-progress": unknown };
    };
    return {
      group: parsed.concurrency.group,
      cancel: parsed.concurrency["cancel-in-progress"],
    };
  };

  it.each(SUITES)(
    "%s.yml leads its group with its own literal name",
    (name) => {
      const { group, cancel } = concurrencyOf(`${name}.yml`);
      expect(cancel).toBe(true);
      expect(group.startsWith(`${name}-`)).toBe(true);
      // `github.workflow` is the caller's name in a reusable workflow, so it
      // cannot distinguish siblings — that is the bug this guards.
      expect(group).not.toContain("github.workflow");
    }
  );

  it("the three groups are pairwise distinct for a single caller run", () => {
    // Resolve the expression the way a `workflow_call` from one deploy run
    // would: same ref, same run_id, non-push event.
    const resolved = SUITES.map((name) =>
      concurrencyOf(`${name}.yml`)
        .group.replace(
          /\$\{\{ \(github\.event_name == 'push'.*?\}\}/,
          "RUN_ID_7"
        )
        .replace(/\$\{\{ github\.ref \}\}/, "refs/heads/main")
    );
    expect(new Set(resolved).size).toBe(SUITES.length);
  });

  it("still shares a group across runs of the same workflow on a branch", () => {
    // The cancellation this exists to deliver: same workflow, same ref, two
    // pushes. Nothing run-scoped may appear in that branch of the expression.
    const { group } = concurrencyOf("unit-test.yml");
    const branchArm = group.split("-${{ github.ref }}-")[1] ?? "";
    expect(branchArm).toContain("'branch'");
    expect(branchArm).toContain("github.run_id");
  });
});

/**
 * Shell line-continuation guard (#424 fallout).
 *
 * #429 documented the Cpu/Memory choice by putting a `#` comment block in the
 * middle of a `\`-continued `aws cloudformation deploy` argument list. bash
 * joins a continued line before parsing, so the `#` commented out the REST of
 * that logical line — truncating the invocation before `--capabilities` and
 * before Cpu/Memory were ever passed. Every deploy then failed with
 * `InsufficientCapabilitiesException`, and #429's own sizing fix never
 * reached app-dev. The same shape was in deploy-prod.yml, waiting for the
 * next release.
 *
 * It reviews as correct — the flag is right there in the file, three lines
 * below the comment. Only the shell disagrees. So it gets a test.
 */
describe("no shell comment sits inside a line continuation (#424)", () => {
  const WORKFLOW_DIR = path.join(ROOT, ".github/workflows");

  const offendersIn = (file: string): string[] => {
    const out: string[] = [];
    const lines = fs
      .readFileSync(path.join(WORKFLOW_DIR, file), "utf8")
      .split("\n");
    let continued = false;
    lines.forEach((line, i) => {
      const t = line.trim();
      if (continued && t.startsWith("#")) out.push(`${file}:${i + 1} ${t}`);
      continued = t.endsWith("\\");
    });
    return out;
  };

  it("holds for every workflow", () => {
    const files = fs
      .readdirSync(WORKFLOW_DIR)
      .filter((f) => f.endsWith(".yml"));
    expect(files.length).toBeGreaterThan(0);
    expect(files.flatMap(offendersIn)).toEqual([]);
  });

  it.each([
    ["deploy-dev.yml", "portalai-dev-backend"],
    ["deploy-prod.yml", "portalai-prod-backend"],
  ])("%s still passes --capabilities after line-joining", (file, stack) => {
    // Join continuations the way bash does, then look at the invocations that
    // actually target the backend stack — not every chunk that merely mentions
    // the word, which includes prose and the network/frontend stacks.
    const invocations = fs
      .readFileSync(path.join(WORKFLOW_DIR, file), "utf8")
      .replace(/\\\n\s*/g, " ")
      .split("aws cloudformation deploy")
      // Each chunk runs to the NEXT invocation, so its tail can mention other
      // stacks — deploy-prod.yml's frontend deploy is followed by a
      // `describe-stacks --stack-name portalai-prod-backend` guard. Anchor on
      // what the chunk STARTS with (the first flag after the command) rather
      // than on a substring anywhere inside it. `.slice(1)` drops the text
      // before the first invocation.
      .slice(1)
      .filter((c) => new RegExp(`^\\s*--stack-name ${stack}\\s`).test(c));
    expect(invocations.length).toBeGreaterThan(0);

    // Truncation drops the tail of the command, so `--capabilities` is the
    // canary: every backend deploy must still carry it.
    for (const inv of invocations) {
      expect(inv).toContain("--capabilities CAPABILITY_NAMED_IAM");
    }

    // Exactly one of them declares the sizing (the other inherits it while
    // rolling the image), and it must appear before the flags that follow it.
    const sizing = invocations.filter((inv) =>
      inv.split("--capabilities")[0].includes("Cpu=")
    );
    expect(sizing).toHaveLength(1);
    expect(sizing[0].split("--capabilities")[0]).toContain("Memory=");
  });
});

describe("rotation-proof db credentials wiring (#500)", () => {
  // The app's runtime password resolution silently depends on exactly two
  // infra lines; each pinned here so a template refactor can't drop them.

  it("injects DB_MASTER_SECRET_ARN as a plain env var (ImportValue from the database stack)", () => {
    expect(collectNames(container().Environment)).toContain(
      "DB_MASTER_SECRET_ARN"
    );
  });

  it("grants the TASK role (not just the execution role) GetSecretValue on rds!*", () => {
    // Raw-text assertion: CFN short tags (!Sub) don't reliably survive
    // toJS(), and what matters is the statement existing inside the
    // TaskManagedPolicy block specifically.
    const raw = fs.readFileSync(BACKEND_YML, "utf8");
    const start = raw.indexOf("TaskManagedPolicy:");
    const end = raw.indexOf("TaskRole:", start);
    expect(start).toBeGreaterThan(-1);
    const block = raw.slice(start, end);
    expect(block).toContain("secretsmanager:GetSecretValue");
    expect(block).toContain("secret:rds!*");
  });
});

describe("each deploy role can push to every repository backend.yml creates (#397)", () => {
  // The prod app policy listed only portalai-api-prod, so the first deploy
  // after AdministratorAccess was detached failed pushing the web image.
  // Raw text for the same reason as above: !Sub doesn't survive toJS().
  const IAM_YML = path.join(ROOT, "infra/cloudformation/iam.yml");
  const PUSH = ["ecr:PutImage", "ecr:GetDownloadUrlForLayer"];
  const MANAGE = ["ecr:CreateRepository", "ecr:PutLifecyclePolicy"];

  /** Every AWS::ECR::Repository, however its name is spelled. */
  function repositories(): string[] {
    const resources = (
      loadTemplate() as unknown as {
        Resources: Record<
          string,
          { Type: string; Properties?: { RepositoryName?: unknown } }
        >;
      }
    ).Resources;
    return Object.values(resources)
      .filter((r) => r.Type === "AWS::ECR::Repository")
      .map((r) => String(r.Properties?.RepositoryName));
  }

  /** The EcrPushPull statement of one env's app policy: its actions and
   *  resources only, so an ARN elsewhere in the policy can't satisfy it. */
  function ecrStatement(env: "Dev" | "Prod"): string {
    const raw = fs.readFileSync(IAM_YML, "utf8");
    const policy = raw.indexOf(`Deploy${env}AppPolicy:`);
    expect(policy).toBeGreaterThan(-1);
    const start = raw.indexOf("- Sid: EcrPushPull", policy);
    expect(start).toBeGreaterThan(policy);
    const end = raw.indexOf("- Sid:", start + 1);
    // Drop comment lines: a commented-out ARN must not count as granted.
    const statement = raw
      .slice(start, end)
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(statement).toContain("Effect: Allow");
    return statement;
  }

  it("finds every repository backend.yml declares", () => {
    const repos = repositories();
    expect(repos).toContain("portalai-api-${Environment}");
    expect(repos).toContain("portalai-web-${Environment}");
  });

  it.each([
    ["Dev", "dev"],
    ["Prod", "prod"],
  ] as const)(
    "Deploy%sAppPolicy's ECR statement can push to and manage every repository",
    (env, name) => {
      const statement = ecrStatement(env);
      for (const action of [...PUSH, ...MANAGE])
        expect(statement).toContain(`- ${action}\n`);
      const missing = repositories()
        .map((r) => r.replace("${Environment}", name))
        .filter((r) => !statement.includes(`:repository/${r}"`));
      expect(missing).toEqual([]);
    }
  );
});

describe("the break-glass admin group requires MFA (#397)", () => {
  // Parsed and compared exactly, so a wider NotAction (enrolment, a
  // wildcard, sts:AssumeRole) or a softer condition fails here. Enrolment
  // is excluded on purpose: exempting it lets a session without MFA enrol
  // its own device and mint an MFA session.
  it("is a managed policy attached to EBT_Administrator only", () => {
    const policy = loadIam().Resources.AdminRequireMfaPolicy;
    expect(policy.Type).toBe("AWS::IAM::ManagedPolicy");
    expect(policy.Properties.Groups).toEqual(["EBT_Administrator"]);
  });

  it("denies everything but the caller's own password APIs without MFA", () => {
    expect(
      loadIam().Resources.AdminRequireMfaPolicy.Properties.PolicyDocument
        .Statement
    ).toEqual([
      {
        Sid: "DenyAllWithoutMfa",
        Effect: "Deny",
        NotAction: ["iam:ChangePassword", "iam:GetAccountPasswordPolicy"],
        Resource: "*",
        Condition: {
          BoolIfExists: { "aws:MultiFactorAuthPresent": "false" },
        },
      },
    ]);
  });
});

describe("operator read roles reach what the read commands need (#397)", () => {
  // Found walking the operator flow: cache status (#852) needs ElastiCache
  // describes, and db url / psql (#500) read the RDS-managed rds!… secret,
  // whose name has no env in it, so it's scoped by the tag RDS stamps on it.
  it.each([
    ["DevOperatorReadPolicy", "dev"],
    ["ProdOperatorReadPolicy", "prod"],
  ])("%s", (name, env) => {
    const statements =
      loadIam().Resources[name].Properties.PolicyDocument.Statement;
    expect(statements.every((s) => s.Effect === "Allow")).toBe(true);

    const describe = statements.find(
      (s) => s.Sid === "ServiceDescribeReadOnly"
    );
    expect(describe?.Action).toContain("elasticache:Describe*");

    expect(statements.find((s) => s.Sid === "RdsMasterSecretRead")).toEqual({
      Sid: "RdsMasterSecretRead",
      Effect: "Allow",
      Action: [
        "secretsmanager:GetSecretValue",
        "secretsmanager:DescribeSecret",
      ],
      Resource: [
        "arn:${AWS::Partition}:secretsmanager:${AWS::Region}:${AWS::AccountId}:secret:rds!*",
      ],
      Condition: {
        StringLike: {
          "aws:ResourceTag/aws:rds:primaryDBInstanceArn": `arn:\${AWS::Partition}:rds:\${AWS::Region}:\${AWS::AccountId}:db:portalai-${env}*`,
        },
      },
    });
  });
});

/**
 * The API's externally-reachable URLs (#382, #889). Both default to localhost
 * in `environment.ts`, so a task that doesn't set one silently uses loopback:
 * #382 had webhook runtimes calling back to their own localhost, and #889 had
 * every deployed invite link pointing at http://localhost:3000.
 */
describe("the API task sets its externally-reachable URLs (#889)", () => {
  type Entry = { Name?: unknown; Value?: unknown };

  /** The raw YAML node for a container Environment entry, so the CloudFormation
   *  tag (!Ref / !Sub) is still visible. */
  function environmentNode(name: string) {
    const doc = parseDocument(fs.readFileSync(BACKEND_YML, "utf8"), {
      logLevel: "silent",
    });
    const env = doc.getIn([
      "Resources",
      "TaskDefinition",
      "Properties",
      "ContainerDefinitions",
      0,
      "Environment",
    ]) as { items: { get(key: string, keepScalar: true): unknown }[] };
    return env.items.find(
      (item) =>
        (item.get("Name", true) as { value?: unknown } | undefined)?.value ===
        name
    );
  }

  it.each(["WEB_APP_URL", "PUBLIC_API_BASE_URL"])("sets %s", (name) => {
    const entries = (container().Environment as Entry[]).filter(
      (e) => e && typeof e === "object" && e.Name === name
    );
    expect(entries).toHaveLength(1);
  });

  it("takes WEB_APP_URL from the FrontendOrigin each deploy passes", () => {
    const value = environmentNode("WEB_APP_URL")?.get("Value", true) as
      | { tag?: string; value?: unknown }
      | undefined;
    expect(value?.tag).toBe("!Ref");
    expect(value?.value).toBe("FrontendOrigin");
  });

  // The origin each backend deploy passes, exactly: a copy-pasted app-dev
  // origin in deploy-prod.yml would point prod's invite links at app-dev.
  const FRONTEND_ORIGINS: Record<string, string> = {
    "deploy-dev.yml": "https://app-dev.portalsai.io",
    "deploy-prod.yml": "https://app.portalsai.io",
  };

  it("passes each env's own FrontendOrigin, once, from every backend deploy", () => {
    const passed = Object.fromEntries(
      backendDeployWorkflows().map(([file, body]) => {
        const code = body
          .split("\n")
          .filter((line) => !line.trim().startsWith("#"))
          .join("\n");
        return [
          file,
          [...code.matchAll(/FrontendOrigin=(\S+)/g)].map((m) => m[1]),
        ];
      })
    );
    expect(passed).toEqual(
      Object.fromEntries(
        Object.entries(FRONTEND_ORIGINS).map(([file, origin]) => [
          file,
          [origin],
        ])
      )
    );
  });
});

// #959: a prod site run decides what to build when it STARTS, but its deploy
// job waits for the `prod` environment's reviewers. A scheduled or dispatched
// run approved after a newer release built the old release against the new
// API and failed (run 41322287092: v1.1.2 against v1.2.0's site-config). So a
// non-release run re-resolves the latest release inside the gated job.
describe("prod site build ref is resolved after approval (#959)", () => {
  const read = (file: string): string =>
    fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8");

  // #1183: the site-config contract is strict both ways, so the site builds
  // the tag prod's API runs: the head of the latest successful Deploy Prod,
  // by update time so a rollback re-run counts. Not the latest release.
  const DEPLOYED_LOOKUP =
    'gh run list --repo "${{ github.repository }}" --workflow deploy-prod.yml';
  const LATEST_SUCCESS =
    "--status success --limit 30 --json headBranch,updatedAt";
  const BY_UPDATE = "--jq 'sort_by(.updatedAt) | last | .headBranch // \"\"'";

  it("the reusable workflow takes follow-deployed-release, default false", () => {
    const body = read("deploy-static-site.yml");
    const start = body.indexOf("      follow-deployed-release:");
    expect(start).toBeGreaterThan(-1);
    // Up to the next input key at the same indent, so another input's
    // default can't satisfy the check.
    const rest = body.slice(start + 1);
    const next = rest.search(/\n {6}[a-z-]+:\n/);
    const input = next === -1 ? rest : rest.slice(0, next);
    expect(input).toMatch(/type: boolean/);
    expect(input).toMatch(/default: false/);
    expect(body).not.toContain("follow-latest-release");
  });

  it("resolves the deployed tag in the gated job, before the checkout", () => {
    const body = read("deploy-static-site.yml");
    const gate = body.indexOf("environment: ${{ inputs.gh-environment }}");
    const resolve = body.indexOf("name: Resolve the ref to build");
    const checkout = body.indexOf("uses: actions/checkout@");
    expect(gate).toBeGreaterThan(-1);
    expect(resolve).toBeGreaterThan(gate);
    expect(checkout).toBeGreaterThan(resolve);
    const step = body.slice(resolve, checkout);
    expect(step).toContain("id: ref");
    expect(step).toContain("inputs.follow-deployed-release");
    expect(step).toContain(DEPLOYED_LOOKUP);
    expect(step).toContain(LATEST_SUCCESS);
    expect(step).toContain(BY_UPDATE);
    expect(step).not.toContain("gh release view");
  });

  it("refuses a deployed ref that isn't a release tag", () => {
    for (const file of ["deploy-static-site.yml", "deploy-site-prod.yml"]) {
      expect(read(file)).toContain(
        "^v[0-9]+\\.[0-9]+\\.[0-9]+(-[0-9A-Za-z.-]+)?$"
      );
    }
  });

  it("the jobs that read Deploy Prod's runs may read actions", () => {
    const reusable = read("deploy-static-site.yml");
    const deploy = reusable.slice(reusable.indexOf("    permissions:"));
    expect(deploy.slice(0, 200)).toMatch(/actions: read/);
    const caller = read("deploy-site-prod.yml");
    const jobs = caller.slice(caller.indexOf("\njobs:"));
    expect(jobs.match(/actions: read/g)?.length).toBe(2);
  });

  it("checks out and reports the resolved ref, not the input", () => {
    const body = read("deploy-static-site.yml");
    const checkout = body.slice(body.indexOf("uses: actions/checkout@"));
    expect(checkout.slice(0, 200)).toContain(
      "ref: ${{ steps.ref.outputs.ref }}"
    );
    expect(body).toContain("Built from: \\`${{ steps.ref.outputs.ref }}\\`");
    expect(body).not.toContain("ref: ${{ inputs.build-ref }}");
  });

  // Every run, a release-triggered one too (#959 review, #1183): a run
  // approved after another deploy, or after a rollback, builds what prod's
  // API runs by then, and a prerelease never reaches the public site.
  it("the prod caller builds the deployed release on every run", () => {
    const body = read("deploy-site-prod.yml");
    expect(body).toContain("follow-deployed-release: true");
    const resolve = body.slice(body.indexOf("name: Resolve the ref to build"));
    expect(resolve).toContain(DEPLOYED_LOOKUP);
    expect(resolve).toContain(BY_UPDATE);
    expect(body).not.toContain("gh release view");
  });

  it("reports the commit actually built, and an unreadable deploy fails with its own error", () => {
    const body = read("deploy-static-site.yml");
    expect(body).toContain("($(git rev-parse HEAD))");
    expect(body).toContain(
      `|| { echo "::error::Couldn't read the deployed release"; exit 1; }`
    );
  });

  it("the dev caller builds main as given", () => {
    expect(read("deploy-site-dev.yml")).not.toContain(
      "follow-deployed-release"
    );
  });
});

// #1160: stack tags propagate to every resource, so the first tagged deploy
// calls each service's tag API. The deploy roles lacked ElastiCache, RDS and
// CloudFront tagging (their change sets were empty until now), so each env
// gets a tagging policy of its own. Tags already gate access (SSM sessions
// are conditioned on aws:ResourceTag/Name), so the policy grants no EC2
// actions and no wildcards.
describe("deploy roles can tag their stacks' resources (#1160)", () => {
  /** A policy's size as IAM counts it: whitespace-free JSON, with the
   *  pseudo-parameters expanded to their real lengths. */
  function policySize(doc: unknown): number {
    return JSON.stringify(doc)
      .replaceAll("${AWS::Partition}", "aws")
      .replaceAll("${AWS::Region}", "us-east-1")
      .replaceAll("${AWS::AccountId}", "123456789012").length;
  }

  it.each([
    ["DeployDevTaggingPolicy", "dev"],
    ["DeployProdTaggingPolicy", "prod"],
  ])("%s is attached to the %s deploy role", (name, env) => {
    const policy = loadIam("iam-tagging.yml").Resources[name];
    expect(policy?.Type).toBe("AWS::IAM::ManagedPolicy");
    expect(policy.Properties.ManagedPolicyName).toBe(
      `portalai-deploy-${env}-tagging`
    );
    expect(policy.Properties.Roles).toEqual([`github-cicd-deploy-${env}`]);
  });

  it.each(["DeployDevTaggingPolicy", "DeployProdTaggingPolicy"])(
    "%s grants the ElastiCache, RDS and CloudFront tag actions",
    (name) => {
      const actions = loadIam("iam-tagging.yml").Resources[
        name
      ].Properties.PolicyDocument.Statement.flatMap((s) => s.Action ?? []);
      for (const action of [
        "elasticache:AddTagsToResource",
        "elasticache:RemoveTagsFromResource",
        "rds:AddTagsToResource",
        "rds:RemoveTagsFromResource",
        "cloudfront:TagResource",
        "cloudfront:UntagResource",
      ]) {
        expect(actions).toContain(action);
      }
    }
  );

  // The first tagged deploy (run 46784407132) failed on the database stack:
  // CloudFormation tags a subnet group through Modify*SubnetGroup, not the
  // tag APIs, and the rollback needed it too. Scoped to the env's own groups.
  it.each([
    ["DeployDevTaggingPolicy", "dev"],
    ["DeployProdTaggingPolicy", "prod"],
  ])(
    "%s may update its own env's subnet groups, which is how they're tagged",
    (name, env) => {
      const statements =
        loadIam("iam-tagging.yml").Resources[name].Properties.PolicyDocument
          .Statement;
      const grant = (action: string) =>
        statements.find((s) => s.Action?.includes(action))?.Resource;
      expect(grant("rds:ModifyDBSubnetGroup")).toEqual([
        `arn:\${AWS::Partition}:rds:\${AWS::Region}:\${AWS::AccountId}:subgrp:portalai-${env}-*`,
      ]);
      expect(grant("elasticache:ModifyCacheSubnetGroup")).toEqual([
        `arn:\${AWS::Partition}:elasticache:\${AWS::Region}:\${AWS::AccountId}:subnetgroup:portalai-${env}-*`,
      ]);
    }
  );

  it.each(["DeployDevTaggingPolicy", "DeployProdTaggingPolicy"])(
    "%s grants no wildcard and no EC2 action",
    (name) => {
      const statements =
        loadIam("iam-tagging.yml").Resources[name].Properties.PolicyDocument
          .Statement;
      expect(statements.every((s) => s.Effect === "Allow")).toBe(true);
      for (const action of statements.flatMap((s) => s.Action ?? [])) {
        expect(action).not.toContain("*");
        expect(action.startsWith("ec2:")).toBe(false);
      }
    }
  );

  it.each(["DeployDevTaggingPolicy", "DeployProdTaggingPolicy"])(
    "%s lets CloudFront tagging touch only the Project, Env and Name keys",
    (name) => {
      // Distribution ids are random, so the statement can't be scoped by
      // name; the tag-key condition is what keeps it off other tags.
      const tagging = loadIam("iam-tagging.yml").Resources[
        name
      ].Properties.PolicyDocument.Statement.find((s) =>
        s.Action?.includes("cloudfront:TagResource")
      );
      expect(tagging?.Condition).toEqual({
        "ForAllValues:StringEquals": {
          "aws:TagKeys": ["Project", "Env", "Name"],
        },
      });
    }
  );

  it("lets only the prod deploy role delete snapshots, and only pre-migration ones", () => {
    const deleters = DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
      Object.entries(loadIam(file).Resources).flatMap(([name, r]) =>
        (r.Properties.PolicyDocument?.Statement ?? [])
          .filter((s) => s.Action?.includes("rds:DeleteDBSnapshot"))
          .map((s) => ({ name, roles: r.Properties.Roles, statement: s }))
      )
    );
    expect(deleters).toEqual([
      {
        name: "DeployProdSnapshotPrunePolicy",
        roles: ["github-cicd-deploy-prod"],
        statement: {
          Sid: "RdsPremigrateSnapshotPrune",
          Effect: "Allow",
          Action: ["rds:DeleteDBSnapshot"],
          Resource: [
            "arn:${AWS::Partition}:rds:${AWS::Region}:${AWS::AccountId}:snapshot:portalai-prod-premigrate-*",
          ],
        },
      },
    ]);
  });

  it("keeps every managed policy under IAM's 6144-character limit", () => {
    const policies = ACCOUNT_IAM_TEMPLATES.flatMap((file) =>
      Object.entries(loadIam(file).Resources).filter(
        ([, r]) => r.Type === "AWS::IAM::ManagedPolicy"
      )
    );
    expect(policies.length).toBeGreaterThan(0);
    for (const [name, r] of policies) {
      expect([name, policySize(r.Properties.PolicyDocument) < 6144]).toEqual([
        name,
        true,
      ]);
    }
  });

  // iam.yml reached 50,722 bytes, 478 under the limit, which is why the
  // tagging policies live in iam-tagging.yml. A template over it can't be
  // deployed inline at all (`deploy` then needs --s3-bucket).
  it("keeps every template under CloudFormation's 51,200-byte inline limit", () => {
    const dir = path.join(ROOT, "infra/cloudformation");
    const templates = fs.readdirSync(dir).filter((f) => f.endsWith(".yml"));
    expect(templates).toContain("iam-tagging.yml");
    for (const file of templates) {
      const size = fs.statSync(path.join(dir, file)).size;
      expect([file, size <= 51200]).toEqual([file, true]);
    }
  });
});

// #1160: Cost Explorer splits spend by these tags. `aws cloudformation
// deploy` doesn't keep a stack's tags across deploys, so a call without
// `--tags` can drop them; every call must carry both keys.
describe("every stack deploy carries the cost-allocation tags (#1160)", () => {
  const WORKFLOWS = [
    "deploy-dev.yml",
    "deploy-prod.yml",
    "deploy-static-site.yml",
  ];
  /** Stacks both envs use; their cost can't honestly be split. */
  const SHARED = [
    "portalai-dev-dns-certs",
    "portalai-dns-email",
    "portalai-demo-toolpack",
  ];

  function expectedEnv(stack: string): string {
    if (SHARED.includes(stack)) return "shared";
    if (stack === "portalai-${{ inputs.environment }}-site")
      return "${{ inputs.environment }}";
    const m = /^portalai-(dev|prod)-/.exec(stack);
    if (!m) throw new Error(`no Env rule for stack ${stack}`);
    return m[1];
  }

  /** Each deploy's arguments, up to its final flag. */
  function deploys(file: string): Array<{ stack: string; args: string }> {
    const body = fs.readFileSync(
      path.join(ROOT, ".github/workflows", file),
      "utf8"
    );
    return (
      body
        .split("aws cloudformation deploy")
        .slice(1)
        // A real call continues onto the next line; a comment quoting the
        // command doesn't.
        .filter((chunk) => /^\s*\\\n/.test(chunk))
        .map((chunk) => ({
          // The static-site stack name holds an expression with spaces.
          stack: /--stack-name\s+(.+?)\s*\\?\n/.exec(chunk)![1],
          args: chunk.slice(0, chunk.indexOf("--no-fail-on-empty-changeset")),
        }))
    );
  }

  it("finds every deploy in the three workflows", () => {
    expect(WORKFLOWS.flatMap(deploys).length).toBeGreaterThanOrEqual(15);
  });

  it.each(WORKFLOWS)("%s tags every stack with Project and its Env", (file) => {
    for (const { stack, args } of deploys(file)) {
      expect([stack, args]).toEqual([
        stack,
        expect.stringContaining(
          `--tags Project=portalai Env=${expectedEnv(stack)}`
        ),
      ]);
    }
  });

  it("never tags a prod deploy as dev or shared", () => {
    const body = fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy-prod.yml"),
      "utf8"
    );
    expect(body).not.toMatch(/Env=(dev|shared)\b/);
  });
});

// #1160 dropped moving the API into public subnets (and removing the NAT):
// it would leave one security group as the only barrier, raise AWS
// best-practice findings, and give up the fixed egress IP. These pin the
// posture so a later cost change can't loosen it silently.
describe("the network posture stays private (#1160)", () => {
  function loadCfn(file: string): {
    Resources: Record<
      string,
      { Condition?: string; Properties: Record<string, unknown> }
    >;
  } {
    const doc = parseDocument(
      fs.readFileSync(path.join(ROOT, "infra/cloudformation", file), "utf8"),
      { logLevel: "silent" }
    );
    expect(doc.errors).toHaveLength(0);
    return doc.toJS({ maxAliasCount: -1 });
  }

  it("runs API tasks in private subnets with no public IP, and tags them", () => {
    const svc = loadCfn("backend.yml").Resources.ECSService.Properties as {
      NetworkConfiguration: {
        AwsvpcConfiguration: { AssignPublicIp: string; Subnets: unknown };
      };
      PropagateTags?: string;
      EnableECSManagedTags?: boolean;
    };
    const net = svc.NetworkConfiguration.AwsvpcConfiguration;
    expect(net.AssignPublicIp).toBe("DISABLED");
    expect(JSON.stringify(net.Subnets)).toContain("PrivateSubnet1");
    expect(JSON.stringify(net.Subnets)).toContain("PrivateSubnet2");
    expect(JSON.stringify(net.Subnets)).not.toContain("PublicSubnet");
    expect(svc.PropagateTags).toBe("SERVICE");
    expect(svc.EnableECSManagedTags).toBe(true);
  });

  it("admits task traffic only from the load balancer", () => {
    const sg = loadCfn("backend.yml").Resources.ECSSecurityGroup.Properties as {
      SecurityGroupIngress: Array<Record<string, unknown>>;
    };
    expect(sg.SecurityGroupIngress).toHaveLength(1);
    expect(sg.SecurityGroupIngress[0].SourceSecurityGroupId).toBeDefined();
    expect(sg.SecurityGroupIngress[0].CidrIp).toBeUndefined();
  });

  it("keeps the bastion private with no inbound rule", () => {
    const r = loadCfn("bastion.yml").Resources;
    expect(JSON.stringify(r.BastionInstance.Properties.SubnetId)).toContain(
      "PrivateSubnet1"
    );
    expect(
      r.BastionSecurityGroup.Properties.SecurityGroupIngress
    ).toBeUndefined();
  });

  it("always routes private egress through the NAT gateway", () => {
    const r = loadCfn("network.yml").Resources;
    expect(r.NatGateway).toBeDefined();
    expect(r.NatGateway.Condition).toBeUndefined();
    expect(r.PrivateDefaultRoute.Condition).toBeUndefined();
    expect(
      JSON.stringify(r.PrivateDefaultRoute.Properties.NatGatewayId)
    ).toContain("NatGateway");
  });
});

// #1160 R1 and R7. Prod peaked at 2.2% of 8 GB over 14 days, and app-dev has
// run imports at 4 GB since #424, so prod drops to 4 GB with CPU unchanged.
// Pre-migration snapshots were never pruned (22 by 2026-12-01); keep the
// newest 5, tagged for cost allocation. Automated backups are untouched.
describe("prod sizing and pre-migration snapshots (#1160)", () => {
  const body = (): string =>
    fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy-prod.yml"),
      "utf8"
    );

  /** A step's `run:` block, by its exact name. */
  function step(name: string): string {
    const text = body();
    const start = text.indexOf(`- name: ${name}`);
    expect(start).toBeGreaterThan(-1);
    const next = text.indexOf("\n      - name:", start + 1);
    return text.slice(start, next === -1 ? undefined : next);
  }

  it("sizes prod tasks at 1 vCPU and 4 GB wherever the backend deploy states a size", () => {
    const sized = body()
      .split("aws cloudformation deploy")
      .slice(1)
      .filter((c) => c.includes("infra/cloudformation/backend.yml"))
      .filter((c) => /\bMemory=/.test(c));
    expect(sized.length).toBeGreaterThan(0);
    for (const chunk of sized) {
      expect(chunk).toMatch(/\bMemory=4096\b/);
      expect(chunk).toMatch(/\bCpu=1024\b/);
    }
  });

  it("tags each pre-migration snapshot for cost allocation", () => {
    expect(step("Snapshot the database before migrating")).toContain(
      "--tags Key=Project,Value=portalai Key=Env,Value=prod"
    );
  });

  it("prunes to the newest 5 pre-migration snapshots, after the new one, without blocking the deploy", () => {
    const text = body();
    expect(
      text.indexOf("- name: Prune old pre-migration snapshots")
    ).toBeGreaterThan(
      text.indexOf("- name: Snapshot the database before migrating")
    );
    expect(
      text.indexOf("- name: Prune old pre-migration snapshots")
    ).toBeLessThan(text.indexOf("- name: Run database migrations"));
    const prune = step("Prune old pre-migration snapshots");
    expect(prune).toContain("continue-on-error: true");
    expect(prune).toContain("portalai-prod-premigrate-");
    expect(prune).toContain("available");
    expect(prune).toContain("KEEP=5");
    expect(prune).toContain("::warning::");
    // Only the manual pre-migration snapshots: never an automated backup.
    expect(prune).toContain("--snapshot-type manual");
  });
});

// #1160 review: the one-off migrate/seed tasks bill as Fargate too, and an
// operator following a runbook can drop a stack's tags just as a workflow can.
describe("tags reach one-off tasks and documented deploys (#1160)", () => {
  it.each([
    ["deploy-dev.yml", "dev"],
    ["deploy-prod.yml", "prod"],
  ])("%s tags every one-off task with Env=%s", (file, env) => {
    const calls = fs
      .readFileSync(path.join(ROOT, ".github/workflows", file), "utf8")
      .split("aws ecs run-task")
      .slice(1)
      .map((chunk) => chunk.slice(0, chunk.indexOf("--query")));
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const call of calls) {
      expect(call).toContain(
        `--tags key=Project,value=portalai key=Env,value=${env}`
      );
    }
  });

  it("fails the prune step's listing loudly rather than reading it as empty", () => {
    const body = fs.readFileSync(
      path.join(ROOT, ".github/workflows/deploy-prod.yml"),
      "utf8"
    );
    const start = body.indexOf("- name: Prune old pre-migration snapshots");
    const prune = body.slice(start, body.indexOf("\n      - name:", start + 1));
    expect(prune).toContain("set -o pipefail");
  });

  it("documents every stack deploy command with its tags", () => {
    const docs = [
      ...fs
        .readdirSync(path.join(ROOT, "docs"))
        .filter((f) => f.endsWith(".md"))
        // Phase docs are point-in-time records (#419), never updated.
        .filter(
          (f) =>
            !/\.(discovery|spec|plan|smoke|adversarial|condensed)\.md$/.test(f)
        )
        .map((f) => path.join("docs", f)),
      "README.md",
      ...fs
        .readdirSync(path.join(ROOT, "packages"))
        .flatMap((p) => [
          `packages/${p}/README.md`,
          `packages/${p}/COMMANDS.md`,
        ]),
      ...fs
        .readdirSync(path.join(ROOT, "apps"))
        .map((a) => `apps/${a}/README.md`),
    ].filter((f) => fs.existsSync(path.join(ROOT, f)));

    const untagged: string[] = [];
    for (const file of docs) {
      const body = fs.readFileSync(path.join(ROOT, file), "utf8");
      for (const chunk of body.split("aws cloudformation deploy").slice(1)) {
        // The command runs to the end of its inline span or fenced block.
        const command = chunk.slice(0, chunk.indexOf("`"));
        // Prose that names the command ("`aws cloudformation deploy` doesn't …")
        // has no arguments.
        if (!/--stack-name|…/.test(command)) continue;
        if (!command.includes("--tags"))
          untagged.push(`${file}: ${command.trim().slice(0, 60)}`);
      }
    }
    expect(untagged).toEqual([]);
  });
});

// #1165: the dev deploy role trusted `StringLike …:ref:refs/heads/main*`, so a
// run from any branch named main-* could act as a role that manages portalai-*
// IAM in the account prod shares. Both deploy roles' trust now lives in
// iam-deploy-roles.yml; this pins the rule there and against the workflows
// that assume them.
describe("deploy-role trust is pinned (#1165)", () => {
  const SUB = "token.actions.githubusercontent.com:sub";
  const AUD = "token.actions.githubusercontent.com:aud";
  const EXPECTED: Record<string, { roleName: string; sub: string }> = {
    DeployRoleDev: {
      roleName: "github-cicd-deploy-dev",
      sub: "repo:EnterpriseBT/portal-ai:ref:refs/heads/main",
    },
    DeployRoleProd: {
      roleName: "github-cicd-deploy-prod",
      sub: "repo:EnterpriseBT/portal-ai:environment:prod",
    },
  };

  interface TrustStatement {
    Effect: string;
    Principal?: { Federated?: unknown };
    Action: unknown;
    Condition?: Record<string, Record<string, unknown>>;
  }
  interface TrustDoc {
    Statement: TrustStatement[];
  }

  /** What makes a deploy role's trust wider than one exact subject. */
  function trustViolations(doc: TrustDoc, sub: string): string[] {
    const problems: string[] = [];
    if (JSON.stringify(doc).includes("*")) problems.push("a wildcard");
    if (doc.Statement.length !== 1) problems.push("not exactly one statement");
    const [s] = doc.Statement;
    if (!s) return problems;
    if (s.Effect !== "Allow") problems.push("not Allow");
    if (s.Action !== "sts:AssumeRoleWithWebIdentity")
      problems.push("not sts:AssumeRoleWithWebIdentity");
    if (
      !String(s.Principal?.Federated ?? "").endsWith(
        "oidc-provider/token.actions.githubusercontent.com"
      )
    )
      problems.push("not the GitHub OIDC provider");
    const operators = Object.keys(s.Condition ?? {});
    if (operators.length !== 1 || operators[0] !== "StringEquals")
      problems.push(`condition operators ${operators.join(",")}`);
    const eq = s.Condition?.StringEquals ?? {};
    if (eq[SUB] !== sub) problems.push(`sub is ${String(eq[SUB])}`);
    if (eq[AUD] !== "sts.amazonaws.com")
      problems.push(`aud is ${String(eq[AUD])}`);
    return problems;
  }

  type RoleResource = {
    Type: string;
    DeletionPolicy?: string;
    UpdateReplacePolicy?: string;
    Properties: {
      RoleName: string;
      AssumeRolePolicyDocument: TrustDoc;
      ManagedPolicyArns?: unknown;
      Policies?: unknown;
    };
  };
  const roles = () =>
    loadIam("iam-deploy-roles.yml").Resources as unknown as Record<
      string,
      RoleResource
    >;

  it("the rule catches the wildcard trust the dev role had", () => {
    const old: TrustDoc = {
      Statement: [
        {
          Effect: "Allow",
          Principal: {
            Federated:
              "arn:aws:iam::000000000000:oidc-provider/token.actions.githubusercontent.com",
          },
          Action: "sts:AssumeRoleWithWebIdentity",
          Condition: {
            StringEquals: { [AUD]: "sts.amazonaws.com" },
            StringLike: { [SUB]: `${EXPECTED.DeployRoleDev.sub}*` },
          },
        },
      ],
    };
    expect(trustViolations(old, EXPECTED.DeployRoleDev.sub)).toEqual(
      expect.arrayContaining([
        "a wildcard",
        "condition operators StringEquals,StringLike",
      ])
    );
  });

  it("defines exactly the two deploy roles, by their existing names", () => {
    const resources = roles();
    // #1191: the stack also owns the guard and boundary policies, so count
    // only its roles.
    expect(
      Object.entries(resources)
        .filter(([, r]) => r.Type === "AWS::IAM::Role")
        .map(([id]) => id)
        .sort()
    ).toEqual(Object.keys(EXPECTED).sort());
    for (const [logicalId, { roleName }] of Object.entries(EXPECTED)) {
      expect(resources[logicalId].Type).toBe("AWS::IAM::Role");
      expect(resources[logicalId].Properties.RoleName).toBe(roleName);
    }
  });

  it.each(Object.entries(EXPECTED))(
    "%s trusts exactly one subject, with no wildcard",
    (logicalId, { sub }) => {
      const doc = roles()[logicalId].Properties.AssumeRolePolicyDocument;
      expect(trustViolations(doc, sub)).toEqual([]);
    }
  );

  it.each(Object.keys(EXPECTED))(
    "%s carries the live role's settings, so the import changes nothing",
    (logicalId) => {
      // Code review: left out, CloudFormation reports the import as drift and
      // a later deploy clears the live value.
      const props = roles()[logicalId].Properties as unknown as Record<
        string,
        unknown
      >;
      expect(props.Path).toBe("/");
      expect(props.MaxSessionDuration).toBe(3600);
      expect(typeof props.Description).toBe("string");
      expect(String(props.Description).length).toBeGreaterThan(0);
    }
  );

  it.each(Object.keys(EXPECTED))(
    "%s survives the stack's removal and owns no permissions",
    (logicalId) => {
      const role = roles()[logicalId];
      // Retain: deleting or replacing the stack must never delete a deploy
      // role. No ManagedPolicyArns/Policies: this stack would own (and
      // detach) the role's attachments, which iam.yml makes by name.
      expect(role.DeletionPolicy).toBe("Retain");
      expect(role.UpdateReplacePolicy).toBe("Retain");
      expect(role.Properties.ManagedPolicyArns).toBeUndefined();
      expect(role.Properties.Policies).toBeUndefined();
    }
  );

  /** A workflow file, parsed (code review: a regex missed block-style lists). */
  const workflow = (file: string) =>
    parseDocument(
      fs.readFileSync(path.join(ROOT, ".github/workflows", file), "utf8"),
      { logLevel: "silent" }
    ).toJS() as {
      on: Record<string, { branches?: string[] } | null>;
      jobs: Record<
        string,
        {
          environment?: unknown;
          uses?: string;
          with?: Record<string, unknown>;
          steps?: { uses?: string }[];
        }
      >;
    };

  it("the dev workflows assume the dev role only from main", () => {
    // A branch filter naming anything but main would run a job the pinned
    // trust refuses; workflow_dispatch from another branch is refused too.
    for (const file of ["deploy-dev.yml", "deploy-site-dev.yml"]) {
      const filters = Object.entries(workflow(file).on).flatMap(
        ([trigger, config]) =>
          (config?.branches ?? []).map((b) => `${trigger}:${b}`)
      );
      expect(filters.length).toBeGreaterThan(0);
      expect([file, filters.filter((f) => !f.endsWith(":main"))]).toEqual([
        file,
        [],
      ]);
    }
  });

  it("the dev site deploy runs in no GitHub environment", () => {
    // A job in an environment gets the subject environment:<name>, which the
    // dev role (exactly ref:refs/heads/main) refuses.
    const site = workflow("deploy-site-dev.yml");
    for (const job of Object.values(site.jobs)) {
      expect(job.environment).toBeUndefined();
      expect(job.with?.["gh-environment"] ?? "").toBe("");
    }
  });

  it("every prod job that signs in to AWS runs in the prod environment", () => {
    const wf = workflow("deploy-prod.yml");
    const signsIn = Object.entries(wf.jobs).filter(([, job]) =>
      (job.steps ?? []).some((s) =>
        (s.uses ?? "").startsWith("aws-actions/configure-aws-credentials")
      )
    );
    expect(signsIn.length).toBeGreaterThan(0);
    expect(
      signsIn.filter(([, job]) => job.environment !== "prod").map(([n]) => n)
    ).toEqual([]);

    // The prod site deploys through the reusable deploy-static-site.yml,
    // whose job takes its environment from gh-environment (a calling job
    // can't declare one), so the call must pass prod.
    const site = workflow("deploy-site-prod.yml");
    const calls = Object.values(site.jobs).filter(
      (job) => job.uses === "./.github/workflows/deploy-static-site.yml"
    );
    expect(calls.length).toBeGreaterThan(0);
    for (const job of calls) expect(job.with?.["gh-environment"]).toBe("prod");
    expect(
      fs.readFileSync(
        path.join(ROOT, ".github/workflows/deploy-static-site.yml"),
        "utf8"
      )
    ).toContain("environment: ${{ inputs.gh-environment }}");
  });

  it("no deploy role can touch the stack that owns their trust", () => {
    // Code review: named portalai-*, the stack fell inside the deploy roles'
    // CloudFormation grant (stack/portalai-*/*: Create, Delete,
    // SetStackPolicy, UpdateTerminationProtection), so any run on main could
    // delete it. Read raw: !Sub strings don't survive toJS().
    const stackName = stackNameOf("iam-deploy-roles.yml");
    expect(stackName).toBe("github-oidc-deploy-roles");
    const globs = DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
      [
        ...fs
          .readFileSync(path.join(ROOT, "infra/cloudformation", file), "utf8")
          .matchAll(/:stack\/([^/"\s]+)\//g),
      ].map((m) => m[1])
    );
    expect(globs.length).toBeGreaterThan(0);
    const matches = (glob: string) =>
      new RegExp(
        `^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`
      ).test(stackName);
    expect(globs.filter(matches)).toEqual([]);
    // And the docs name the same stack.
    for (const doc of ["docs/AWS_CLI_OPS.md", "docs/PROD_DEPLOY.runbook.md"]) {
      expect(fs.readFileSync(path.join(ROOT, doc), "utf8")).toContain(
        stackName
      );
    }
  });
});

// #1191: the deploy roles' IAM and stack grants are scoped by the prefix
// portalai-*, which also covers the IAM that governs the deploy and operator
// identities, the account stacks Admin applies, and the other environment.
// Guard policies in github-oidc-deploy-roles (out of every deploy grant,
// #1165) deny those; boundary policies cap what any role a deploy writes can
// do. These checks derive the names and actions from the templates, so an
// addition elsewhere is caught here without editing this test.
describe("deploy IAM guard (#1191)", () => {
  const ENVS = ["dev", "prod"] as const;
  type Env = (typeof ENVS)[number];
  const other = (env: Env): Env => (env === "dev" ? "prod" : "dev");

  type Statement = {
    Sid?: string;
    Effect: string;
    Action?: string | string[];
    Resource?: string | string[];
    Condition?: Record<string, Record<string, string | string[]>>;
  };
  type Resource = {
    Type: string;
    Properties: Record<string, unknown> & {
      ManagedPolicyName?: string;
      RoleName?: string;
      Roles?: string[];
      PolicyDocument?: { Statement: Statement[] };
      ManagedPolicyArns?: unknown[];
    };
  };
  const resourcesOf = (file: string) =>
    loadIam(file).Resources as unknown as Record<string, Resource>;
  const list = (v: string | string[] | undefined): string[] =>
    v === undefined ? [] : Array.isArray(v) ? v : [v];

  const deployRoles = resourcesOf("iam-deploy-roles.yml");
  const policyNamed = (name: string) => {
    const found = Object.values(deployRoles).find(
      (r) =>
        r.Type === "AWS::IAM::ManagedPolicy" &&
        r.Properties.ManagedPolicyName === name
    );
    if (!found) throw new Error(`no managed policy ${name}`);
    return found;
  };
  const guard = (env: Env) => policyNamed(`github-oidc-deploy-guard-${env}`);
  const boundary = (env: Env) =>
    policyNamed(`github-oidc-deploy-app-boundary-${env}`);
  const statement = (env: Env, sid: string) => {
    const st = guard(env).Properties.PolicyDocument!.Statement.find(
      (x) => x.Sid === sid
    );
    if (!st) throw new Error(`guard-${env} has no ${sid}`);
    return st;
  };

  /** The resource part of an ARN pattern, e.g. "policy/portalai-deploy-*". */
  const tail = (arn: string, kind: string) => {
    const i = arn.indexOf(`:${kind}/`);
    return i < 0 ? null : arn.slice(i + 1);
  };
  const globMatches = (glob: string, value: string) =>
    new RegExp(
      `^${glob.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`
    ).test(value);
  /** Does any of these ARN patterns cover `<kind>/<name>`? */
  const covers = (arns: string[], kind: string, name: string) =>
    arns.some((arn) => {
      const t = tail(arn, kind);
      return t !== null && globMatches(t, `${kind}/${name}`);
    });

  /** Statements of the deploy policies attached to github-cicd-deploy-<env>. */
  const deployStatements = (env: Env, sid: string): Statement[] =>
    DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
      Object.values(resourcesOf(file))
        .filter(
          (r) =>
            r.Type === "AWS::IAM::ManagedPolicy" &&
            (r.Properties.Roles ?? []).includes(`github-cicd-deploy-${env}`)
        )
        .flatMap((r) => r.Properties.PolicyDocument!.Statement)
        .filter((st) => st.Sid === sid)
    );

  /** Every managed-policy and role name the account IAM stacks define. */
  const governingNames = () =>
    DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
      Object.values(resourcesOf(file)).flatMap((r) => [
        ...(r.Type === "AWS::IAM::ManagedPolicy" &&
        typeof r.Properties.ManagedPolicyName === "string"
          ? [["policy", r.Properties.ManagedPolicyName] as const]
          : []),
        ...(r.Type === "AWS::IAM::Role" &&
        typeof r.Properties.RoleName === "string"
          ? [["role", r.Properties.RoleName] as const]
          : []),
      ])
    );

  const STACK_READS = /^cloudformation:(Describe|Get|List|Validate)/;

  it.each(ENVS)(
    "guard-%s exists, attaches only to its deploy role, and only denies",
    (env) => {
      const g = guard(env);
      expect(g.Properties.Roles).toEqual([`github-cicd-deploy-${env}`]);
      const effects = g.Properties.PolicyDocument!.Statement.map(
        (st) => st.Effect
      );
      expect(effects.length).toBeGreaterThan(0);
      expect(effects.every((e) => e === "Deny")).toBe(true);
    }
  );

  it.each(ENVS)(
    "guard-%s denies writes to every IAM name the account stacks define",
    (env) => {
      const denied = list(statement(env, "DenyGoverningIam").Resource);
      const names = governingNames();
      // Not vacuous: the operator, MFA and deploy policies and the operator
      // roles all come from iam.yml / iam-tagging.yml.
      expect(names.length).toBeGreaterThan(10);
      const escaped = names
        .filter(([kind, name]) => !covers(denied, kind, name))
        .map(([kind, name]) => `${kind}/${name}`);
      expect(escaped).toEqual([]);
      // And the guard and boundaries themselves.
      expect(covers(denied, "policy", `github-oidc-deploy-guard-${env}`)).toBe(
        true
      );
      expect(covers(denied, "role", `github-cicd-deploy-${env}`)).toBe(true);
    }
  );

  it.each(ENVS)(
    "guard-%s denies every IAM write action the deploy policies grant",
    (env) => {
      const granted = [
        ...deployStatements(env, "IamManageStackRoles"),
        ...deployStatements(env, "IamTagging"),
      ].flatMap((st) => list(st.Action));
      expect(granted.length).toBeGreaterThan(10);
      for (const sid of ["DenyGoverningIam", "DenyOtherEnvIam"]) {
        const denied = list(statement(env, sid).Action);
        expect([sid, granted.filter((a) => !denied.includes(a))]).toEqual([
          sid,
          [],
        ]);
      }
      expect(list(statement(env, "DenyGoverningIam").Action)).toContain(
        "iam:PassRole"
      );
    }
  );

  it.each(ENVS)(
    "guard-%s denies every stack write on the stacks Admin applies",
    (env) => {
      const writes = deployStatements(env, "CloudFormationStacks")
        .flatMap((st) => list(st.Action))
        .filter((a) => !STACK_READS.test(a));
      expect(writes.length).toBeGreaterThan(3);
      for (const sid of ["DenyAccountStacks", "DenyOtherEnvStacks"]) {
        const denied = list(statement(env, sid).Action);
        expect([sid, writes.filter((a) => !denied.includes(a))]).toEqual([
          sid,
          [],
        ]);
      }
      const stacks = list(statement(env, "DenyAccountStacks").Resource);
      for (const name of [
        ...DEPLOY_GRANT_TEMPLATES.map(stackNameOf),
        "portalai-cost",
      ]) {
        expect([name, covers(stacks, "stack", `${name}/x`)]).toEqual([
          name,
          true,
        ]);
      }
    }
  );

  /** Stack names a deploy workflow passes to --stack-name, per env. */
  const deployedStacks = (env: Env) => {
    const file = env === "dev" ? "deploy-dev.yml" : "deploy-prod.yml";
    const text = fs.readFileSync(
      path.join(ROOT, ".github/workflows", file),
      "utf8"
    );
    // deploy-static-site.yml, which both envs call, deploys the env's site.
    const site = fs
      .readFileSync(
        path.join(ROOT, ".github/workflows/deploy-static-site.yml"),
        "utf8"
      )
      .includes("--stack-name portalai-${{ inputs.environment }}-site")
      ? [`portalai-${env}-site`]
      : [];
    return [
      ...site,
      ...new Set(
        // Only stacks the workflow deploys; describe-stacks reads (prod reads
        // portalai-dev-dns-certs) aren't writes.
        [
          ...text.matchAll(
            /cloudformation deploy\s*\\\s*\n\s*--stack-name\s+(portalai-[a-z-]+)/g
          ),
        ].map((m) => m[1])
      ),
    ];
  };

  it.each(ENVS)(
    "guard-%s denies the other env and none of its own deploys",
    (env) => {
      const stackDeny = [
        ...list(statement(env, "DenyAccountStacks").Resource),
        ...list(statement(env, "DenyOtherEnvStacks").Resource),
      ];
      const own = deployedStacks(env);
      expect(own.length).toBeGreaterThan(4);
      // The env's own deploys stay writable…
      expect(own.filter((n) => covers(stackDeny, "stack", `${n}/x`))).toEqual(
        []
      );
      // …the other env's don't.
      const theirs = deployedStacks(other(env)).filter((n) => !own.includes(n));
      expect(theirs.length).toBeGreaterThan(4);
      expect(
        theirs.filter((n) => !covers(stackDeny, "stack", `${n}/x`))
      ).toEqual([]);
      const iamDeny = list(statement(env, "DenyOtherEnvIam").Resource);
      for (const kind of ["role", "policy", "instance-profile"]) {
        expect(covers(iamDeny, kind, `portalai-${other(env)}-task-role`)).toBe(
          true
        );
        expect(covers(iamDeny, kind, `portalai-${env}-task-role`)).toBe(false);
      }
    }
  );

  /** The managed policies the env's app templates attach, as ARN tails. */
  const appAttachments = (env: Env) => {
    const files =
      env === "dev"
        ? ["backend.yml", "bastion.yml", "demo-toolpack.yml"]
        : ["backend.yml", "bastion.yml"];
    return files.flatMap((file) => {
      const res = resourcesOf(file);
      return Object.values(res)
        .filter((r) => r.Type === "AWS::IAM::Role")
        .flatMap((r) => (r.Properties.ManagedPolicyArns ?? []) as string[])
        .map((ref) => {
          if (ref.startsWith("arn:")) return ref.replace(/^arn:aws:iam::/, "");
          // A !Ref to a managed policy in the same template: its name.
          const name = res[ref]?.Properties.ManagedPolicyName as string;
          return `policy/${name.replace("${Environment}", env)}`;
        });
    });
  };

  it.each(ENVS)(
    "guard-%s allows attaching exactly what the app templates attach",
    (env) => {
      const st = statement(env, "DenyForeignAttach");
      expect(list(st.Action)).toEqual(["iam:AttachRolePolicy"]);
      const policyTail = (arn: string) =>
        arn.slice(arn.indexOf(":policy/") + 1);
      const allowed = list(st.Condition?.ArnNotEquals?.["iam:PolicyARN"]).map(
        policyTail
      );
      const attached = appAttachments(env).map((t) =>
        t.startsWith("policy/") ? t : policyTail(`:${t}`)
      );
      expect(attached.length).toBeGreaterThan(2);
      expect([...new Set(allowed)].sort()).toEqual(
        [...new Set(attached)].sort()
      );
    }
  );

  it.each(ENVS)("boundary-%s is scoped to its own env", (env) => {
    const resources = boundary(env)
      .Properties.PolicyDocument!.Statement.flatMap((st) => list(st.Resource))
      .filter((r) => r !== "*");
    expect(resources.length).toBeGreaterThan(2);
    const foreign = resources.filter(
      (r) =>
        r.includes(`portalai-${other(env)}-`) ||
        r.includes(`portalai/${other(env)}/`)
    );
    expect(foreign).toEqual([]);
    expect(resources.some((r) => r.includes(`portalai-${env}-uploads`))).toBe(
      true
    );
    expect(
      resources.some((r) => r.includes(`parameter/portalai/${env}/`))
    ).toBe(true);
  });

  /** An app-template resource reference, resolved for `env`. The SecretArn*
   *  parameters are GitHub secrets the repo can't read; every secret in the
   *  account is named portalai/<env>/… (checked live in the smoke), so they
   *  resolve there. */
  const resolveAppResource = (ref: unknown, env: Env): string | null => {
    if (Array.isArray(ref)) {
      // !If [Cond, value, AWS::NoValue]
      return resolveAppResource(ref[1], env);
    }
    const r = String(ref);
    const bucket = `arn:\${AWS::Partition}:s3:::portalai-${env}-uploads`;
    if (r === "UploadBucket.Arn") return bucket;
    if (r.startsWith("SecretArn"))
      return `arn:\${AWS::Partition}:secretsmanager:\${AWS::Region}:\${AWS::AccountId}:secret:portalai/${env}/${r}`;
    return r
      .replace("${UploadBucket.Arn}", bucket)
      .replace(/\$\{Environment\}/g, env)
      .replace("${EmailSendingDomain}", "mail.portalsai.io");
  };

  it.each(ENVS)(
    "boundary-%s allows every (action, resource) the app's own policies grant",
    (env) => {
      // Code review: names alone let a new bucket or secret slip past, and
      // the boundary would then deny it to the running task.
      const app = resourcesOf("backend.yml");
      const pairs = ["TaskManagedPolicy", "TaskExecutionManagedPolicy"]
        .flatMap((id) => app[id].Properties.PolicyDocument!.Statement)
        // #1184: a statement behind a condition (`!If [Cond, stmt, NoValue]`)
        // is granted when the condition holds, so the boundary covers it too.
        .flatMap((st) => (Array.isArray(st) ? [st[1] as typeof st] : [st]))
        .flatMap((st) =>
          list(st.Action).flatMap((action) =>
            (Array.isArray(st.Resource) ? st.Resource : [st.Resource])
              .map((ref) => resolveAppResource(ref, env))
              .filter((r): r is string => r !== null)
              .map((resource) => [action, resource] as const)
          )
        );
      expect(pairs.length).toBeGreaterThan(10);
      const statements = boundary(env).Properties.PolicyDocument!.Statement;
      const uncovered = pairs.filter(
        ([action, resource]) =>
          !statements.some(
            (st) =>
              list(st.Action).includes(action) &&
              list(st.Resource).some(
                (glob) => glob === "*" || globMatches(glob, resource)
              )
          )
      );
      expect(uncovered).toEqual([]);
    }
  );

  it("the account's secrets are all named portalai/<env>/ or rds!", () => {
    // The assumption resolveAppResource makes for the SecretArn* parameters,
    // pinned where the repo can see it: the deploy roles read only these.
    for (const env of ENVS) {
      const reads = deployStatements(env, "SecretsRead").flatMap((st) =>
        list(st.Resource)
      );
      expect(reads.length).toBeGreaterThan(0);
      expect(
        reads.filter(
          (r) =>
            !r.includes(`secret:portalai/${env}/`) && !r.includes("secret:rds!")
        )
      ).toEqual([]);
    }
  });

  it.each(ENVS)(
    "guard-%s denies the other env's secrets, its RDS secret by tag",
    (env) => {
      // Code review: rds!* named every env's RDS master secret.
      const plain = list(statement(env, "DenyOtherEnvSecrets").Resource);
      expect(
        plain.some((r) => r.includes(`secret:portalai/${other(env)}/`))
      ).toBe(true);
      expect(plain.some((r) => r.includes(`portalai/${env}/`))).toBe(false);
      const rds = statement(env, "DenyOtherEnvRdsSecret");
      expect(list(rds.Resource).some((r) => r.endsWith("secret:rds!*"))).toBe(
        true
      );
      expect(
        rds.Condition?.StringLike?.[
          "aws:ResourceTag/aws:rds:primaryDBInstanceArn"
        ]
      ).toBe(`arn:*:rds:*:*:db:portalai-${other(env)}`);
      // The boundary allows rds!* only with its own database's tag.
      const allow = boundary(env).Properties.PolicyDocument!.Statement.filter(
        (st) => list(st.Resource).some((r) => r.includes("secret:rds!"))
      );
      expect(allow).toHaveLength(1);
      expect(
        allow[0].Condition?.StringLike?.[
          "aws:ResourceTag/aws:rds:primaryDBInstanceArn"
        ]
      ).toBe(`arn:*:rds:*:*:db:portalai-${env}`);
    }
  );

  it("every template conditions resource tags on the global aws:ResourceTag key", () => {
    // The live smoke (#1191) proved the IAM policy simulator ignores the
    // service-specific secretsmanager:ResourceTag/… form, so a condition
    // written that way can't be verified by simulation. Secrets Manager
    // supports the global key, which the simulator evaluates; every template
    // uses it (the guards, the boundaries and the operator read roles).
    const dir = path.join(ROOT, "infra/cloudformation");
    const templates = fs.readdirSync(dir).filter((f) => f.endsWith(".yml"));
    expect(templates.length).toBeGreaterThan(10);
    const serviceSpecific = templates.filter((f) =>
      /\b(?!aws:)[a-z0-9-]+:ResourceTag\//.test(
        fs.readFileSync(path.join(dir, f), "utf8")
      )
    );
    expect(serviceSpecific).toEqual([]);
    const rdsUses = (f: string) =>
      (
        fs
          .readFileSync(path.join(dir, f), "utf8")
          .match(/aws:ResourceTag\/aws:rds:primaryDBInstanceArn/g) ?? []
      ).length;
    expect([rdsUses("iam-deploy-roles.yml"), rdsUses("iam.yml")]).toEqual([
      4, 2,
    ]);
  });

  // Slice 2 sets the boundary on existing app roles, which CloudFormation
  // does with iam:PutRolePermissionsBoundary; no deploy grant allowed it.
  it.each(ENVS)(
    "the %s deploy role may set only its own boundary, on its own roles",
    (env) => {
      const setter = policyNamed(`github-oidc-deploy-boundary-setter-${env}`);
      expect(setter.Properties.Roles).toEqual([`github-cicd-deploy-${env}`]);
      const statements = setter.Properties.PolicyDocument!.Statement;
      expect(statements).toHaveLength(1);
      const [st] = statements;
      expect(st.Effect).toBe("Allow");
      // Put only. Slice 2a also allowed removal, so a failed update that
      // first set a boundary could roll back; every role carries one now,
      // and slice 3's DenyBoundaryRemoval refuses removal outright.
      expect(list(st.Action)).toEqual(["iam:PutRolePermissionsBoundary"]);
      const roles = list(st.Resource);
      expect(covers(roles, "role", `portalai-${env}-task-role`)).toBe(true);
      expect(covers(roles, "role", `portalai-${other(env)}-task-role`)).toBe(
        false
      );
      // The pattern also matches the env's operator roles; the guard denies
      // boundary changes there (and on the other env), so they stay out.
      for (const sid of ["DenyGoverningIam", "DenyOtherEnvIam"]) {
        const denied = list(statement(env, sid).Action);
        expect([
          sid,
          denied.includes("iam:PutRolePermissionsBoundary"),
        ]).toEqual([sid, true]);
        expect([
          sid,
          denied.includes("iam:DeleteRolePermissionsBoundary"),
        ]).toEqual([sid, true]);
      }
      // Only with this env's boundary: a condition naming its ARN.
      expect(
        (st.Condition?.StringEquals?.["iam:PermissionsBoundary"] as unknown) ??
          null
      ).toBe(`AppBoundary${env === "dev" ? "Dev" : "Prod"}`);
      // demo-toolpack's auto-named role is dev's.
      expect(
        covers(roles, "role", "portalai-demo-toolpack-FunctionRole-x")
      ).toBe(env === "dev");
    }
  );

  // Spec 7 (slice 3): every write that shapes a role's permissions needs
  // the env's own boundary. iam:PermissionsBoundary is the boundary being
  // set (CreateRole, PutRolePermissionsBoundary) or the role's current one
  // (PutRolePolicy, AttachRolePolicy); a role with none fails the check.
  it.each(ENVS)(
    "guard-%s denies role writes without its env's boundary",
    (env) => {
      const st = statement(env, "DenyUnboundedRoleWrites");
      expect(st.Effect).toBe("Deny");
      expect(list(st.Action).sort()).toEqual([
        "iam:AttachRolePolicy",
        "iam:CreateRole",
        "iam:PutRolePermissionsBoundary",
        "iam:PutRolePolicy",
      ]);
      expect(list(st.Resource)).toEqual([
        "arn:${AWS::Partition}:iam::${AWS::AccountId}:role/*",
      ]);
      expect(st.Condition).toEqual({
        StringNotEquals: {
          "iam:PermissionsBoundary": `AppBoundary${env === "dev" ? "Dev" : "Prod"}`,
        },
      });
      // It replaces slice 2a's CreateRole-only statement.
      expect(
        guard(env).Properties.PolicyDocument!.Statement.some(
          (s) => s.Sid === "DenyUnboundedCreate"
        )
      ).toBe(false);
    }
  );

  it.each(ENVS)("guard-%s denies removing any role's boundary", (env) => {
    const st = statement(env, "DenyBoundaryRemoval");
    expect(st.Effect).toBe("Deny");
    expect(list(st.Action)).toEqual(["iam:DeleteRolePermissionsBoundary"]);
    expect(list(st.Resource)).toEqual([
      "arn:${AWS::Partition}:iam::${AWS::AccountId}:role/*",
    ]);
    expect(st.Condition).toBeUndefined();
  });

  // Counts only the policies these templates attach by `Roles:`. A policy
  // attached in the console or by another stack isn't visible here, so each
  // apply's verify step also checks the live count
  // (aws iam list-attached-role-policies).
  it("no deploy role holds more than IAM's ten managed policies", () => {
    for (const env of ENVS) {
      const attached = ACCOUNT_IAM_TEMPLATES.flatMap((file) =>
        Object.values(resourcesOf(file))
      ).filter(
        (r) =>
          r.Type === "AWS::IAM::ManagedPolicy" &&
          (r.Properties.Roles ?? []).includes(`github-cicd-deploy-${env}`)
      );
      expect([env, attached.length <= 10]).toEqual([env, true]);
    }
  });

  it.each(ENVS)("guard-%s denies every trust change", (env) => {
    // Code review: a boundary caps what a role does, never who assumes it.
    const st = statement(env, "DenyTrustChanges");
    expect(list(st.Action)).toEqual(["iam:UpdateAssumeRolePolicy"]);
    expect(st.Resource).toBe("*");
  });

  it("boundaries never grant parameter reads beyond their env", () => {
    // AmazonSSMManagedInstanceCore allows ssm:GetParameter(s) on *; copied
    // whole into a boundary it would undo the per-env parameter scoping.
    for (const env of ENVS) {
      const wide = boundary(env)
        .Properties.PolicyDocument!.Statement.filter((st) =>
          list(st.Resource).includes("*")
        )
        .flatMap((st) => list(st.Action))
        .filter((a) => /^(ssm:GetParameter|secretsmanager:|s3:)/.test(a));
      expect([env, wide]).toEqual([env, []]);
    }
  });

  it("publishes each boundary's ARN for the deploy workflows", () => {
    const outputs = (
      parseDocument(
        fs.readFileSync(
          path.join(ROOT, "infra/cloudformation/iam-deploy-roles.yml"),
          "utf8"
        ),
        { logLevel: "silent" }
      ).toJS() as { Outputs?: Record<string, unknown> }
    ).Outputs;
    expect(Object.keys(outputs ?? {}).sort()).toEqual([
      "AppBoundaryDevArn",
      "AppBoundaryProdArn",
    ]);
  });

  it.each(ENVS)(
    "the %s deploy policies grant no IAM write on every resource",
    (env) => {
      // Code review: a write on "*" reaches the guards and boundaries too,
      // which the ARN-pattern check below can't see.
      const writes = new Set(list(statement(env, "DenyGoverningIam").Action));
      const onEverything = DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
        Object.values(resourcesOf(file))
          .filter(
            (r) =>
              r.Type === "AWS::IAM::ManagedPolicy" &&
              (r.Properties.Roles ?? []).includes(`github-cicd-deploy-${env}`)
          )
          .flatMap((r) => r.Properties.PolicyDocument!.Statement)
          .filter(
            (st) => st.Effect === "Allow" && list(st.Resource).includes("*")
          )
          .flatMap((st) => list(st.Action).filter((a) => writes.has(a)))
      );
      expect(onEverything).toEqual([]);
    }
  );

  it("no deploy-role grant reaches the guards or boundaries", () => {
    const grants = DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
      [
        ...fs
          .readFileSync(path.join(ROOT, "infra/cloudformation", file), "utf8")
          .matchAll(/:(role|policy)\/([^"\s]+)/g),
      ].map((m) => [m[1], m[2]] as const)
    );
    expect(grants.length).toBeGreaterThan(0);
    const names = ENVS.flatMap((env) => [
      ["policy", `github-oidc-deploy-guard-${env}`],
      ["policy", `github-oidc-deploy-app-boundary-${env}`],
      ["role", `github-cicd-deploy-${env}`],
    ]);
    const reached = names.filter(([kind, name]) =>
      grants.some(([k, glob]) => k === kind && globMatches(glob, name))
    );
    expect(reached).toEqual([]);
  });
  // Slice 2b, spec 10: every role an app template creates carries its env's
  // boundary, so no deploy can give one more than the boundary allows. The
  // template names the boundary itself: the deploy roles can't read
  // github-oidc-deploy-roles (#1165 keeps it out of every deploy grant), so
  // a workflow couldn't pass its output, and a parameter could be passed
  // wrong.
  const APP_TEMPLATES = fs
    .readdirSync(path.join(ROOT, "infra/cloudformation"))
    .filter((f) => f.endsWith(".yml") && !f.startsWith("iam"));
  const BOUNDARY_ARN =
    "arn:${AWS::Partition}:iam::${AWS::AccountId}:policy/github-oidc-deploy-app-boundary-";

  it("every app-template role sets its env's boundary", () => {
    const roles = APP_TEMPLATES.flatMap((file) =>
      Object.entries(resourcesOf(file))
        .filter(([, r]) => r.Type === "AWS::IAM::Role")
        .map(([id, r]) => [file, id, r.Properties.PermissionsBoundary] as const)
    );
    // backend's two roles, the bastion's and demo-toolpack's.
    expect(roles.length).toBeGreaterThanOrEqual(4);
    const wrong = roles.filter(([file, , b]) => {
      // demo-toolpack is dev's only (its role is named portalai-demo-
      // toolpack-*, under dev's boundary setter); the rest take the stack's
      // Environment.
      const env = file === "demo-toolpack.yml" ? "dev" : "${Environment}";
      return b !== `${BOUNDARY_ARN}${env}`;
    });
    expect(wrong).toEqual([]);
  });

  it("the boundary the app templates name is the one iam-deploy-roles.yml defines", () => {
    // A rename on either side would set a boundary that doesn't exist, and
    // the deploy would fail.
    for (const env of ENVS)
      expect(boundary(env).Properties.ManagedPolicyName).toBe(
        `github-oidc-deploy-app-boundary-${env}`
      );
    // Environment can only be dev or prod, so ${Environment} resolves to one
    // of the two.
    for (const file of ["backend.yml", "bastion.yml"]) {
      const tpl = parseDocument(
        fs.readFileSync(path.join(ROOT, "infra/cloudformation", file), "utf8"),
        { logLevel: "silent" }
      ).toJS() as {
        Parameters: Record<string, { AllowedValues?: string[] }>;
      };
      expect([file, tpl.Parameters.Environment.AllowedValues]).toEqual([
        file,
        ["dev", "prod"],
      ]);
    }
  });

  // Spec 11: demo-toolpack hardcodes dev's boundary, so only the dev
  // workflow may deploy it.
  it("only deploy-dev.yml deploys demo-toolpack.yml", () => {
    const dir = path.join(ROOT, ".github/workflows");
    const deployers = fs
      .readdirSync(dir)
      .filter((f) =>
        fs
          .readFileSync(path.join(dir, f), "utf8")
          .includes("infra/cloudformation/demo-toolpack.yml")
      );
    expect(deployers).toEqual(["deploy-dev.yml"]);
  });
});

// #1167: the operator CLIs' one-off tasks (runApiTask) launch tagged
// Project/Env, which ECS allows only with ecs:TagResource on the task. Each
// write role gets it for its own env's tasks, at launch only.
describe("operator one-off task tagging (#1167)", () => {
  const ENVS = ["dev", "prod"] as const;
  const cap = (env: string) => (env === "dev" ? "Dev" : "Prod");
  const tagging = (env: string) =>
    loadIam("iam-tagging.yml").Resources[`${cap(env)}OperatorTaggingPolicy`];

  it.each(ENVS)(
    "the %s tagging policy allows tagging its own tasks at launch only",
    (env) => {
      const policy = tagging(env);
      expect(policy?.Type).toBe("AWS::IAM::ManagedPolicy");
      expect(policy.Properties.ManagedPolicyName).toBe(
        `portalai-${env}-operator-tagging`
      );
      // Attached from iam.yml (below), never by Roles: here. The write roles
      // declare ManagedPolicyArns, so portalai-iam owns their attachments.
      expect(policy.Properties.Roles).toBeUndefined();
      expect(policy.Properties.PolicyDocument.Statement).toEqual([
        {
          Sid: "TagOneOffTasksAtLaunch",
          Effect: "Allow",
          Action: ["ecs:TagResource"],
          Resource: [
            `arn:\${AWS::Partition}:ecs:\${AWS::Region}:\${AWS::AccountId}:task/portalai-${env}/*`,
          ],
          Condition: { StringEquals: { "ecs:CreateAction": "RunTask" } },
        },
      ]);
    }
  );

  it.each(ENVS)(
    "the %s operator write role lists its own env's tagging policy only",
    (env) => {
      const role = loadIam().Resources[
        `${cap(env)}OperatorWriteRole`
      ] as unknown as {
        Properties: { ManagedPolicyArns: unknown[] };
      };
      // !ImportValue, so CloudFormation orders the applies and won't
      // delete a policy a role still lists (code review, PR #1197).
      const arns = role.Properties.ManagedPolicyArns.map(String);
      const exported = (e: string) => `portalai-${e}-operator-tagging-arn`;
      expect(arns).toContain(exported(env));
      expect(arns).not.toContain(exported(env === "dev" ? "prod" : "dev"));
      const outputs = (
        loadIam("iam-tagging.yml") as unknown as {
          Outputs: Record<string, { Value: unknown; Export: { Name: string } }>;
        }
      ).Outputs;
      const output = Object.values(outputs).find(
        (o) => o.Export.Name === exported(env)
      );
      expect(output?.Value).toBe(`${cap(env)}OperatorTaggingPolicy`);
    }
  );
});

// #1198: uploads are transient. The app deletes an upload's object on commit
// and sweeps uncommitted uploads after 24 h; the bucket is versioned, so each
// of those deletes only adds a delete marker. The lifecycle rule is what
// actually removes the bytes, and what catches a delete that never ran.
describe("upload bucket lifecycle (#1198)", () => {
  type Rule = {
    Status?: string;
    ExpirationInDays?: number;
    ExpiredObjectDeleteMarker?: boolean;
    NoncurrentVersionExpiration?: { NoncurrentDays?: number };
    AbortIncompleteMultipartUpload?: { DaysAfterInitiation?: number };
  };
  const bucket = () =>
    (
      loadTemplate() as unknown as {
        Resources: Record<
          string,
          {
            Properties: {
              VersioningConfiguration?: { Status: string };
              LifecycleConfiguration?: { Rules: Rule[] };
            };
          }
        >;
      }
    ).Resources.UploadBucket.Properties;
  // The current-object expiry must outlast the app's own stale sweep, read
  // from the API source so raising STALE_UPLOAD_MS fails here rather than
  // letting the rule expire files under live sessions.
  const SWEEP_STALENESS_DAYS = (() => {
    const src = fs.readFileSync(
      path.join(ROOT, "apps/api/src/services/file-upload-session.service.ts"),
      "utf8"
    );
    const m = /export const STALE_UPLOAD_MS = ([\d\s*]+);/.exec(src);
    if (!m) throw new Error("STALE_UPLOAD_MS not found");
    const ms = m[1]!
      .split("*")
      .map((n) => Number(n.trim()))
      .reduce((a, b) => a * b, 1);
    return ms / (24 * 60 * 60 * 1000);
  })();

  // Two rules: S3 refuses ExpiredObjectDeleteMarker in the same Expiration
  // as a day count, so the marker clean-up is a rule of its own.
  const rules = () => bucket().LifecycleConfiguration?.Rules ?? [];
  const expiring = () => rules().find((r) => r.ExpirationInDays !== undefined);
  const markers = () => rules().find((r) => r.ExpiredObjectDeleteMarker);

  it("keeps versioning, with two enabled rules", () => {
    expect(bucket().VersioningConfiguration?.Status).toBe("Enabled");
    expect(rules()).toHaveLength(2);
    expect(rules().every((r) => r.Status === "Enabled")).toBe(true);
  });

  it("removes deleted uploads within a day, and every upload within a week", () => {
    const rule = expiring();
    expect(rule?.NoncurrentVersionExpiration?.NoncurrentDays).toBe(1);
    expect(rule?.ExpirationInDays).toBe(7);
    expect(rule!.ExpirationInDays!).toBeGreaterThan(SWEEP_STALENESS_DAYS);
    expect(rule?.AbortIncompleteMultipartUpload?.DaysAfterInitiation).toBe(1);
  });

  it("clears leftover delete markers in a rule of their own", () => {
    const rule = markers();
    expect(rule?.ExpiredObjectDeleteMarker).toBe(true);
    expect(rule?.ExpirationInDays).toBeUndefined();
  });
});

// #1202: S3 server access logs for the upload bucket. The log bucket enforces
// bucket-owner ownership (no ACLs), so S3's logging service can deliver only
// through a bucket policy; without one no log was ever written. Logs are kept
// 90 days.
describe("upload access logs (#1202)", () => {
  type Statement = {
    Effect: string;
    Principal?: { Service?: string };
    Action: string | string[];
    Resource: unknown;
    Condition?: Record<string, Record<string, unknown>>;
  };
  const resources = () =>
    (
      loadTemplate() as unknown as {
        Resources: Record<
          string,
          { Type: string; Properties: Record<string, unknown> }
        >;
      }
    ).Resources;
  const logBucket = () =>
    resources().UploadAccessLogsBucket.Properties as {
      LoggingConfiguration?: unknown;
      LifecycleConfiguration?: {
        Rules: Array<{
          Status?: string;
          ExpirationInDays?: number;
          ExpiredObjectDeleteMarker?: boolean;
          NoncurrentVersionExpiration?: { NoncurrentDays?: number };
          AbortIncompleteMultipartUpload?: { DaysAfterInitiation?: number };
        }>;
      };
    };

  it("lets only S3's logging service write, for this env's upload bucket", () => {
    const policy = resources().UploadAccessLogsBucketPolicy;
    expect(policy?.Type).toBe("AWS::S3::BucketPolicy");
    const doc = policy.Properties.PolicyDocument as { Statement: Statement[] };
    expect(doc.Statement).toHaveLength(1);
    const [st] = doc.Statement;
    expect(st!.Effect).toBe("Allow");
    expect(st!.Principal).toEqual({ Service: "logging.s3.amazonaws.com" });
    expect(st!.Action).toEqual("s3:PutObject");
    expect(JSON.stringify(st!.Resource)).toContain("s3-access/*");
    // The resource itself, not a spelled-out name: a renamed bucket would
    // otherwise stop delivery silently (code review, PR #1204).
    expect(st!.Condition?.ArnLike?.["aws:SourceArn"]).toBe("UploadBucket.Arn");
    expect(st!.Condition?.StringEquals?.["aws:SourceAccount"]).toBe(
      "AWS::AccountId"
    );
  });

  it("keeps access logs 90 days, and no longer logs the log bucket into itself", () => {
    const rules = logBucket().LifecycleConfiguration?.Rules ?? [];
    expect(rules).toHaveLength(2);
    expect(rules.every((r) => r.Status === "Enabled")).toBe(true);
    const expiring = rules.find((r) => r.ExpirationInDays !== undefined);
    expect(expiring?.ExpirationInDays).toBe(90);
    expect(expiring?.NoncurrentVersionExpiration?.NoncurrentDays).toBe(1);
    expect(expiring?.AbortIncompleteMultipartUpload?.DaysAfterInitiation).toBe(
      1
    );
    expect(rules.find((r) => r.ExpiredObjectDeleteMarker)).toBeDefined();
    expect(logBucket().LoggingConfiguration).toBeUndefined();
  });
});

// #1202: a failed update that created a bucket policy rolls back by deleting
// it; without s3:DeleteBucketPolicy that rollback is refused and the stack
// sticks in UPDATE_ROLLBACK_FAILED. Applied before the upload access-log
// bucket policy ships.
describe("deploy roles may delete their stack buckets' policies (#1202)", () => {
  const OWN_BUCKETS = {
    dev: [
      "arn:aws:s3:::portalai-dev-*",
      "arn:aws:s3:::app-dev.portalsai.io",
      "arn:aws:s3:::app-dev.portalsai.io-access-logs",
      "arn:aws:s3:::site-dev.portalsai.io",
      "arn:aws:s3:::site-dev.portalsai.io-access-logs",
    ],
    prod: [
      "arn:aws:s3:::portalai-prod-*",
      "arn:aws:s3:::app.portalsai.io",
      "arn:aws:s3:::app.portalsai.io-access-logs",
      "arn:aws:s3:::www.portalsai.io",
      "arn:aws:s3:::www.portalsai.io-access-logs",
    ],
  } as const;
  it.each(["dev", "prod"])(
    "the %s deploy role's S3StackBuckets holds s3:DeleteBucketPolicy",
    (env) => {
      const st = DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
        Object.values(loadIam(file).Resources)
      )
        .filter(
          (r) =>
            r.Properties.ManagedPolicyName === `portalai-deploy-${env}-infra`
        )
        .flatMap((r) => r.Properties.PolicyDocument.Statement)
        .find((s) => s.Sid === "S3StackBuckets");
      expect(st?.Action).toContain("s3:DeleteBucketPolicy");
      // Code review (PR #1205): the grant is only as narrow as the
      // statement's resources, so pin them to this env's own buckets.
      expect([...(st!.Resource as string[])].sort()).toEqual(
        [...OWN_BUCKETS[env as "dev" | "prod"]].sort()
      );
    }
  );
});

// #1339: #1285 gave the frontend stack a second CloudFront response-headers
// policy, and every Deploy Dev failed AccessDenied on it: since #397 the
// deploy roles could only read distributions and invalidate them. Their
// CloudFront grant lives in its own policy (the infra policy is at IAM's
// 6144-character limit), and its writes name the env's own resources by id.
describe("deploy roles manage their stacks' CloudFront resources (#1339)", () => {
  type Stmt = {
    Sid?: string;
    Action: string | string[];
    Resource: string | string[];
    Condition?: Record<string, Record<string, string>>;
  };
  const policyOf = (env: string) =>
    DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
      Object.entries(loadIam(file).Resources).map(([id, r]) => ({
        file,
        id,
        r,
      }))
    ).filter(
      ({ r }) =>
        r.Properties.ManagedPolicyName === `portalai-deploy-${env}-cloudfront`
    );
  const statements = (env: string): Stmt[] =>
    policyOf(env)
      .flatMap(({ r }) => r.Properties.PolicyDocument.Statement)
      .map((s) => ({
        Sid: s.Sid,
        Action: s.Action ?? [],
        Resource: s.Resource as string | string[],
        Condition: s.Condition,
      }));
  const asList = (v: string | string[]) => (Array.isArray(v) ? v : [v]);

  it.each(["dev", "prod"])(
    "the %s policy is attached to its own deploy role and retained",
    (env) => {
      expect(
        policyOf(env).map(({ file, r }) => ({
          file,
          roles: r.Properties.Roles,
          deletion: r.DeletionPolicy,
          replace: r.UpdateReplacePolicy,
        }))
      ).toEqual([
        {
          file: "iam-deploy-infra.yml",
          roles: [`github-cicd-deploy-${env}`],
          deletion: "Retain",
          replace: "Retain",
        },
      ]);
    }
  );

  it.each(["dev", "prod"])(
    "the %s role may create, read, update and delete response-headers policies",
    (env) => {
      const actions = statements(env).flatMap((s) => asList(s.Action));
      // The three calls CloudTrail showed denied, plus the update and delete
      // a later stack change or rollback makes.
      for (const a of [
        "cloudfront:CreateResponseHeadersPolicy",
        "cloudfront:GetResponseHeadersPolicy",
        "cloudfront:UpdateResponseHeadersPolicy",
        "cloudfront:DeleteResponseHeadersPolicy",
        "cloudfront:GetOriginAccessControl",
        "cloudfront:UpdateDistribution",
      ]) {
        expect(actions).toContain(a);
      }
      // Named actions only: a wildcard would reach functions, key groups and
      // every other CloudFront write.
      expect(actions.filter((a) => a.includes("*"))).toEqual([]);
    }
  );

  // Security review (PR #1340): the tagging grant (iam-tagging.yml) lets a
  // deploy role set any Env/Project value on any distribution, so a tag
  // condition on these writes let it retag prod's distribution, or one that
  // isn't ours, and repoint its origin. Writes name their resources by id.
  const OWN_RESOURCES = {
    dev: [
      "distribution/E58QYQP1YHRY9", // app-dev.portalsai.io
      "distribution/E2P2V12MCV2944", // site-dev.portalsai.io
      "response-headers-policy/1de7f971-983d-4bde-9f24-c6dac73df0f7",
      "response-headers-policy/8b5fcf6f-aa3c-4988-b7d5-101b0f3549f6",
      // portalai-dev-chart-sandbox-headers, created by the first dev deploy
      // after #1339.
      "response-headers-policy/5077f0bf-58da-42da-af26-993b003f8cec",
    ],
    prod: [
      "distribution/E1VBJTH2XIDEAA", // app.portalsai.io
      "distribution/E8L1ZMHS5OIPS", // www.portalsai.io
      "response-headers-policy/8b80d573-85ae-44a6-819c-71bc1c778673",
      "response-headers-policy/aa3a4373-b59f-4cba-be78-a6fcde62c2a5",
      // portalai-prod-chart-sandbox-headers, created by v1.8.0's deploy (#1507).
      "response-headers-policy/96025805-ded4-49d1-b395-c9a5b3fc00b8",
    ],
  } as const;
  const WRITES = [
    "cloudfront:UpdateDistribution",
    "cloudfront:UpdateResponseHeadersPolicy",
  ];

  it.each(["dev", "prod"])(
    "the %s role updates only its own distributions and headers policies, by id",
    (env) => {
      const writes = statements(env).filter((s) =>
        asList(s.Action).some((a) => WRITES.includes(a))
      );
      expect(writes).toHaveLength(1);
      expect([...asList(writes[0].Action)].sort()).toEqual([...WRITES].sort());
      // Never conditioned on a tag the role itself can rewrite.
      expect(writes[0].Condition).toBeUndefined();
      const prefix = "arn:${AWS::Partition}:cloudfront::${AWS::AccountId}:";
      expect(
        asList(writes[0].Resource).map((r) => r.replace(prefix, ""))
      ).toEqual(OWN_RESOURCES[env as "dev" | "prod"]);
    }
  );

  it("no statement grants a distribution or a named headers policy to both roles", () => {
    const named = (env: string) =>
      statements(env)
        .flatMap((s) => asList(s.Resource))
        .filter((r) =>
          /:(distribution|response-headers-policy)\/[^*]+$/.test(r)
        );
    const dev = new Set(named("dev"));
    expect(named("prod").filter((r) => dev.has(r))).toEqual([]);
    // And no wildcard distribution grant at all.
    for (const env of ["dev", "prod"]) {
      expect(
        statements(env)
          .flatMap((s) => asList(s.Resource))
          .filter((r) => r.includes(":distribution/*"))
      ).toEqual([]);
    }
  });

  // A tripwire, not a coverage proof: the roles may manage response-headers
  // policies and update distributions, and only read origin access controls.
  // Writes to the other types (the site stack's Function) aren't granted, so a
  // change to one fails its deploy the way #1339 did. A new type fails here
  // first, so its grant is decided before the deploy that adds it.
  it("knows every CloudFront resource type the stacks declare", () => {
    const dir = path.join(ROOT, "infra/cloudformation");
    const types = new Set(
      fs
        .readdirSync(dir)
        .filter((f) => f.endsWith(".yml") && !f.startsWith("iam"))
        .flatMap((f) =>
          Object.values(loadIam(f).Resources ?? {}).map((r) => r.Type)
        )
        .filter((t) => /^AWS::CloudFront::/.test(t))
    );
    expect([...types].sort()).toEqual([
      "AWS::CloudFront::Distribution",
      "AWS::CloudFront::Function",
      "AWS::CloudFront::OriginAccessControl",
      "AWS::CloudFront::ResponseHeadersPolicy",
    ]);
  });
});

// #1206: the parity checks above read the account IAM templates through
// DEPLOY_GRANT_TEMPLATES / ACCOUNT_IAM_TEMPLATES, and the guard's account-stack
// deny through each template's Metadata.StackName. A new companion template
// that isn't listed would escape all of them, so the lists must be complete.
describe("account IAM templates (#1206)", () => {
  // The infra policies were imported from portalai-iam into
  // portalai-iam-deploy-infra with their names and attachments intact; only
  // Retain let portalai-iam release them without deleting them, and an
  // import requires it.
  it.each(["dev", "prod"])(
    "the %s deploy role's infra policy is retained in iam-deploy-infra.yml",
    (env) => {
      const found = DEPLOY_GRANT_TEMPLATES.flatMap((file) =>
        Object.entries(loadIam(file).Resources)
          .filter(
            ([, r]) =>
              r.Properties.ManagedPolicyName === `portalai-deploy-${env}-infra`
          )
          .map(([id, r]) => ({
            file,
            id,
            roles: r.Properties.Roles,
            deletion: r.DeletionPolicy,
            replace: r.UpdateReplacePolicy,
          }))
      );
      expect(found).toEqual([
        {
          file: "iam-deploy-infra.yml",
          id: `Deploy${env === "dev" ? "Dev" : "Prod"}InfraPolicy`,
          roles: [`github-cicd-deploy-${env}`],
          deletion: "Retain",
          replace: "Retain",
        },
      ]);
    }
  );

  it("lists every iam*.yml template", () => {
    const onDisk = fs
      .readdirSync(path.join(ROOT, "infra/cloudformation"))
      .filter((f) => /^iam.*\.yml$/.test(f))
      .sort();
    expect([...ACCOUNT_IAM_TEMPLATES].sort()).toEqual(onDisk);
  });

  // Adversarial walk: the glob above only sees iam*.yml, so a deploy-role
  // grant in a template named otherwise escaped every guard check. Find the
  // attaching templates by content instead.
  it("keeps every template that attaches a policy to a deploy role in the lists", () => {
    const dir = path.join(ROOT, "infra/cloudformation");
    const attaching = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".yml"))
      .filter((f) =>
        Object.values(loadIam(f).Resources ?? {}).some(
          (r) =>
            /^AWS::IAM::(ManagedPolicy|Policy)$/.test(r.Type) &&
            JSON.stringify(r.Properties?.Roles ?? []).includes(
              "github-cicd-deploy-"
            )
        )
      );
    expect(attaching.length).toBeGreaterThan(0);
    expect(attaching.filter((f) => !ACCOUNT_IAM_TEMPLATES.includes(f))).toEqual(
      []
    );
  });

  it("names each deploy-grant template's stack under portalai-iam", () => {
    for (const file of DEPLOY_GRANT_TEMPLATES) {
      expect([file, stackNameOf(file)]).toEqual([
        file,
        expect.stringMatching(/^portalai-iam(-|$)/),
      ]);
    }
  });
});

// #1203 (after #1202): every bucket that logs needs its log bucket to admit
// S3's logging service, or nothing is ever delivered (all four web log
// buckets and both upload log buckets sat empty). A guard over every
// template, so a new logging bucket can't repeat it.
describe("every S3 access-log destination can receive and expires its logs (#1203)", () => {
  type Res = { Type: string; Properties: Record<string, unknown> };
  const templates = fs
    .readdirSync(path.join(ROOT, "infra/cloudformation"))
    // Both extensions, so a .yaml template can't escape the guard (code
    // review, PR #1208).
    .filter((f) => /\.ya?ml$/.test(f));
  const load = (file: string) =>
    (
      parseDocument(
        fs.readFileSync(path.join(ROOT, "infra/cloudformation", file), "utf8"),
        { logLevel: "silent" }
      ).toJS({ maxAliasCount: -1 }) as { Resources?: Record<string, Res> }
    ).Resources ?? {};
  const pairs = templates.flatMap((file) => {
    const res = load(file);
    return Object.entries(res)
      .filter(([, r]) => r.Type === "AWS::S3::Bucket")
      .flatMap(([id, r]) => {
        const lc = r.Properties.LoggingConfiguration as
          | { DestinationBucketName?: string; LogFilePrefix?: string }
          | undefined;
        return lc
          ? [
              {
                file,
                source: id,
                dest: lc.DestinationBucketName,
                prefix: lc.LogFilePrefix ?? "",
                res,
              },
            ]
          : [];
      });
  });

  it("finds the logging buckets (upload, frontend, site)", () => {
    expect(pairs.map((p) => `${p.file}#${p.source}`).sort()).toEqual([
      "backend.yml#UploadBucket",
      "frontend.yml#FrontendBucket",
      "site.yml#SiteBucket",
    ]);
  });

  it.each(templates)("%s: no bucket logs into itself", (file) => {
    // No destination means the bucket itself, and naming itself is the
    // same loop (code review, PR #1208).
    const selfLogging = pairs.filter(
      (p) => p.file === file && (p.dest === undefined || p.dest === p.source)
    );
    expect(selfLogging.map((p) => p.source)).toEqual([]);
  });

  it("each destination has a logging-service policy scoped to its source bucket", () => {
    const missing = pairs.flatMap(({ file, source, dest, prefix, res }) => {
      const policy = Object.values(res).find(
        (r) =>
          r.Type === "AWS::S3::BucketPolicy" && r.Properties.Bucket === dest
      );
      const st = (
        policy?.Properties.PolicyDocument as
          | {
              Statement: Array<{
                Effect: string;
                Principal?: { Service?: string };
                Action: unknown;
                Resource: unknown;
                Condition?: Record<string, Record<string, unknown>>;
              }>;
            }
          | undefined
      )?.Statement.find(
        (s) => s.Principal?.Service === "logging.s3.amazonaws.com"
      );
      const ok =
        st !== undefined &&
        st.Effect === "Allow" &&
        st.Action === "s3:PutObject" &&
        // The source's own prefix, or S3 can't deliver (code review, PR #1208).
        prefix !== "" &&
        JSON.stringify(st.Resource).includes(`/${prefix}*`) &&
        st.Condition?.ArnLike?.["aws:SourceArn"] === `${source}.Arn` &&
        st.Condition?.StringEquals?.["aws:SourceAccount"] === "AWS::AccountId";
      return ok ? [] : [`${file}#${dest}`];
    });
    expect(missing).toEqual([]);
  });

  it("each destination keeps its logs 90 days", () => {
    const wrong = pairs.flatMap(({ file, dest, res }) => {
      const rules =
        (
          res[dest!]?.Properties.LifecycleConfiguration as
            | {
                Rules: Array<{
                  Status?: string;
                  ExpirationInDays?: number;
                  ExpiredObjectDeleteMarker?: boolean;
                  NoncurrentVersionExpiration?: { NoncurrentDays?: number };
                }>;
              }
            | undefined
        )?.Rules ?? [];
      const expiring = rules.find((r) => r.ExpirationInDays !== undefined);
      const ok =
        expiring?.ExpirationInDays === 90 &&
        expiring.NoncurrentVersionExpiration?.NoncurrentDays === 1 &&
        rules.some((r) => r.ExpiredObjectDeleteMarker) &&
        rules.every((r) => r.Status === "Enabled");
      return ok ? [] : [`${file}#${dest}`];
    });
    expect(wrong).toEqual([]);
  });
});

// #1163: egress is declared, not AWS's allow-all default. The API task keeps
// HTTPS/HTTP out plus the database and cache by security group; the bastion
// keeps SSM and the database. Every other security group either declares
// egress or is exempt here with a reason, so a new one can't inherit
// allow-all unnoticed.
describe("security-group egress is declared (#1163)", () => {
  type Rule = Record<string, unknown>;
  type Sg = {
    Type: string;
    Properties: { SecurityGroupEgress?: Rule[] } & Record<string, unknown>;
  };
  const templates = fs
    .readdirSync(path.join(ROOT, "infra/cloudformation"))
    .filter((f) => /\.ya?ml$/.test(f));
  const load = (file: string) =>
    (
      parseDocument(
        fs.readFileSync(path.join(ROOT, "infra/cloudformation", file), "utf8"),
        { logLevel: "silent" }
      ).toJS({ maxAliasCount: -1 }) as { Resources?: Record<string, Sg> }
    ).Resources ?? {};
  /** A rule as (protocol, from, to, destination), the destination named by
   *  its CIDR or by the export a security-group import names. */
  const shape = (r: Rule) => {
    const port = (v: unknown) =>
      typeof v === "number"
        ? v
        : JSON.stringify(v).includes("RedisTlsPort")
          ? "redis-port"
          : v;
    const dest =
      (r.CidrIp as string | undefined) ??
      JSON.stringify(r.DestinationSecurityGroupId).match(
        /(DbSecurityGroupId|CacheSecurityGroupId)/
      )?.[1] ??
      "?";
    return [r.IpProtocol, port(r.FromPort), port(r.ToPort), dest];
  };

  it("the API task: HTTPS and HTTP out, Postgres and Redis to their security groups, nothing else", () => {
    const egress =
      load("backend.yml").ECSSecurityGroup.Properties.SecurityGroupEgress ?? [];
    expect(egress.map(shape)).toEqual([
      ["tcp", 443, 443, "0.0.0.0/0"],
      ["tcp", 80, 80, "0.0.0.0/0"],
      ["tcp", 5432, 5432, "DbSecurityGroupId"],
      ["tcp", "redis-port", "redis-port", "CacheSecurityGroupId"],
    ]);
  });

  it("the bastion: HTTPS out for SSM and Postgres to the database, nothing else", () => {
    const egress =
      load("bastion.yml").BastionSecurityGroup.Properties.SecurityGroupEgress ??
      [];
    expect(egress.map(shape)).toEqual([
      ["tcp", 443, 443, "0.0.0.0/0"],
      ["tcp", 5432, 5432, "DbSecurityGroupId"],
    ]);
  });

  // Managed services (RDS, ElastiCache) don't originate connections; the ALB
  // only forwards to its targets, and tightening it is a separate change.
  const EXEMPT: Record<string, string> = {
    "database.yml#DBSecurityGroup": "RDS doesn't originate connections",
    "cache.yml#CacheSecurityGroup": "ElastiCache doesn't originate connections",
    "backend.yml#ALBSecurityGroup":
      "forwards only to its targets; tightening it is separate from #1163",
  };

  it("every security group declares egress or is exempt with a reason", () => {
    const groups = templates.flatMap((file) =>
      Object.entries(load(file))
        .filter(([, r]) => r.Type === "AWS::EC2::SecurityGroup")
        .map(([id, r]) => ({ key: `${file}#${id}`, r }))
    );
    expect(groups.length).toBeGreaterThanOrEqual(5);
    const undeclared = groups
      .filter(({ r }) => !r.Properties.SecurityGroupEgress?.length)
      .map(({ key }) => key)
      .filter((key) => !(key in EXEMPT));
    expect(undeclared).toEqual([]);
    // An exemption that no longer matches a real group is stale.
    const keys = new Set(groups.map((g) => g.key));
    expect(Object.keys(EXEMPT).filter((k) => !keys.has(k))).toEqual([]);
  });
});
