/**
 * Hand-built mock of @portalai/cli-env for devops-cli unit tests.
 *
 * jest.importActual doesn't exist in Jest 29 ESM, and importing the real
 * package before unstable_mockModule poisons the module registry — so the
 * small surface devops-cli consumes is mirrored here (error classes with the
 * same `code`s, the trivial prefix helpers, a BUILTIN_ENVIRONMENTS fixture),
 * with jest.fn() seams for everything I/O-shaped. cli-env's real behavior is
 * covered by its own 53-case suite; these tests assert devops-cli's calls.
 */

import { jest } from "@jest/globals";

export class CliEnvError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
    this.name = new.target.name;
  }
}
export class EnvNotConfiguredError extends CliEnvError {
  constructor(message: string) {
    super("ENV_NOT_CONFIGURED", message);
  }
}
export class EnvNotAuthorizedError extends CliEnvError {
  constructor(message: string) {
    super("ENV_NOT_AUTHORIZED", message);
  }
}
export class EnvDestructiveBlockedError extends CliEnvError {
  constructor(message: string) {
    super("ENV_DESTRUCTIVE_BLOCKED", message);
  }
}
export class EnvConfirmationRequiredError extends CliEnvError {
  constructor(message: string) {
    super("ENV_CONFIRMATION_REQUIRED", message);
  }
}
export class EnvInfraError extends CliEnvError {
  constructor(message: string) {
    super("ENV_INFRA_ERROR", message);
  }
}

export interface MockEnvDef {
  name: string;
  kind: "development" | "staging" | "production";
  apiBaseUrl: string;
  aws: { region: string; envName: string } | null;
}

export const BUILTIN_ENVIRONMENTS: Record<string, MockEnvDef> = {
  local: {
    name: "local",
    kind: "development",
    apiBaseUrl: "http://localhost:3001",
    aws: null,
  },
  "app-dev": {
    name: "app-dev",
    kind: "staging",
    apiBaseUrl: "https://api-dev.portalsai.io",
    aws: { region: "us-east-1", envName: "dev" },
  },
};

const requireAws = (def: MockEnvDef) => {
  if (!def.aws)
    throw new EnvNotConfiguredError(`"${def.name}" has no AWS config`);
  return def.aws;
};

/** What `operatorAwsEnv` resolves to by default (#1238). */
export const OPERATOR_AWS_ENV: Record<string, string> = {
  AWS_ACCESS_KEY_ID: "AKIA-operator",
  AWS_SECRET_ACCESS_KEY: "operator-secret",
  AWS_SESSION_TOKEN: "operator-session",
  AWS_REGION: "us-east-1",
};

/** I/O seams — reset these in beforeEach. */
export const mocks = {
  getSecret: jest.fn<(def: MockEnvDef, name: string) => Promise<string>>(),
  getParam: jest.fn<(def: MockEnvDef, name: string) => Promise<string>>(),
  // #1238: the operator's AWS credentials, handed to a spawned script.
  operatorAwsEnv:
    jest.fn<(def: MockEnvDef) => Promise<Record<string, string>>>(),
  putSecret:
    jest.fn<
      (
        def: MockEnvDef,
        name: string,
        v: string
      ) => Promise<{ created: boolean }>
    >(),
  putParam:
    jest.fn<
      (def: MockEnvDef, name: string, v: string, t?: string) => Promise<void>
    >(),
  getDatabaseUrl: jest.fn<(def: MockEnvDef) => Promise<string>>(),
  openDbTunnel:
    jest.fn<
      (
        def: MockEnvDef,
        opts: unknown
      ) => Promise<{ localPort: number; close: () => Promise<void> }>
    >(),
  resolveEnvConnection: jest.fn<(name: string) => Promise<unknown>>(),
  assertOperationAllowed: jest.fn<(def: MockEnvDef, opts: unknown) => void>(),
  recordAudit: jest.fn<(entry: unknown) => Promise<void>>(),
  npmSpawner:
    jest.fn<
      (
        args: string[],
        env: Record<string, string>
      ) => Promise<{ code: number; stdout: string; stderr: string }>
    >(),
  getToken: jest.fn<(env: string) => Promise<string>>(),
  login: jest.fn<(env: string, io?: unknown) => Promise<void>>(),
  logout: jest.fn<(env: string) => Promise<void>>(),
  // #1088: org/demo delete run in the env's API task on an AWS env.
  runApiTask:
    jest.fn<
      (
        def: unknown,
        spec: { command: string[]; label: string; localHint: string }
      ) => Promise<{ taskArn: string; exitCode: number }>
    >(),
};

export function resetCliEnvMocks(): void {
  for (const fn of Object.values(mocks)) fn.mockReset();
  mocks.recordAudit.mockResolvedValue(undefined);
  mocks.operatorAwsEnv.mockResolvedValue(OPERATOR_AWS_ENV);
}

/** The module factory for jest.unstable_mockModule("@portalai/cli-env", …). */
export function cliEnvMockModule(): Record<string, unknown> {
  return {
    // errors
    CliEnvError,
    EnvNotConfiguredError,
    EnvNotAuthorizedError,
    EnvDestructiveBlockedError,
    EnvConfirmationRequiredError,
    EnvInfraError,
    // registry surface
    BUILTIN_ENVIRONMENTS,
    getEnvironment: (name: string) => {
      const def = BUILTIN_ENVIRONMENTS[name];
      if (!def)
        throw new EnvNotConfiguredError(`Unknown environment "${name}"`);
      return def;
    },
    loadEnvironments: () => BUILTIN_ENVIRONMENTS,
    // #632: the CLI's execute() wrapper calls this before getEnvironment; a
    // no-op keeps the tests hermetic (no real .env is loaded).
    loadLocalEnv: () => {},
    secretsPrefix: (def: MockEnvDef) => `portalai/${requireAws(def).envName}`,
    ssmPrefix: (def: MockEnvDef) => `/portalai/${requireAws(def).envName}`,
    clusterName: (def: MockEnvDef) => `portalai-${requireAws(def).envName}`,
    bastionExportName: (def: MockEnvDef) =>
      `${requireAws(def).envName}-BastionInstanceId`,
    envBanner: (def: MockEnvDef) => `[env: ${def.name} (${def.kind})]`,
    // Spawn surface (#295) — mirrored rather than seamed: the CLIs' tests
    // assert the args + DATABASE_URL this builds, so a jest.fn() here would
    // make those assertions vacuous. cli-env's own spawn suite covers the
    // real one.
    runApiScript: async (
      def: MockEnvDef,
      script: string,
      scriptArgs: string[],
      spawner: (
        args: string[],
        env: Record<string, string>
      ) => Promise<{
        code: number;
        stdout: string;
        stderr: string;
      }> = mocks.npmSpawner,
      extraEnv: Record<string, string> = {}
    ) => {
      const conn = (await mocks.resolveEnvConnection(def.name)) as {
        db: () => Promise<{ connectionString: string }>;
        dispose: () => Promise<void>;
      };
      try {
        const db = await conn.db();
        const result = await spawner(
          ["run", "--workspace", "@portalai/api", script, "--", ...scriptArgs],
          { ...extraEnv, DATABASE_URL: db.connectionString }
        );
        if (result.code !== 0) {
          throw new EnvInfraError(
            `${script} failed (exit ${result.code}): ${result.stderr.trim() || result.stdout.trim()}`
          );
        }
        return result.stdout;
      } finally {
        await conn.dispose();
      }
    },
    // #1035: pure, so mirrored rather than seamed (same names as cli-env).
    isAwsNotFound: (err: unknown) => {
      const names = new Set(["ParameterNotFound", "ResourceNotFoundException"]);
      if (!(err instanceof Error)) return false;
      const cause = (err as { cause?: unknown }).cause;
      return (
        names.has(err.name) || (cause instanceof Error && names.has(cause.name))
      );
    },
    // I/O seams
    ...mocks,
  };
}
