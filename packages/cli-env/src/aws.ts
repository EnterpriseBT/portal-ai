/**
 * AWS secret / SSM-parameter resolution — the IAM authorization path (#194,
 * Decision 2).
 *
 * Credentials are AMBIENT (aws sso login / AWS_PROFILE / CI OIDC) — this
 * package never caches or manages AWS credentials itself. The operator's IAM
 * identity is the per-environment permission boundary: being able to read
 * `portalai/${envName}/*` IS the authorization to touch that environment.
 *
 * Failure taxonomy (the typed-error contract): credential/permission-shaped
 * failures → ENV_NOT_AUTHORIZED (fix: aws sso login / IAM grant); everything
 * else → ENV_INFRA_ERROR (cause preserved).
 */

import {
  CreateSecretCommand,
  GetSecretValueCommand,
  PutSecretValueCommand,
  SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import {
  GetParameterCommand,
  PutParameterCommand,
  SSMClient,
} from "@aws-sdk/client-ssm";

import {
  EnvInfraError,
  EnvNotAuthorizedError,
  EnvNotConfiguredError,
} from "./errors.js";
import {
  secretsPrefix,
  ssmPrefix,
  type EnvironmentDefinition,
} from "./registry.js";

/** AWS error names that mean "your credentials/permissions", not "AWS is down". */
const CREDENTIAL_ERROR_NAMES = new Set([
  "CredentialsProviderError",
  "ExpiredTokenException",
  "ExpiredToken",
  "UnrecognizedClientException",
  "InvalidClientTokenId",
  "AccessDeniedException",
  "AccessDenied",
  "UnauthorizedException",
]);

function classify(err: unknown, what: string): never {
  const name = (err as Error)?.name ?? "";
  if (CREDENTIAL_ERROR_NAMES.has(name)) {
    throw new EnvNotAuthorizedError(
      `Not authorized to read ${what} — check your AWS credentials (aws sso login) and IAM permissions`,
      { cause: err }
    );
  }
  throw new EnvInfraError(
    `Failed to read ${what}: ${(err as Error)?.message}`,
    {
      cause: err,
    }
  );
}

function requireAws(
  def: EnvironmentDefinition
): NonNullable<EnvironmentDefinition["aws"]> {
  if (!def.aws) {
    throw new EnvNotConfiguredError(
      `Environment "${def.name}" has no AWS configuration (local-only)`
    );
  }
  return def.aws;
}

const NOT_FOUND_ERROR_NAMES = new Set([
  "ParameterNotFound",
  "ResourceNotFoundException",
]);

/**
 * Whether a read failed because the parameter or secret doesn't exist (#1035),
 * as opposed to credentials or transport. `getSecret` / `getParam` wrap every
 * such failure in `EnvInfraError` with the AWS error as `cause`, so this looks
 * at the error and its cause. A caller that needs a value turns it into "not
 * configured for this env" (exit 3) instead of an infra failure (exit 7).
 */
export function isAwsNotFound(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (NOT_FOUND_ERROR_NAMES.has(err.name)) return true;
  const cause = (err as { cause?: unknown }).cause;
  return cause instanceof Error && NOT_FOUND_ERROR_NAMES.has(cause.name);
}

/** Secrets Manager: `${secretsPrefix}/<name>`, e.g. portalai/dev/database-url. */
export async function getSecret(
  def: EnvironmentDefinition,
  name: string
): Promise<string> {
  const aws = requireAws(def);
  const secretId = `${secretsPrefix(def)}/${name}`;
  const client = new SecretsManagerClient({ region: aws.region });
  try {
    const out = await client.send(
      new GetSecretValueCommand({ SecretId: secretId })
    );
    if (out.SecretString == null) {
      throw new EnvInfraError(`Secret ${secretId} has no string value`);
    }
    return out.SecretString;
  } catch (err) {
    if (err instanceof EnvInfraError) throw err;
    classify(err, `secret ${secretId}`);
  }
}

/**
 * Secrets Manager by full ARN (#384) — for secrets outside our naming
 * convention, whose name AWS chooses. The only one today is the RDS-managed
 * `rds!db-…` master credential that `portalops db url` composes from.
 *
 * Deliberately does NOT compose a path: passing an ARN through `getSecret`
 * would look up `portalai/<env>/<arn>` and 404 confusingly.
 */
export async function getSecretByArn(
  def: EnvironmentDefinition,
  arn: string
): Promise<string> {
  const aws = requireAws(def);
  const client = new SecretsManagerClient({ region: aws.region });
  try {
    const out = await client.send(new GetSecretValueCommand({ SecretId: arn }));
    if (out.SecretString == null) {
      throw new EnvInfraError(`Secret ${arn} has no string value`);
    }
    return out.SecretString;
  } catch (err) {
    if (err instanceof EnvInfraError) throw err;
    classify(err, `secret ${arn}`);
  }
}

/** SSM Parameter Store: `${ssmPrefix}/<name>`, e.g. /portalai/dev/auth0-domain. */
export async function getParam(
  def: EnvironmentDefinition,
  name: string
): Promise<string> {
  const aws = requireAws(def);
  const paramName = `${ssmPrefix(def)}/${name}`;
  const client = new SSMClient({ region: aws.region });
  try {
    // WithDecryption is a no-op for String params and required for
    // SecureString — parity with the bash's `--with-decryption`.
    const out = await client.send(
      new GetParameterCommand({ Name: paramName, WithDecryption: true })
    );
    const value = out.Parameter?.Value;
    if (value == null) {
      throw new EnvInfraError(`SSM parameter ${paramName} has no value`);
    }
    return value;
  } catch (err) {
    if (err instanceof EnvInfraError) throw err;
    classify(err, `SSM parameter ${paramName}`);
  }
}

/**
 * The operator's AWS credentials, as env vars for a script the CLI spawns
 * (#1238). The script (`runApiScript`) loads apps/api's `.env`, whose
 * placeholder `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` (`.env.example`)
 * the SDK would read before an `aws login` / `AWS_PROFILE` / SSO session.
 * Handed over explicitly, these win over `.env` the way `DATABASE_URL` does,
 * so the script acts as the identity the CLI authenticated as.
 *
 * Resolved through the SDK's default chain, as an SSM client resolves it for
 * the CLI's own reads. A credential-shaped failure is ENV_NOT_AUTHORIZED,
 * anything else ENV_INFRA_ERROR, as for every other read in this module.
 */
export async function operatorAwsEnv(
  def: EnvironmentDefinition
): Promise<Record<string, string>> {
  const aws = requireAws(def);
  const client = new SSMClient({ region: aws.region });
  let credentials: {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
  };
  try {
    credentials = await client.config.credentials();
  } catch (err) {
    if (CREDENTIAL_ERROR_NAMES.has((err as Error)?.name ?? "")) {
      throw new EnvNotAuthorizedError(
        `No AWS credentials for ${def.name} — sign in (aws login / aws sso login) or set AWS_PROFILE`,
        { cause: err }
      );
    }
    throw new EnvInfraError(
      `Failed to resolve AWS credentials for ${def.name}: ${(err as Error)?.message}`,
      { cause: err }
    );
  }
  return {
    AWS_ACCESS_KEY_ID: credentials.accessKeyId,
    AWS_SECRET_ACCESS_KEY: credentials.secretAccessKey,
    // Always present: empty for long-lived keys, so a token left in the shell
    // or in .env can't pair with them (the SDK reads "" as no token).
    AWS_SESSION_TOKEN: credentials.sessionToken ?? "",
    AWS_REGION: aws.region,
  };
}

/**
 * The `Env` cost-allocation tag for an environment's AWS resources (#1160):
 * the same `dev` / `prod` values the CloudFormation stacks carry, so Cost
 * Explorer groups a secret with the rest of its env. It follows the env's
 * AWS name, which also picks the cluster and prefixes, not its `kind`: an
 * override env is always `development`, whatever it targets (#1167).
 */
export function costEnvTag(def: EnvironmentDefinition): "dev" | "prod" {
  return requireAws(def).envName === "prod" ? "prod" : "dev";
}

/**
 * Update-or-create a secret (#192 — the write half of the vars catalog).
 * Returns `{ created: true }` when the secret didn't exist and was created —
 * the CALLER must warn: a brand-new secret's ARN has to be added to the
 * deploy workflow / CloudFormation parameters before the next deploy.
 *
 * A created secret is tagged `Project=portalai` and `Env` (#1160) so its cost
 * splits by env; an update leaves existing tags alone.
 */
export async function putSecret(
  def: EnvironmentDefinition,
  name: string,
  value: string
): Promise<{ created: boolean }> {
  const aws = requireAws(def);
  const secretId = `${secretsPrefix(def)}/${name}`;
  const client = new SecretsManagerClient({ region: aws.region });
  try {
    await client.send(
      new PutSecretValueCommand({ SecretId: secretId, SecretString: value })
    );
    return { created: false };
  } catch (err) {
    if ((err as Error)?.name !== "ResourceNotFoundException") {
      classify(err, `secret ${secretId}`);
    }
  }
  try {
    await client.send(
      new CreateSecretCommand({
        Name: secretId,
        SecretString: value,
        Tags: [
          { Key: "Project", Value: "portalai" },
          { Key: "Env", Value: costEnvTag(def) },
        ],
      })
    );
    return { created: true };
  } catch (err) {
    classify(err, `secret ${secretId}`);
  }
}

/** Upsert an SSM parameter (Overwrite: true). Type defaults to String. */
export async function putParam(
  def: EnvironmentDefinition,
  name: string,
  value: string,
  type: "String" | "SecureString" = "String"
): Promise<void> {
  const aws = requireAws(def);
  const paramName = `${ssmPrefix(def)}/${name}`;
  const client = new SSMClient({ region: aws.region });
  try {
    await client.send(
      new PutParameterCommand({
        Name: paramName,
        Value: value,
        Type: type,
        Overwrite: true,
      })
    );
  } catch (err) {
    classify(err, `SSM parameter ${paramName}`);
  }
}
