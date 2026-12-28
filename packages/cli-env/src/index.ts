/**
 * @portalai/cli-env — the shared environment-access layer for the Portal CLIs
 * (#194, epic #191). Consumed by @portalai/admin-cli (#190) and
 * @portalai/devops-cli (#192). Node-only; never imported by apps/web or
 * packages/core.
 */

export {
  EnvNotConfiguredError,
  EnvNotAuthorizedError,
  EnvConfirmationRequiredError,
  EnvInfraError,
} from "./errors.js";

export {
  BUILTIN_ENVIRONMENTS,
  getEnvironment,
  secretsPrefix,
  ssmPrefix,
  clusterName,
  type EnvironmentDefinition,
} from "./registry.js";

export { assertOperationAllowed, envBanner } from "./guard.js";

export {
  getSecret,
  getParam,
  putSecret,
  putParam,
  isAwsNotFound,
  operatorAwsEnv,
} from "./aws.js";

export { composeDatabaseUrl } from "./db-url.js";

export { login, logout, getToken, type LoginIo } from "./auth0.js";

export { resolveEnvConnection } from "./connection.js";

export { recordAudit } from "./audit.js";

export { loadLocalEnv } from "./local-env.js";

export { npmSpawner, runApiScript, type WorkspaceSpawner } from "./spawn.js";

export {
  runApiTask,
  apiServiceName,
  readTaskLog,
  type ApiTaskResult,
  type TaskLogReader,
} from "./ecs-task.js";
